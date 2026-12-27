# LatexEditor

Local, single-user LaTeX editor that runs in its own desktop window. No web browser is needed. Run it either via the **Docker-free offline cross-OS bundle** (Linux, macOS, Windows — zero downloads on the target machine) or via **Docker**, which uses your browser.

## Download

Get the latest version from the [releases page](https://github.com/codinghaytam/Latex-editor/releases). LaTeX is included.

- **Linux:** the `.AppImage` file. Make it executable (`chmod +x`), then open it.
- **Windows 10 and 11:** the `-setup.exe` installer.

The options below are for building it yourself or running it in other ways.

## Option 1 — Offline Cross-OS Bundle (No Docker, Zero Downloads on Target)

Build one transferable bundle containing the pre-built offline UI (with local Monaco and EN/FR dictionaries), standalone Python runtimes, offline Python wheels, and a shared Portable TeX Live tree (`texmf-dist` stored once with per-OS `bin/`):

```bash
# Run once on a machine with internet access
./scripts/build-offline-bundle.sh --tex-scheme medium --archive tar.gz

# Smaller: only for the system you are on
./scripts/build-offline-bundle.sh --targets current --archive tar.gz
```

Transfer `dist-offline/latexeditor-offline/` (or the packed archive) to any Linux (`x86_64`/`aarch64`), macOS (`arm64`/`x86_64`), or Windows (`x86_64`) machine and install **completely offline** (no Docker, no admin/root, no downloads):

```bash
# Linux / macOS
./install.sh                  # installs to ~/.local/share/latexeditor (or ~/Library/Application Support/LatexEditor)
./install.sh --portable       # or run in-place directly from a USB/folder without copying TeX Live
latexeditor                   # opens the desktop window (also in the applications menu)
latexeditor --browser         # use the web browser instead
latexeditor --no-browser      # only run the server, on 127.0.0.1:8000
```

The window needs glibc 2.28 (2.39 on ARM), macOS 12 or Windows 10. On older systems the installer sets up the browser version. AI sign-in pages still open in your browser.

```powershell
# Windows (PowerShell, no admin required)
powershell -ExecutionPolicy Bypass -File .\install.ps1
powershell -ExecutionPolicy Bypass -File .\install.ps1 -Portable
latexeditor
```

Uninstall cleanly without deleting user projects (pass `--purge-projects` / `-PurgeProjects` to remove projects too):

```bash
./uninstall.sh                # Linux / macOS
```
```powershell
powershell -ExecutionPolicy Bypass -File .\uninstall.ps1   # Windows
```

## Option 2 — Docker

The Docker image uses **TeX Live scheme-full** (copied from `texlive/texlive:latest` into a Python 3.12 runtime). Expect:

- **Several GB** download on first build
- **~6–8 GB+** disk for the image
- First `docker compose up --build` can take a long time

```bash
cp .env.example .env   # optional: add AI keys
docker compose up --build
```

Open **http://localhost:8000**

Host folder `./projects` is bind-mounted to `/data/projects` in the container. A sample project is at `projects/hello-world/`.

## Environment & AI Subscriptions

By default (`AI_AUTH_MODE=auto`), **ChatGPT** and **Gemini** use your existing **subscriptions** through their official local CLIs (no API key needed):

- **ChatGPT subscription:** install Codex CLI and sign in once with `codex login`
- **Gemini subscription:** install Gemini CLI and sign in once with `gemini`

API keys remain supported as an optional fallback (or for OpenRouter):

| Variable | Purpose |
|----------|---------|
| `AI_AUTH_MODE` | `auto` (prefer subscription CLI, fallback to API), `subscription`, or `api` |
| `CODEX_CLI_BIN` | Path or name of Codex CLI binary (default: `codex`) |
| `GEMINI_CLI_BIN` | Path or name of Gemini CLI binary (default: `gemini`) |
| `OPENAI_API_KEY` | Optional OpenAI API fallback for ChatGPT |
| `GEMINI_API_KEY` | Optional Gemini API fallback for Gemini |
| `OPENROUTER_API_KEY` | Optional OpenRouter API key |
| `AUTOCOMPILE_DEBOUNCE_MS` | Wait after the last keystroke before autocompile (default: 600) |

Without a CLI login or API key, the editor and compile still work; AI chat shows setup instructions.

## Features (Phase 0–1)

- Monaco editor, file tree, PDF.js preview, compile log
- Engines: `pdflatex` / `xelatex` / `lualatex` via `latexmk`
- **Insert menu** for the common parts of a paper: title, abstract, sections, lists, tables, figures, charts, equations, theorems, code, algorithms, citations, bibliography. Open it with **Insert**, `Ctrl+I`, or by typing `/` on an empty line. Put the cursor in an existing element to change it from the same sidebar
- Autocompile (debounced), English/French spell markers
- AI panel: ChatGPT, Gemini, and OpenRouter, with model selection in the interface and per-provider prompt suites under `prompts/`

## Dual-dev (optional)

Production: FastAPI serves the built frontend from the image.

Desktop window from a checkout (after `npm run build` in `frontend/`):

```bash
cd backend && pip install -r requirements-desktop.txt
python -m app.launcher
```

Local UI iteration without rebuilding the image:

```bash
# terminal 1 — API (needs TeX in path, or use compose for API only)
cd backend && pip install -r requirements.txt
PROJECTS_ROOT=../projects PROMPTS_ROOT=../prompts STATIC_ROOT=../frontend/dist \
  uvicorn app.main:app --reload --port 8000

# terminal 2 — Vite (proxies /api → :8000)
cd frontend && npm install && npm run dev
```

Prefer Docker for compile — host does not need TeX.

## Making a release

1. Set the version in `frontend/package.json` and `backend/app/main.py`, and update `packaging/release-notes.md`.
2. Push to a `release/...` branch. GitHub builds the AppImage and the Windows installer and tries both, without publishing.
3. Push a tag such as `v0.1.0`. GitHub does the same and publishes the release.

## Layout

```
Dockerfile / docker-compose.yml
backend/          FastAPI (projects, compile, AI)
frontend/         React + Vite + Monaco
projects/         Bind-mounted user projects
packaging/        AppImage, Windows installer and their test
prompts/          chatgpt/, gemini/, and openrouter/ system prompt suites
```

## License

LatexEditor is licensed under the [Apache License 2.0](LICENSE). The ready-made downloads also contain Qt, TeX Live and other software under their own licenses. See [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md).
