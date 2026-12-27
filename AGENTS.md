# AGENTS.md: LatexEditor project context

Read this before working on the repo. It describes the app as of **2026-12-27**. If something here disagrees with the code, the code is right. Update this file when you change something it describes.

Related docs: `README.md` (install/run), `PRODUCT.md` (product intent), `DESIGN.md` (visual rules). Keep to all three.

---

## 1. What the app is

A **local, single-user LaTeX editor in a desktop window**. FastAPI backend plus React/Vite/Monaco frontend, shown in a Qt window (PySide6). It can also run in a browser, and does so in Docker. The backend serves the built UI and runs `latexmk` on projects stored as plain folders on disk. Editing and compiling work **fully offline**. AI help is optional and only runs when the user triggers it.

Product priorities from `PRODUCT.md`:
- source and PDF stay readable during long sessions
- keyboard editing and multi-file navigation keep working
- **the last good PDF stays visible while the user fixes errors**

Design rules from `DESIGN.md`:
- the blue jay logo (`frontend/public/bird.svg`), in brass with a transparent collar, eye and wing line, appears with no wordmark
- palette: ink `#151e2b` for source, navy `#101823` for navigation, slate `#344354` for the PDF surface, mist `#e3ebf5` for text, brass `#ffd074` for the primary action and active state
- fonts: IBM Plex Sans and IBM Plex Mono, both bundled locally
- file list, source tab and PDF controls share one row
- the log and AI assistant open on demand
- on narrow screens, one pane shows at a time with persistent navigation

Maturity: an MVP that has been polished and works. README calls it "Phase 0–1". Milestones so far:
1. MVP, offline bundle, subscription AI
2. in-app AI sign-in and settings UI
3. live compile rewrite, editor redesign, test suite
4. element sidebar: insert and edit tables, figures, equations, citations and so on
5. desktop window, spellcheck in a worker, shorter autocompile wait
6. release 0.1.0: AppImage and Windows installer, Apache 2.0 license

## 2. Repo layout

```
backend/app/
  main.py            FastAPI app, CORS (localhost only), /api/health, SPA fallback serving frontend/dist
  config.py          pydantic-settings; resolves app root, projects/prompts/static dirs, bundled TeX bin
  launcher.py        `latexeditor` CLI entry: desktop window by default, or --browser / --no-browser
  desktop.py         the Qt window: server thread, single instance, save on close, downloads, links
  packaged.py        user folders for the AppImage and Windows app; runs before config is imported
  models.py          all Pydantic request/response models (mirrored by hand in frontend/src/api/client.ts)
  routers/           projects.py, compile.py, ai.py (thin, delegate to services)
  services/
    projects.py      project/file CRUD, name + path-traversal validation, tree (hides aux files)
    compile.py       latexmk runner, cancel/supersede, process-tree kill, log parsing → diagnostics
    ai.py            ChatGPT/Gemini/OpenRouter; subscription CLIs (codex/gemini) or API keys; login flows
backend/tests/test_app.py   32 unittest tests (real latexmk; see §7)
frontend/src/
  App.tsx            ~1330 lines: all app state (projects, file, save, compile WS, layout, theme, panes)
  api/client.ts      typed fetch wrapper + TS mirrors of backend models
  components/        MonacoEditor, FileTree, PdfPreview (pdf.js), PreviewStack, LogPanel, Outline, AiPanel,
                     ElementSidebar (picker + forms), ElementFields (form controls, grid editor)
  elements/          the element engine, no React: definitions.ts (catalogue), document.ts (find, place,
                     preamble), latex.ts (scanner, escaping), slash.ts ("/" menu), elements.test.ts
  editor/            latexLanguage.ts (Monarch grammar LaTeX+BibTeX, completions/snippets),
                     latexThemes.ts (ink, dark+, monokai, light+), monacoSetup.ts (local Monaco, no CDN)
  hooks/             spellcheck.ts (markers), spell.worker.ts (nspell), proseWords.ts (LaTeX masking), useDebouncedCallback.ts,
                     useElementAtCursor.ts
  styles/app.css     the only stylesheet
frontend/public/dicts/{en,fr}   Hunspell dicts (copied by scripts/copy-dicts.mjs on postinstall)
prompts/<provider>/<id>/{meta.json,system.md}   AI system prompt suites (chatgpt, gemini, openrouter)
projects/            user projects (bind-mounted in Docker); sample: projects/hello-world
scripts/             build-offline-bundle.sh, install.sh/.ps1, uninstall.sh/.ps1
dist-offline/        built offline bundle (gitignored, ~4 GB, includes Portable TeX Live)
packaging/           release builds: build_payload.py, build-appimage.sh, windows/, smoke_test.py, release-notes.md
.github/workflows/release.yml   builds, tries and publishes releases
Dockerfile, docker-compose.yml
```

