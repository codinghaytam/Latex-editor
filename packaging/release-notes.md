The first release of LatexEditor: write LaTeX and see the PDF as you type. LaTeX is included, so there is nothing else to install, and it works offline.

## Download

| System | File |
|---|---|
| Linux (64-bit) | `LatexEditor-0.1.0-x86_64.AppImage` |
| Windows 10 or 11 (64-bit) | `LatexEditor-0.1.0-windows-x86_64-setup.exe` |

**Linux.** Make the file executable, then double-click it, or run:

```bash
chmod +x LatexEditor-0.1.0-x86_64.AppImage
./LatexEditor-0.1.0-x86_64.AppImage
```

If it reports a FUSE error, add `--appimage-extract-and-run`. It needs glibc 2.31 or later, which most systems from 2020 on have.

**Windows.** Run the installer. It needs no administrator password. Windows may show "Windows protected your PC" because the file isn't signed: choose **More info**, then **Run anyway**. You can check the file against `SHA256SUMS` first.

Your projects are stored in the `LatexEditorProjects` folder in your home folder. Uninstalling keeps them.

## What it can do

- Edit with live PDF preview, error markers, and English and French spellcheck
- Compile with pdfLaTeX, XeLaTeX or LuaLaTeX
- Insert tables, figures, equations, citations and other parts of a paper from a menu, and change them later
- Optional AI help with your own ChatGPT, Gemini or OpenRouter account

## Known limits

- The first compile can take up to a minute while LaTeX prepares its fonts.
- On Linux, EPS images need Ghostscript to be installed. PNG, JPG and PDF images always work.
- There is no macOS download yet.

LatexEditor is licensed under Apache 2.0. The downloads also contain Qt, TeX Live and other software under their own licenses, listed in `THIRD-PARTY-NOTICES.md`.
