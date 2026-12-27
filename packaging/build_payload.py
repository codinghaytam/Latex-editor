#!/usr/bin/env python3
"""Turn an offline bundle into one ready-to-run app folder for Linux or Windows.

    python packaging/build_payload.py BUNDLE linux-x86_64|windows-x86_64 OUTPUT

BUNDLE comes from scripts/build-offline-bundle.sh. Both targets can be built on Linux. Use Python 3.12,
the bundled version, so that the compiled .pyc files can be included.
"""

from __future__ import annotations

import compileall
import hashlib
import json
from pathlib import Path
import py_compile
import shutil
import subprocess
import sys
import tarfile
import urllib.request

REPO = Path(__file__).resolve().parents[1]
PYTHON_VERSION = "3.12"
PERL_URL = "https://github.com/skaji/relocatable-perl/releases/download/5.44.0.1/perl-linux-amd64.tar.xz"
PERL_SHA256 = "4fb2f29fd2ac9b507b554007857d17bbe0a03fe2039a69e5bd39749c1d2f68f4"

TARGETS = {
    "linux-x86_64": {
        "tex": "x86_64-linux",
        "site": f"lib/python{PYTHON_VERSION}/site-packages",
        "platforms": ["manylinux2014_x86_64", "manylinux_2_17_x86_64", "manylinux_2_28_x86_64"],
    },
    "windows-x86_64": {"tex": "windows", "site": "Lib/site-packages", "platforms": ["win_amd64"]},
}

# The Qt parts that a window with a web view needs. PySide6 ships several hundred MB more.
QT_MODULES = set(
    "Core Gui Widgets Network DBus WebEngineCore WebEngineWidgets WebChannel PrintSupport Quick QuickWidgets "
    "Qml QmlModels QmlMeta QmlWorkerScript OpenGL OpenGLWidgets Positioning Svg WaylandClient "
    "WaylandEglClientHwIntegration WlShellIntegration XcbQpa".split()
)
QT_PLUGINS = set(
    "platforms iconengines imageformats tls xcbglintegrations wayland-decoration-client "
    "wayland-graphics-integration-client wayland-shell-integration platforminputcontexts platformthemes "
    "printsupport styles".split()
)
QT_FOLDERS = {"Qt", "lib", "libexec", "plugins", "resources", "translations"}


def copy(src: Path, dst: Path, *ignore: str) -> None:
    shutil.copytree(src, dst, symlinks=True, ignore=shutil.ignore_patterns(*ignore), dirs_exist_ok=True)


def prune_qt(pyside: Path) -> None:
    for item in list(pyside.iterdir()):
        name = item.name
        if item.is_dir():
            if name not in QT_FOLDERS:
                shutil.rmtree(item)
        elif name.startswith("Qt") and name.endswith((".so", ".pyd")):
            if name.split(".")[0].removeprefix("Qt") not in QT_MODULES:
                item.unlink()
        elif name.startswith("Qt6") and name.endswith(".dll"):
            if name.removeprefix("Qt6").removesuffix(".dll") not in QT_MODULES:
                item.unlink()
        elif name.endswith((".pyi", ".lib")) or name.startswith(("av", "sw")) and name.endswith(".dll"):
            item.unlink()
        elif name != "QtWebEngineProcess.exe" and (name.endswith(".exe") or "." not in name):
            item.unlink()

    qt = pyside / "Qt" if (pyside / "Qt").is_dir() else pyside
    for lib in (qt / "lib").glob("*.so*"):
        stem = lib.name.split(".")[0]
        if stem.startswith("libQt6") and stem.removeprefix("libQt6") not in QT_MODULES:
            lib.unlink()
        elif stem.startswith(("libav", "libsw")):
            lib.unlink()
    for folder in (qt / "plugins").iterdir():
        if folder.name not in QT_PLUGINS:
            shutil.rmtree(folder)
    for plugin in [*(qt / "plugins").rglob("*qpdf*"), *(qt / "plugins").rglob("*virtualkeyboard*")]:
        plugin.unlink()
    for folder in ("qml", "metatypes"):
        shutil.rmtree(qt / folder, ignore_errors=True)
    for item in (qt / "translations").iterdir():
        if item.is_file():
            item.unlink()