## 3. Runtime and configuration

- **Settings** (`backend/app/config.py`) come from env vars and `.env`. It reads `<app root>/.env` first, then `./.env`.
- **App root:** `LATEXEDITOR_HOME` or `APP_ROOT`, otherwise the repo/bundle root.
- **Default paths:**
  - `PROJECTS_ROOT` is `<root>/projects`, or `/data/projects` inside Docker.
  - `PROMPTS_ROOT` is `<root>/prompts`.
  - `STATIC_ROOT` is `<root>/frontend/dist`.
- **TeX discovery:** `tex_bin_dir` auto-detects a bundled TeX Live under `tex/bin`, `runtime/tex/bin` or **`dist-offline/latexeditor-offline/runtime/tex/bin`**, then picks the per-OS subfolder. So in the dev checkout the backend uses the 4 GB bundled TeX even though there is no `latexmk` on the host PATH. `build_compile_env()` puts it first on PATH and sets `max_print_line=1000` so log lines don't wrap and diagnostics parse cleanly.
- **Other settings:** `AI_AUTH_MODE` (`auto|subscription|api`), `CODEX_CLI_BIN`, `GEMINI_CLI_BIN`, `*_API_KEY`, `AI_CLI_TIMEOUT_SECONDS`=120, `COMPILE_TIMEOUT_SECONDS`=90, `COMPILE_MAX_LOG_LINES`=4000, `AUTOCOMPILE_DEBOUNCE_MS`=600, `HOST`=127.0.0.1, `PORT`=8000.
- **Settings cache:** `get_settings()` is `lru_cache`d. Code that changes env at runtime has to call `get_settings.cache_clear()`, as AI config updates and the launcher do.

### Desktop window (`backend/app/desktop.py`)
- The API runs in a background thread of the same process, on 127.0.0.1 only. Port 47615 is fixed because the theme and layout live in `localStorage`, which is per address. If it is taken, any free port is used.
- PySide6 is in `requirements-desktop.txt`, separate from `requirements.txt`, so Docker doesn't install it. It is pinned to 6.9 for older glibc and macOS versions.
- Closing the window sends the page a `latexeditor:save` event, waits 300 ms, then asks the page to close. `beforeunload` still warns if saving failed.
- A second launch with the same projects folder brings the open window forward.
- Links to other sites open in the user's browser. "Open PDF" opens a second app window.
- On exit, delete pages before their profile, or Qt crashes.
- Windows has no console in this mode: start subprocesses with `creationflags=NO_CONSOLE` (`config.py`).
- For tests without a screen: `QT_QPA_PLATFORM=offscreen` and `QTWEBENGINE_CHROMIUM_FLAGS=--disable-gpu`.

