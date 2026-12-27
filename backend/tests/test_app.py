"""Backend test suite (stdlib unittest + FastAPI TestClient).

Run from the repo root:
    PYTHONPATH=backend ./backend/.venv/bin/python -m unittest discover -s backend/tests -v
"""

from __future__ import annotations

import importlib.util
import json
import os
from pathlib import Path
import shutil
import socket
import subprocess
import sys
import tempfile
import time
import unittest
from unittest import mock
import urllib.request

_TMP = tempfile.mkdtemp(prefix="latexeditor-tests-")
os.environ["PROJECTS_ROOT"] = _TMP

from fastapi.testclient import TestClient  # noqa: E402

from app.config import get_settings  # noqa: E402

get_settings.cache_clear()

from app import packaged  # noqa: E402
from app.main import app  # noqa: E402
from app.services import projects as project_service  # noqa: E402
from app.services.compile import parse_compile_diagnostics  # noqa: E402
from fastapi import HTTPException  # noqa: E402

GOOD_DOC = r"""\documentclass{article}
\begin{document}
Hello %s.
\end{document}
"""

BAD_DOC = r"""\documentclass{article}
\begin{document}
Hello.

\undefinedmacro
\end{document}
"""

# Expands forever without consuming memory: a compile that never finishes on its own.
LOOP_DOC = r"""\documentclass{article}
\begin{document}
\def\x{\x}\x
\end{document}
"""


def tearDownModule() -> None:
    shutil.rmtree(_TMP, ignore_errors=True)


def processes_in(directory: Path) -> list[int]:
    """PIDs whose working directory is inside `directory` (Linux /proc only)."""
    proc_root = Path("/proc")
    if not proc_root.is_dir():
        return []
    target = str(directory.resolve())
    pids: list[int] = []
    for entry in proc_root.iterdir():
        if not entry.name.isdigit():
            continue
        try:
            cwd = os.readlink(entry / "cwd")
        except OSError:
            continue
        if cwd == target or cwd.startswith(target + os.sep):
            pids.append(int(entry.name))
    return pids


def wait_no_processes(directory: Path, timeout: float = 8.0) -> list[int]:
    deadline = time.monotonic() + timeout
    left = processes_in(directory)
    while left and time.monotonic() < deadline:
        time.sleep(0.1)
        left = processes_in(directory)
    return left


class BaseCase(unittest.TestCase):
    client: TestClient

    @classmethod
    def setUpClass(cls) -> None:
        cls.client = TestClient(app)
        cls.client.__enter__()

    @classmethod
    def tearDownClass(cls) -> None:
        cls.client.__exit__(None, None, None)

    def make_project(self, name: str, content: str = GOOD_DOC % "world") -> Path:
        self.client.delete(f"/api/projects/{name}")
        r = self.client.post("/api/projects", json={"name": name})
        self.assertEqual(r.status_code, 200, r.text)
        self.write_main(name, content)
        return Path(_TMP) / name

    def write_main(self, name: str, content: str) -> None:
        r = self.client.put(f"/api/projects/{name}/files/main.tex", json={"content": content})
        self.assertEqual(r.status_code, 200, r.text)

    def set_engine(self, name: str, engine: str) -> None:
        settings = self.client.get(f"/api/projects/{name}/settings").json()
        settings["engine"] = engine
        r = self.client.put(f"/api/projects/{name}/settings", json=settings)
        self.assertEqual(r.status_code, 200, r.text)


