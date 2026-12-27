# Third-party software in the LatexEditor downloads

LatexEditor's own code is under the Apache License 2.0. The AppImage and the Windows installer also contain the programs below. Each keeps its own license, and each runs as a separate program or a replaceable library.

| Software | License | Source code |
|---|---|---|
| Qt 6 and PySide6 | LGPL 3.0 | <https://download.qt.io/official_releases/> (`qt/6.9`, `QtForPython`) |
| Chromium, inside Qt WebEngine | BSD 3-Clause and others | Included in the Qt source above |
| TeX Live | Free licenses that differ by package, including the LPPL and GPL | <https://tug.org/texlive/> and <https://ctan.org> |
| Python | PSF License 2.0 | <https://www.python.org/downloads/source/>, built by <https://github.com/astral-sh/python-build-standalone> |
| Perl (Linux) | Artistic License or GPL | <https://www.perl.org>, built by <https://github.com/skaji/relocatable-perl> |
| NSS and NSPR (Linux) | MPL 2.0 | <https://packages.debian.org/source/bullseye/nss> and `nspr` |
| X.Org helper libraries (Linux) | MIT and X11 | <https://packages.debian.org/bullseye/> |
| French spelling dictionary | MPL 2.0 | <https://grammalecte.net> |
| English spelling dictionary | MIT and BSD | <http://wordlist.aspell.net> |
| Python packages (FastAPI, Uvicorn and others) | See the `*.dist-info` folders | <https://pypi.org> |
| JavaScript packages (React, Monaco, PDF.js and others) | See `licenses/npm` | <https://www.npmjs.com> |
| IBM Plex fonts | SIL Open Font License 1.1 | <https://github.com/IBM/plex> |

Inside an installed copy, the license texts are in the `licenses` folder, in `tex/LICENSE.TL` and next to each Python package.

You may replace the Qt libraries with your own build. In the Windows version they are in `runtime\python\Lib\site-packages\PySide6`. For the AppImage, run it with `--appimage-extract` first and look in `usr/lib/latexeditor/runtime/python/lib/python3.12/site-packages/PySide6`.
