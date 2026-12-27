#!/usr/bin/env python3
"""Start a finished LatexEditor and use it: python packaging/smoke_test.py COMMAND [ARGS...]

Waits for the app, compiles a document with every engine, then closes the app. Only needs Python itself.
"""

from __future__ import annotations

import json
import os
import subprocess
import sys
import time
import urllib.request

PORT = 47615
API = f"http://127.0.0.1:{PORT}/api"
PROJECT = "smoke-test"

COMMON = r"""\usepackage{amsmath,booktabs,graphicx,listings,tcolorbox,pgfplots,hyperref}
\pgfplotsset{compat=1.18}
\begin{document}
\section{Test} Text, \cite{key} and $e^{i\pi}+1=0$.
\begin{tikzpicture}\begin{axis}\addplot coordinates {(0,0) (1,1)};\end{axis}\end{tikzpicture}
\bibliographystyle{plain}\bibliography{refs}
\end{document}
"""
DOCUMENTS = {
    "pdflatex": "\\documentclass{article}\n\\usepackage[T1]{fontenc}\n" + COMMON,
    "xelatex": "\\documentclass{article}\n\\usepackage{fontspec}\n\\setmainfont{TeX Gyre Termes}\n" + COMMON,
    "lualatex": "\\documentclass{article}\n\\usepackage{fontspec}\n\\setmainfont{TeX Gyre Termes}\n" + COMMON,
}
# XeLaTeX only finds bundled fonts by file name.
DOCUMENTS["xelatex"] = DOCUMENTS["xelatex"].replace("{TeX Gyre Termes}", "{texgyretermes-regular.otf}")
BIB = "@book{key, author={A. Author}, title={Title}, publisher={Press}, year={2026}}\n"


def call(method: str, path: str, body: object = None, timeout: float = 200) -> object:
    data = None if body is None else json.dumps(body).encode()
    request = urllib.request.Request(API + path, data, {"Content-Type": "application/json"}, method=method)
    with urllib.request.urlopen(request, timeout=timeout) as response:
        raw = response.read()
    return json.loads(raw) if raw else None


def wait_until(check, what: str, seconds: float) -> object:
    deadline = time.monotonic() + seconds
    while time.monotonic() < deadline:
        try:
            result = check()
            if result:
                return result
        except OSError:
            pass
        time.sleep(0.3)
    raise SystemExit(f"FAILED: {what} took longer than {seconds:.0f} s")


def is_down() -> bool:
    try:
        call("GET", "/health", timeout=2)
    except OSError:
        return True
    return False


def take_windows_screenshot(path: str) -> None:
    script = f"""
    Add-Type -AssemblyName System.Windows.Forms, System.Drawing
    $b = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds
    $i = New-Object System.Drawing.Bitmap $b.Width, $b.Height
    [System.Drawing.Graphics]::FromImage($i).CopyFromScreen(0, 0, 0, 0, $i.Size)
    $i.Save('{path}')
    """
    subprocess.run(["powershell", "-NoProfile", "-Command", script], check=False)


def main() -> None:
    start = time.monotonic()
    app = subprocess.Popen(sys.argv[1:])

    def health_check() -> object:
        if app.poll():
            raise SystemExit(f"FAILED: the app stopped with code {app.returncode}")
        return call("GET", "/health", timeout=2)

    health = wait_until(health_check, "starting the app", 120)
    print(f"Started in {time.monotonic() - start:.1f} s: {health}")
    assert health["tex_available"], "LaTeX was not found"

    names = [p["name"] for p in call("GET", "/projects")]
    assert "hello-world" in names, f"The sample project is missing: {names}"
    if PROJECT not in names:
        call("POST", "/projects", {"name": PROJECT})
    call("PUT", f"/projects/{PROJECT}/files/refs.bib", {"content": BIB})
    for engine, text in DOCUMENTS.items():
        call("PUT", f"/projects/{PROJECT}/files/main.tex", {"content": text})
        begin = time.monotonic()
        result = call("POST", f"/projects/{PROJECT}/compile", {"engine": engine, "force": True})
        if not (result["ok"] and result["pdf_updated"]):
            print(result["log"][-4000:])
            raise SystemExit(f"FAILED: {engine}: {result['message']}")
        print(f"{engine}: ok in {time.monotonic() - begin:.1f} s")

    page = urllib.request.urlopen(f"http://127.0.0.1:{PORT}/").read()
    assert b"<div id=\"root\">" in page, "The UI is missing"

    time.sleep(float(os.environ.get("SMOKE_SHOW_SECONDS", "8")))
    if sys.platform == "win32" and os.environ.get("SMOKE_SCREENSHOT"):
        take_windows_screenshot(os.environ["SMOKE_SCREENSHOT"])
    if app.poll() not in (None, 0):
        raise SystemExit(f"FAILED: the app stopped with code {app.returncode}")
    if sys.platform == "win32":
        # The same as clicking the window's close button. LatexEditor.exe itself has already ended.
        subprocess.run(["taskkill", "/IM", "pythonw.exe"], check=True)
    else:
        # Not the AppImage's own process, which may only be waiting for the app inside it.
        subprocess.run(["pkill", "-TERM", "-f", "[-]m app.launcher"], check=True)
    wait_until(is_down, "closing the app", 30)
    if sys.platform != "win32":
        assert app.wait(30) == 0, f"The app ended with code {app.returncode}"
    print("Closed cleanly")


if __name__ == "__main__":
    main()