class HealthAndProjectsTests(BaseCase):
    def test_health(self) -> None:
        r = self.client.get("/api/health")
        self.assertEqual(r.status_code, 200)
        body = r.json()
        self.assertEqual(body["status"], "ok")
        self.assertIs(body["tex_available"], True)
        self.assertIsInstance(body["autocompile_debounce_ms"], int)
        self.assertEqual(body["autocompile_debounce_ms"], get_settings().autocompile_debounce_ms)

    def test_cors_allows_only_localhost(self) -> None:
        ok = self.client.get("/api/health", headers={"Origin": "http://localhost:5173"})
        self.assertEqual(ok.headers.get("access-control-allow-origin"), "http://localhost:5173")
        self.assertNotIn("access-control-allow-credentials", ok.headers)
        bad = self.client.get("/api/health", headers={"Origin": "https://evil.example"})
        self.assertNotIn("access-control-allow-origin", bad.headers)

    def test_list_projects_skips_invalid_names(self) -> None:
        self.make_project("listing-ok")
        (Path(_TMP) / "My Thesis").mkdir(exist_ok=True)
        (Path(_TMP) / ".hidden").mkdir(exist_ok=True)
        r = self.client.get("/api/projects")
        self.assertEqual(r.status_code, 200, r.text)
        names = [p["name"] for p in r.json()]
        self.assertIn("listing-ok", names)
        self.assertNotIn("My Thesis", names)
        self.assertNotIn(".hidden", names)

    def test_path_traversal_rejected(self) -> None:
        self.make_project("trav")
        sibling = Path(_TMP) / "trav-evil"
        sibling.mkdir(exist_ok=True)
        (sibling / "secret.tex").write_text("secret", encoding="utf-8")
        for path in ("../trav-evil/secret.tex", "..%2Ftrav-evil%2Fsecret.tex", "sub/../../x.tex"):
            r = self.client.get(f"/api/projects/trav/files/{path}")
            self.assertIn(r.status_code, (400, 404), path)
            self.assertNotIn("secret", r.text)
        r = self.client.put("/api/projects/trav/files/..%2Fescape.tex", json={"content": "x"})
        self.assertIn(r.status_code, (400, 404))
        self.assertFalse((Path(_TMP) / "escape.tex").exists())

    def test_image_upload(self) -> None:
        self.client.post("/api/projects", json={"name": "images"})
        url = "/api/projects/images/images"
        self.assertEqual(self.client.put(f"{url}/figures/a.png", content=b"one").json(), {"path": "figures/a.png"})
        self.assertEqual(self.client.put(f"{url}/figures/a.png", content=b"two").json(), {"path": "figures/a-2.png"})
        base = Path(_TMP) / "images" / "figures"
        self.assertEqual((base / "a.png").read_bytes(), b"one")
        self.assertEqual((base / "a-2.png").read_bytes(), b"two")
        for bad in ("a.tex", "a.svg", "%2e%2e/%2e%2e/a.png"):
            self.assertEqual(self.client.put(f"{url}/{bad}", content=b"x").status_code, 400, bad)
        self.assertEqual(self.client.put(f"{url}/empty.png", content=b"").status_code, 400)
        self.assertEqual(self.client.put("/api/projects/nope/images/a.png", content=b"x").status_code, 404)
        with mock.patch.object(project_service, "MAX_IMAGE_BYTES", 2):
            self.assertEqual(self.client.put(f"{url}/big.png", content=b"xxx").status_code, 413)

    def test_symlink_escape_rejected(self) -> None:
        base = self.make_project("symlinked")
        outside = Path(_TMP) / "symlinked-outside"
        outside.mkdir(exist_ok=True)
        (outside / "x.tex").write_text("outside", encoding="utf-8")
        link = base / "link"
        if not link.exists():
            link.symlink_to(outside, target_is_directory=True)
        r = self.client.get("/api/projects/symlinked/files/link/x.tex")
        self.assertEqual(r.status_code, 400)

    def test_cannot_delete_project_root_or_write_to_directory(self) -> None:
        base = self.make_project("rootdel")
        # HTTP clients normalize "files/." away, so exercise the service directly too.
        for rel in ("", ".", "./", "sub/.."):
            with self.assertRaises(HTTPException) as ctx:
                project_service.delete_path("rootdel", rel)
            self.assertEqual(ctx.exception.status_code, 400, rel)
        r = self.client.delete("/api/projects/rootdel/files/%2E")
        self.assertEqual(r.status_code, 400, r.text)
        self.assertTrue((base / "main.tex").is_file())
        (base / "chapters").mkdir()
        r = self.client.put("/api/projects/rootdel/files/chapters", json={"content": "x"})
        self.assertEqual(r.status_code, 400, r.text)
        self.assertTrue((base / "chapters").is_dir())

    def test_create_project_rejects_bad_main_file(self) -> None:
        for main in ("", "../escape.tex", "sub/", "/abs/../../x.tex"):
            r = self.client.post("/api/projects", json={"name": "badmain", "main_file": main})
            self.assertEqual(r.status_code, 400, (main, r.text))
            self.assertFalse((Path(_TMP) / "badmain").exists(), main)
        r = self.client.post("/api/projects", json={"name": "nested-main", "main_file": "src/thesis.tex"})
        self.assertEqual(r.status_code, 200, r.text)
        self.assertTrue((Path(_TMP) / "nested-main" / "src" / "thesis.tex").is_file())

    def test_save_settings_rejects_bad_main_file(self) -> None:
        self.make_project("badsettings")
        current = self.client.get("/api/projects/badsettings/settings").json()
        for main in ("", "../escape.tex", "sub/", "/abs/../../x.tex", "image.png"):
            r = self.client.put("/api/projects/badsettings/settings", json={**current, "main_file": main})
            self.assertEqual(r.status_code, 400, (main, r.text))
        r = self.client.put("/api/projects/badsettings/settings", json={**current, "main_file": "./main.tex"})
        self.assertEqual(r.status_code, 200, r.text)
        self.assertEqual(r.json()["main_file"], "main.tex")

    def test_tree_hides_aux_files(self) -> None:
        base = self.make_project("treeclean")
        for junk in ("main.aux", "main.log", "main.synctex.gz", "main.fdb_latexmk"):
            (base / junk).write_text("", encoding="utf-8")
        (base / "refs.bib").write_text("", encoding="utf-8")
        names = {n["name"] for n in self.client.get("/api/projects/treeclean/tree").json()}
        self.assertEqual(names, {"main.tex", "refs.bib"})