### Ways to run
- **Offline bundle (main target):** `scripts/build-offline-bundle.sh` packs prebuilt UI, python-build-standalone runtimes, offline wheels and one shared Portable TeX Live (`texmf-dist` once, per-OS `bin/`). It targets linux x86_64/aarch64, macOS arm64/x86_64 and windows x86_64. `install.sh`/`install.ps1` install it with no network and no root, or run it in place with `--portable`. The user runs `latexeditor` or the menu entry. `--targets current` builds for one system only. If Qt cannot run, the installers set up `--browser`.
- **Releases:** a `v*` tag makes GitHub Actions build and publish an AppImage and a Windows installer. A push to `release/**` does everything except publishing.
  - `build_payload.py` turns an offline bundle into one app folder with Python, a trimmed Qt and one platform's TeX. New Qt modules must be added to `QT_MODULES` there.
  - A `packaged` file in the app root turns on `packaged.py`: projects in `~/LatexEditorProjects`, settings and API keys in the user's config folder, TeX caches in the cache folder. The AppImage is read-only, so never write to the app root.
  - The AppImage includes Perl for latexmk and libraries from Debian 11. Qt's sandbox is turned off where Linux blocks user namespaces, such as Ubuntu 24.04.
  - GitHub refuses release files over 2 GB.
- **Docker:** TeX Live scheme-full from `texlive/texlive:latest` on python:3.12-slim. The image is huge (6–8 GB+).
- **Dev:** run `uvicorn app.main:app --reload` from `backend/` with `PROJECTS_ROOT`, `PROMPTS_ROOT` and `STATIC_ROOT` set, plus `npm run dev` in `frontend/`. Vite listens on 5173 and proxies `/api` (including WS) to :8000.

## 4. Backend API (all under `/api`)

**Projects** (`routers/projects.py`):
- `GET/POST /projects`, `GET/DELETE /projects/{name}`
- `GET/PUT /projects/{name}/settings`
- `GET /projects/{name}/tree`
- `GET/PUT/DELETE /projects/{name}/files/{path}`
- `POST /projects/{name}/files` (create a file or directory)
- `PUT /projects/{name}/images/{path}` (raw body; PNG/JPG/PDF/EPS up to 50 MB; never overwrites, returns the path used)

**Compile** (`routers/compile.py`):
- `POST /projects/{name}/compile` returns a `CompileResult`.
- `POST /projects/{name}/compile/cancel`.
- `WS /projects/{name}/compile/ws` **is what the UI uses**:
  - the client sends `{engine, force}`
  - the server streams `{type:"log", line}`, then one final `pdfReady|done|error|cancelled` event carrying `ok`, `message`, `pdf_available`, `pdf_updated` and `diagnostics`
  - the client may send `{type:"cancel"}`
  - a disconnect kills latexmk
- `GET /projects/{name}/compile/stream` is an SSE alternative. The UI doesn't use it.
- `GET /projects/{name}/pdf` serves `latest.pdf` with no-store headers.

**AI** (`routers/ai.py`):
- `GET /ai/providers`, `GET /ai/prompts/{provider}`, `GET /ai/models/{provider}`
- `POST /ai/chat`
- `GET/PUT /ai/config`
- `POST /ai/auth/{provider}/login|logout|cancel`, `GET /ai/auth/{provider}/status`

**Health:** `GET /api/health` returns `tex_available` and `autocompile_debounce_ms`.

### Key behaviours and invariants
- **Project data:** each project is a folder. Per-project settings live in `.latexeditor.json`: `main_file`, `engine` (pdflatex/xelatex/lualatex), `spell_lang` (en/fr), `autocompile`.
- **Security:** project names must match `^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$`. Every file path goes through `resolve_under_project`, which rejects traversal and symlink escapes. Tests cover this, so don't weaken it.
- **Build output:** goes to `<project>/.latexeditor-build/<engine>/`, which contains its own `.gitignore`. After a successful compile, the PDF is copied **atomically** to `.latexeditor-build/latest.pdf` (with retries for Windows locks). A failed compile never replaces `latest.pdf`, which is how "keep the last good PDF" works.
- **latexmk flags:** `-norc -<engine> -no-shell-escape -interaction=nonstopmode -file-line-error -outdir=... [-g] main`. `-norc` and `-no-shell-escape` are deliberate safety choices.
- **Concurrency:** state is kept per project and per event loop, with an `asyncio.Lock`. A **new compile supersedes** any running or queued one for that project ("latest wins"). latexmk runs in its own process group or session, and cancel/timeout kills the **whole tree**: SIGTERM, a 2 s grace period, then SIGKILL (`taskkill /T /F` on Windows).
- **Diagnostics:** `parse_compile_diagnostics` reads the TeX `.log` and falls back to latexmk stdout. It handles `file:line: msg`, `! msg` with `l.N` context, LaTeX/package warnings and over/underfull boxes, and deduplicates the results. Warnings come only from the final log, because the stdout also holds warnings that later passes resolved.
- **Errors:** user-facing error text is plain and non-technical, raised as `HTTPException(detail=...)`. A global handler turns anything else into a generic 500.
- **AI auth modes:**
  - In `auto`, ChatGPT and Gemini use the subscription CLI if it is installed and signed in. Otherwise they fall back to an API key. OpenRouter is API-only.
  - **ChatGPT subscription** runs `codex exec --sandbox read-only --ephemeral -o <file> -`.
  - **Gemini subscription** runs `gemini --approval-mode plan -o text -p ...`.
  - The prompt goes in on stdin, prefixed with "don't run shell commands or modify files".
  - Login flows start the CLI's login, scrape the URL and device code from its output, and the UI polls `/status`.
  - `PUT /ai/config` **writes API keys into `main_env_file()`**, which is `<app root>/.env` unless packaged, (chmod 600) and updates `os.environ`.