def add_python(bundle: Path, target: str, out: Path) -> None:
    info = TARGETS[target]
    home = out / "runtime" / "python"
    home.parent.mkdir(parents=True)
    with tarfile.open(bundle / "runtime" / "python" / f"{target}.tar.gz") as archive:
        archive.extractall(home.parent, filter="tar")  # contains a single `python` folder
    site = home / info["site"]
    wheels = sorted(str(w) for w in (bundle / "runtime" / "wheels" / target).glob("*.whl"))
    platforms = [arg for p in info["platforms"] for arg in ("--platform", p)]
    subprocess.run(
        [sys.executable, "-m", "pip", "install", "--quiet", "--no-index", "--no-deps", "--no-compile"]
        + ["--target", str(site), "--python-version", PYTHON_VERSION, "--implementation", "cp"]
        + ["--abi", f"cp{PYTHON_VERSION.replace('.', '')}", "--abi", "abi3", "--abi", "none"]
        + ["--only-binary=:all:", *platforms, *wheels],
        check=True,
    )
    prune_qt(site / "PySide6")
    shutil.rmtree(site / "bin", ignore_errors=True)
    # Makes `python -m app.launcher` work from any folder, without environment variables.
    depth = len((home / info["site"]).relative_to(out).parts)
    (site / "latexeditor.pth").write_text("/".join([".."] * depth) + "/backend\n")

    stdlib = site.parent
    for name in ("test", "idlelib", "turtledemo", "ensurepip"):
        shutil.rmtree(stdlib / name, ignore_errors=True)


def add_tex(bundle: Path, target: str, out: Path) -> None:
    src, dst = bundle / "runtime" / "tex", out / "tex"
    platform = TARGETS[target]["tex"]
    copy(src / "bin" / platform, dst / "bin" / platform)
    copy(src / "texmf-dist", dst / "texmf-dist", "doc", "source")
    for folder in ("texmf-var", "texmf-config", "texmf-local"):
        copy(src / folder, dst / folder)
    for file in ("texmf.cnf", "texmfcnf.lua", "LICENSE.CTAN", "LICENSE.TL", "release-texlive.txt"):
        shutil.copy2(src / file, dst / file)
    if target.startswith("windows"):
        for folder in ("tlperl", "tlgs", "TeXLive"):  # Perl and Ghostscript
            copy(src / "tlpkg" / folder, dst / "tlpkg" / folder)


def add_perl(out: Path) -> None:
    archive = out.parent / "perl-linux-amd64.tar.xz"
    if not archive.is_file():
        urllib.request.urlretrieve(PERL_URL, archive)
    if hashlib.sha256(archive.read_bytes()).hexdigest() != PERL_SHA256:
        archive.unlink()
        raise SystemExit("The Perl download does not match its checksum.")
    with tarfile.open(archive) as tar:
        tar.extractall(out / "runtime", filter="tar")
    (out / "runtime" / "perl-linux-amd64").rename(out / "runtime" / "perl")
    shutil.rmtree(out / "runtime" / "perl" / "man", ignore_errors=True)


def add_licenses(out: Path) -> None:
    for name in ("LICENSE", "NOTICE", "THIRD-PARTY-NOTICES.md"):
        shutil.copy2(REPO / name, out / name)
    copy(REPO / "licenses", out / "licenses")
    # Packages that `npm ci` installs for production end up in the built UI.
    lock = json.loads((REPO / "frontend" / "package-lock.json").read_text())
    for path, info in lock["packages"].items():
        if not path or info.get("dev"):
            continue
        folder = REPO / "frontend" / path
        name = path.split("node_modules/")[-1].replace("/", "__")
        for file in folder.glob("*") if folder.is_dir() else ():
            if file.is_file() and file.name.lower().startswith(("license", "licence", "notice", "copying")):
                dest = out / "licenses" / "npm" / name
                dest.mkdir(parents=True, exist_ok=True)
                shutil.copy2(file, dest / file.name)


def main() -> None:
    if len(sys.argv) != 4 or sys.argv[2] not in TARGETS:
        raise SystemExit(__doc__)
    bundle, target, out = Path(sys.argv[1]).resolve(), sys.argv[2], Path(sys.argv[3]).resolve()
    if out.exists():
        raise SystemExit(f"{out} already exists.")
    out.mkdir(parents=True)

    print("==> App")
    copy(bundle / "app", out, "__pycache__")
    (out / "packaged").write_text("The app keeps settings and projects in the user's own folders.\n")
    print("==> Python and Qt")
    add_python(bundle, target, out)
    print("==> LaTeX")
    add_tex(bundle, target, out)
    if target.startswith("linux"):
        print("==> Perl")
        add_perl(out)
    add_licenses(out)

    if f"{sys.version_info.major}.{sys.version_info.minor}" == PYTHON_VERSION:
        # Hash-based, because installers change file times.
        mode = py_compile.PycInvalidationMode.UNCHECKED_HASH
        for folder in ("backend", "runtime/python"):
            compileall.compile_dir(out / folder, quiet=2, invalidation_mode=mode, stripdir=str(out), workers=0)
    else:
        print(f"Note: run this with Python {PYTHON_VERSION} for a faster first start.")
    print(f"==> Ready: {out}")


if __name__ == "__main__":
    main()