class DiagnosticsParserTests(unittest.TestCase):
    def test_file_line_error(self) -> None:
        lines = [
            "./main.tex:15: Undefined control sequence.",
            "l.15 \\foo",
            "",
            "./chapters/intro.tex:3: LaTeX Error: Environment itemze undefined.",
            "2024-01-01 12:00:00 something",
            "see https://example.org:443: not a file",
        ]
        diags = parse_compile_diagnostics(lines, "main.tex")
        self.assertEqual(len(diags), 2, diags)
        self.assertEqual((diags[0].file, diags[0].line, diags[0].severity), ("main.tex", 15, "error"))
        self.assertIn("Undefined control sequence", diags[0].message)
        self.assertIn("\\foo", diags[0].message)
        self.assertEqual((diags[1].file, diags[1].line), ("chapters/intro.tex", 3))

    def test_plain_tex_error_fallback(self) -> None:
        lines = ["! Missing $ inserted.", "<inserted text> ", "                $", "l.7 a_b", ""]
        diags = parse_compile_diagnostics(lines, "main.tex")
        self.assertEqual(len(diags), 1)
        self.assertEqual((diags[0].file, diags[0].line, diags[0].severity), ("main.tex", 7, "error"))
        self.assertTrue(diags[0].message.startswith("Missing $ inserted."))

    def test_warnings_and_boxes(self) -> None:
        lines = [
            "LaTeX Warning: Reference `fig:x' on page 1 undefined on input line 12.",
            "",
            "Package hyperref Warning: Token not allowed in a PDF string (Unicode):",
            "(hyperref)                removing `math shift' on input line 20.",
            "",
            "Overfull \\hbox (12.3pt too wide) in paragraph at lines 30--32",
            "Underfull \\vbox (badness 10000) has occurred while \\output is active",
            "Underfull \\hbox (badness 10000) detected at line 40",
            "LaTeX Warning: There were undefined references.",
        ]
        diags = parse_compile_diagnostics(lines, "main.tex")
        got = [(d.line, d.severity) for d in diags]
        self.assertEqual(got, [(12, "warning"), (20, "warning"), (30, "warning"), (40, "warning")])
        self.assertIn("fig:x", diags[0].message)
        self.assertTrue(diags[1].message.startswith("hyperref:"))
        self.assertIn("removing", diags[1].message)
        self.assertTrue(all(d.file == "main.tex" for d in diags))

    def test_deduplicates(self) -> None:
        lines = ["./main.tex:4: Undefined control sequence.", "l.4 \\x"] * 3
        self.assertEqual(len(parse_compile_diagnostics(lines, "main.tex")), 1)