- **Model lists** are hard-coded in `services/ai.py`, in `SUBSCRIPTION_MODEL_OPTIONS` and `API_MODEL_OPTIONS`. Some IDs will go stale.

## 5. Frontend behaviour

- **State:** `App.tsx` owns nearly all of it. Refs mirror state (`projectRef`, `settingsRef`, `compileGenRef`) so async callbacks can detect stale work.
- **Saving:** debounced autosave. Saves are serialized through `savePromiseRef`, and `flushPendingSave()` runs before every compile, project switch or file switch. The page warns on unload when there are unsaved edits.
- **Shortcut:** Ctrl/Cmd+S saves and compiles immediately.
- **Compiling:** with autocompile on, edits trigger a compile after `compileDebounceMs` (taken from `/api/health`). Each compile opens a fresh WebSocket. A generation counter (`compileGenRef`) drops messages from old sockets. Log lines are batched into the UI through `requestAnimationFrame`. `pdfTick` goes up when `pdf_updated` comes back, and that makes `PdfPreview` reload.
- **Refocus:** when the window regains focus, the app re-reads projects and the tree. It reloads the open file only if there are no unsaved edits.
- **PdfPreview** (pdf.js, local worker):
  - shows **one page at a time**, with page navigation and zoom (fit-width or a number)
  - renders offscreen and copies to the visible canvas, so there's no flicker
  - keeps the scroll position across recompiles
  - has no SyncTeX
- **Diagnostics:** shown as Monaco markers. Clicking an entry in `LogPanel` jumps to its file and line.
- **Outline:** lists sections parsed from the current source.
- **Spellcheck:** nspell with EN/FR dictionaries, in a web worker because loading the French one takes about 3 s. `maskLatex()` hides commands and math so they aren't checked, and results become Monaco markers under owner `"spellcheck"`.
- **AI panel:** pick a provider, model and prompt template, plus sign-in and settings. Each message is sent **on its own**, with no conversation history going to the backend. The context sent is the current document plus diagnostics (`buildContext`). Replies can be inserted into the editor (`onInsertText`).
- **Layout:** `react-resizable-panels`. Layout and theme persist in `localStorage`. Narrow screens use a pane switcher.
- **Offline-safe:** Monaco, pdf.js, fonts and dictionaries are all bundled. Don't add CDN dependencies.
- **Binary files:** the UI recognises binary file types (`isBinaryPath`) and doesn't open them as text. Images can be uploaded from the figure forms (into `figures/`); other binaries can't be added from the UI.