class CompileTests(BaseCase):
    def test_compile_all_engines_and_switching(self) -> None:
        base = self.make_project("engines")
        previous = None
        for engine in ("pdflatex", "xelatex", "lualatex", "pdflatex"):
            with self.subTest(engine=engine):
                self.write_main("engines", GOOD_DOC % engine)
                r = self.client.post("/api/projects/engines/compile", json={"engine": engine})
                self.assertEqual(r.status_code, 200, r.text)
                body = r.json()
                self.assertTrue(body["ok"], body["log"][-2000:])
                self.assertTrue(body["pdf_available"])
                self.assertTrue(body["pdf_updated"])
                self.assertFalse(body["cancelled"])
                self.assertEqual(body["diagnostics"], [])
                self.assertTrue((base / ".latexeditor-build" / engine / "main.pdf").is_file())
                self.assertIn(f"-outdir=.latexeditor-build/{engine}", body["log"])
                self.assertIn("-no-shell-escape", body["log"])
                pdf = self.client.get("/api/projects/engines/pdf")
                self.assertEqual(pdf.status_code, 200)
                self.assertTrue(pdf.content.startswith(b"%PDF"))
                self.assertEqual(pdf.headers["cache-control"], "no-store, no-cache, must-revalidate")
                self.assertEqual(pdf.headers["pragma"], "no-cache")
                self.assertNotEqual(pdf.content, previous)
                previous = pdf.content
        # No build clutter next to the sources.
        self.assertFalse((base / "main.aux").exists())
        self.assertFalse((base / "main.pdf").exists())

    def test_settings_engine_used_by_default(self) -> None:
        base = self.make_project("defaults")
        self.set_engine("defaults", "xelatex")
        body = self.client.post("/api/projects/defaults/compile").json()
        self.assertTrue(body["ok"], body["log"][-2000:])
        self.assertTrue((base / ".latexeditor-build" / "xelatex" / "main.pdf").is_file())

    def test_warnings_resolved_by_a_later_pass_are_dropped(self) -> None:
        self.make_project(
            "resolved",
            "\\documentclass{article}\n\\begin{document}\n\\section{A}\\label{a}\nSee \\ref{a}.\n\\end{document}\n",
        )
        body = self.client.post("/api/projects/resolved/compile", json={}).json()
        self.assertTrue(body["ok"], body["log"])
        self.assertEqual(body["diagnostics"], [])

    def test_error_keeps_last_good_pdf_and_reports_diagnostics(self) -> None:
        self.make_project("keepgood")
        good = self.client.post("/api/projects/keepgood/compile", json={}).json()
        self.assertTrue(good["ok"], good["log"][-2000:])
        good_pdf = self.client.get("/api/projects/keepgood/pdf").content

        self.write_main("keepgood", BAD_DOC)
        bad = self.client.post("/api/projects/keepgood/compile", json={}).json()
        self.assertFalse(bad["ok"])
        self.assertTrue(bad["pdf_available"])
        self.assertFalse(bad["pdf_updated"])
        self.assertFalse(bad["cancelled"])
        errors = [d for d in bad["diagnostics"] if d["severity"] == "error"]
        self.assertTrue(errors, bad["diagnostics"])
        self.assertEqual(errors[0]["file"], "main.tex")
        self.assertEqual(errors[0]["line"], 5)
        self.assertIsNone(errors[0]["column"])
        self.assertIn("Undefined control sequence", errors[0]["message"])
        self.assertEqual(self.client.get("/api/projects/keepgood/pdf").content, good_pdf)

    def test_pdf_missing_before_compile(self) -> None:
        self.make_project("nopdf")
        r = self.client.get("/api/projects/nopdf/pdf")
        self.assertEqual(r.status_code, 404)

    def test_cancel_endpoint_idle(self) -> None:
        self.make_project("idle")
        r = self.client.post("/api/projects/idle/compile/cancel")
        self.assertEqual(r.json(), {"status": "idle"})

    def test_timeout_kills_compile(self) -> None:
        base = self.make_project("timeout", LOOP_DOC)
        settings = get_settings()
        old = settings.compile_timeout_seconds
        settings.compile_timeout_seconds = 3
        try:
            started = time.monotonic()
            body = self.client.post("/api/projects/timeout/compile", json={}).json()
        finally:
            settings.compile_timeout_seconds = old
        self.assertLess(time.monotonic() - started, 20)
        self.assertFalse(body["ok"])
        self.assertIn("timed out", body["message"])
        self.assertEqual(wait_no_processes(base), [])


class WebSocketTests(BaseCase):
    def _final(self, ws) -> tuple[list[str], dict]:
        logs: list[str] = []
        while True:
            msg = ws.receive_json()
            if msg["type"] == "log":
                logs.append(msg["line"])
                continue
            return logs, msg

    def test_ws_compile_success_and_error(self) -> None:
        self.make_project("wsok")
        with self.client.websocket_connect("/api/projects/wsok/compile/ws") as ws:
            ws.send_json({"engine": "pdflatex", "force": True})
            logs, final = self._final(ws)
        self.assertTrue(logs)
        self.assertEqual(final["type"], "pdfReady")
        for key in ("ok", "message", "pdf_available", "pdf_updated", "cancelled", "diagnostics"):
            self.assertIn(key, final)
        self.assertTrue(final["pdf_updated"])

        self.write_main("wsok", BAD_DOC)
        with self.client.websocket_connect("/api/projects/wsok/compile/ws") as ws:
            ws.send_json({"engine": None})
            _, final = self._final(ws)
        self.assertEqual(final["type"], "done")
        self.assertFalse(final["ok"])
        self.assertTrue(final["pdf_available"])
        self.assertFalse(final["pdf_updated"])
        self.assertTrue(any(d["line"] == 5 for d in final["diagnostics"]))

    def test_ws_unknown_project(self) -> None:
        with self.client.websocket_connect("/api/projects/does-not-exist/compile/ws") as ws:
            ws.send_json({"engine": "pdflatex"})
            _, final = self._final(ws)
        self.assertEqual(final["type"], "error")
        self.assertFalse(final["ok"])

    def test_ws_cancel_message(self) -> None:
        base = self.make_project("wscancel", LOOP_DOC)
        with self.client.websocket_connect("/api/projects/wscancel/compile/ws") as ws:
            ws.send_json({"engine": "pdflatex"})
            ws.receive_json()  # first log line: compile is running
            time.sleep(0.5)
            ws.send_json({"type": "cancel"})
            _, final = self._final(ws)
        self.assertEqual(final["type"], "cancelled")
        self.assertTrue(final["cancelled"])
        self.assertFalse(final["ok"])
        self.assertEqual(wait_no_processes(base), [])

    def test_cancel_endpoint_stops_running_compile(self) -> None:
        base = self.make_project("restcancel", LOOP_DOC)
        with self.client.websocket_connect("/api/projects/restcancel/compile/ws") as ws:
            ws.send_json({"engine": "pdflatex"})
            ws.receive_json()
            time.sleep(0.5)
            r = self.client.post("/api/projects/restcancel/compile/cancel")
            self.assertEqual(r.json(), {"status": "cancelled"})
            _, final = self._final(ws)
        self.assertEqual(final["type"], "cancelled")
        self.assertEqual(wait_no_processes(base), [])

    def test_ws_disconnect_kills_latexmk(self) -> None:
        base = self.make_project("wsdrop", LOOP_DOC)
        with self.client.websocket_connect("/api/projects/wsdrop/compile/ws") as ws:
            ws.send_json({"engine": "pdflatex"})
            ws.receive_json()
            deadline = time.monotonic() + 10
            while not processes_in(base) and time.monotonic() < deadline:
                time.sleep(0.1)
            if sys.platform.startswith("linux"):
                self.assertTrue(processes_in(base), "latexmk should be running")
        self.assertEqual(wait_no_processes(base), [])

    def test_new_compile_supersedes_running_one(self) -> None:
        base = self.make_project("supersede", LOOP_DOC)
        with self.client.websocket_connect("/api/projects/supersede/compile/ws") as ws:
            ws.send_json({"engine": "pdflatex"})
            ws.receive_json()
            time.sleep(0.5)
            self.write_main("supersede", GOOD_DOC % "again")
            started = time.monotonic()
            body = self.client.post("/api/projects/supersede/compile", json={}).json()
            self.assertLess(time.monotonic() - started, 30)
            self.assertTrue(body["ok"], body["log"][-2000:])
            _, final = self._final(ws)
        self.assertEqual(final["type"], "cancelled")
        self.assertTrue(final["cancelled"])
        self.assertEqual(wait_no_processes(base), [])

    def test_ws_immediate_disconnect_is_harmless(self) -> None:
        self.make_project("wsquick")
        with self.client.websocket_connect("/api/projects/wsquick/compile/ws") as ws:
            ws.close()
        self.assertEqual(self.client.get("/api/health").status_code, 200)