### Element sidebar
- **Use:** the Insert button, Ctrl/Cmd+I or `/` on an empty line opens the picker. When the cursor is in a known element, the sidebar shows its form, and changes rewrite the source as the user types.
- **The source is the only state.** There are no marker comments. Each definition in `definitions.ts` has `build(values)` and `parse(block)`.
- **Never lose the user's LaTeX:** a form opens only if `build(parse(block))` gives back the same canonical source (`readElement`). Otherwise the sidebar says to edit the source. Keep this check when adding elements.
- **Escaping:** prose fields go through `escapeText`, formulas through `safeMath`, keys and paths through `safeKey`/`safePath`. Output must always have balanced braces.
- **Placing:** `planInsert` avoids splitting paragraphs and never lands inside a table, formula or listing. With the cursor outside the body, it uses the end of the text.
- **Packages:** `needs()` lists what an element requires. `planPreamble` adds only what is missing, to the open file or, for a chapter file, to the main file on disk. Use only packages in the bundled TeX Live (scheme medium).
- **New source** writes the `.bib` entry, cites it at the cursor and adds a bibliography if there is none.
- **To add an element:** write an `ElementDef`, add it to `ELEMENTS`, give it an icon in `ElementSidebar.tsx`, and add variants to `VARIANTS` in the tests.

## 6. Known gaps and issues (good next tasks)

- **Elements:** merged table cells, partial rules (`\cmidrule`), `longtable` and comments inside an element can only be edited in the source. Renaming a label doesn't update references to it.
- **Files:** no upload except images, and no rename/move endpoint.
- **AI chat:**
  - no conversation memory
  - no streaming replies
  - hard-coded model lists
  - subscription mode needs `codex` or `gemini` on the host, and **the Docker image doesn't include them**, so subscription mode doesn't work in Docker
- **PDF preview:** no SyncTeX (source↔PDF jump), no continuous scroll, no text search.
- **docker-compose:**
  - It mounts `./frontend/dist` read-only over the image's built UI. If the host has no `frontend/dist`, the empty mount hides the UI and `/` stops serving the SPA.
  - It doesn't pass `AI_AUTH_MODE`.
  - It binds 0.0.0.0, and the API has **no authentication** (CORS only allows localhost, but anyone who can reach the port can use it).
- **Tests:**
  - frontend tests cover `elements/` only; no component tests and no linter config
  - the release workflow tries the AppImage and the Windows installer; `install.ps1` and everything on macOS have not been run since the desktop window was added
  - backend tests use `unittest`; pytest isn't installed in the venv
- **Code shape:** `App.tsx` is large (~1330 lines) and could be split into hooks (compile, save, project). `client.ts` types are kept in sync with `models.py` by hand, so update both.

## 7. How to verify changes

```bash
# Backend tests (real latexmk from the bundled TeX in dist-offline; ~15 s, 32 tests, all passing as of 2026-12-27)
PYTHONPATH=backend backend/.venv/bin/python -m unittest discover -s backend/tests -v

# Element tests (Node's own runner, needs Node 22.18+; typesets every element when dist-offline is present; ~40 s)
cd frontend && npm test

# Frontend type check / build
cd frontend && npx tsc --noEmit        # passes as of 2026-12-27
cd frontend && npm run build           # tsc + vite build → frontend/dist (served by FastAPI)

# Toolchain sanity
cd backend && ../backend/.venv/bin/python -m app.launcher --check
```

The tests set `PROJECTS_ROOT` to a temp dir. They compile with every engine and cover:
- cancel and supersede
- timeouts
- WebSocket disconnect killing latexmk (checked through `/proc`, so Linux only)
- path traversal and symlink escapes
- CORS
- the server-only mode and the desktop window (needs PySide6; Linux only)
- diagnostic parsing

If `dist-offline/` is missing and no TeX is on PATH, the compile tests will fail.

## 8. Conventions for agents

- Keep the app **offline-first** and **local-only**: no telemetry, no CDNs, no network calls except the AI provider the user picked.
- Backend: thin routers, logic in `services/`, Pydantic models in `models.py`, plain-language `HTTPException` messages.
- Every file path from a client goes through `resolve_under_project`.
- Long-running subprocesses use their own process group and must be killable as a whole tree.
- When an API shape changes, update `models.py`, `api/client.ts` and the tests together.
- UI work follows `DESIGN.md` and uses only the palette and Plex fonts.
- Don't commit `.env`, `dist-offline/`, `frontend/dist/` or build artefacts (see `.gitignore`).