class PackagedTests(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.home = self.tmp / "home"
        self.root = self.tmp / "app"
        (self.root / "projects-template" / "hello-world").mkdir(parents=True)
        self.enterContext(mock.patch.object(packaged, "ROOT", self.root))
        self.enterContext(mock.patch.object(Path, "home", return_value=self.home))
        self.enterContext(mock.patch.dict(os.environ, {"PATH": os.environ["PATH"]}, clear=True))

    def test_does_nothing_outside_a_packaged_app(self) -> None:
        before = dict(os.environ)
        packaged.setup()
        self.assertEqual(dict(os.environ), before)

    def test_keeps_user_files_out_of_the_app_folder(self) -> None:
        (self.root / "packaged").touch()
        packaged.setup()
        self.assertTrue((self.home / "LatexEditorProjects" / "hello-world").is_dir())
        for name in ("PROJECTS_ROOT", "LATEXEDITOR_ENV_FILE", "TEXMFVAR", "TEXMFCONFIG"):
            self.assertTrue(Path(os.environ[name]).is_relative_to(self.home), name)

        # A sample project that the user deleted must not come back.
        shutil.rmtree(self.home / "LatexEditorProjects" / "hello-world")
        packaged.setup()
        del os.environ["PROJECTS_ROOT"]
        packaged.setup()
        self.assertFalse((self.home / "LatexEditorProjects" / "hello-world").exists())


class LauncherTests(unittest.TestCase):
    def launch(self, *args: str, **env: str) -> subprocess.Popen[bytes]:
        proc = subprocess.Popen(
            [sys.executable, "-m", "app.launcher", *args],
            cwd=Path(__file__).resolve().parents[1],
            env={**os.environ, **env},
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
        )
        self.addCleanup(proc.wait)
        self.addCleanup(proc.kill)
        return proc

    def free_port(self) -> int:
        with socket.socket() as sock:
            sock.bind(("127.0.0.1", 0))
            return sock.getsockname()[1]

    def wait_for_api(self, port: int) -> dict[str, object]:
        deadline = time.monotonic() + 30
        while True:
            try:
                with urllib.request.urlopen(f"http://127.0.0.1:{port}/api/health", timeout=1) as res:
                    return json.load(res)
            except OSError:
                if time.monotonic() > deadline:
                    raise
                time.sleep(0.1)

    def test_server_only_mode(self) -> None:
        port = self.free_port()
        proc = self.launch("--no-browser", "--port", str(port))
        self.assertEqual(self.wait_for_api(port)["status"], "ok")
        proc.terminate()
        proc.wait(timeout=15)

    @unittest.skipUnless(sys.platform == "linux" and importlib.util.find_spec("PySide6"), "needs Qt on Linux")
    def test_desktop_window_serves_the_app_and_stops_cleanly(self) -> None:
        port = self.free_port()
        with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as home:
            env = {
                "XDG_DATA_HOME": f"{home}/share",
                "XDG_CONFIG_HOME": f"{home}/config",
                "QT_QPA_PLATFORM": "offscreen",
                "QTWEBENGINE_CHROMIUM_FLAGS": "--disable-gpu",
            }
            proc = self.launch("--port", str(port), **env)
            self.assertEqual(self.wait_for_api(port)["status"], "ok")
            time.sleep(3)  # let the page load, so that it can answer the close request

            # Starting it again brings the open window forward and exits.
            self.assertEqual(self.launch("--port", str(port), **env).wait(timeout=20), 0)
            self.assertIsNone(proc.poll())

            proc.terminate()
            self.assertEqual(proc.wait(timeout=20), 0)
            with self.assertRaises(OSError):
                socket.create_connection(("127.0.0.1", port), timeout=1)


if __name__ == "__main__":
    unittest.main()
