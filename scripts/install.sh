#!/usr/bin/env bash
# Offline installer for LatexEditor on Linux and macOS.
# Requires NO Docker, NO root/sudo, and ZERO internet downloads on the target machine.
set -euo pipefail

BUNDLE_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

OS_NAME="$(uname -s)"
ARCH_NAME="$(uname -m)"

case "${OS_NAME}:${ARCH_NAME}" in
  Linux:x86_64|Linux:amd64)
    TARGET="linux-x86_64"
    TL_PLATFORM="x86_64-linux"
    DEFAULT_PREFIX="${XDG_DATA_HOME:-$HOME/.local/share}/latexeditor"
    ;;
  Linux:aarch64|Linux:arm64)
    TARGET="linux-aarch64"
    TL_PLATFORM="aarch64-linux"
    DEFAULT_PREFIX="${XDG_DATA_HOME:-$HOME/.local/share}/latexeditor"
    ;;
  Darwin:arm64|Darwin:aarch64)
    TARGET="macos-arm64"
    TL_PLATFORM="universal-darwin"
    DEFAULT_PREFIX="$HOME/Library/Application Support/LatexEditor"
    ;;
  Darwin:x86_64)
    TARGET="macos-x86_64"
    TL_PLATFORM="universal-darwin"
    DEFAULT_PREFIX="$HOME/Library/Application Support/LatexEditor"
    ;;
  *)
    echo "Error: Unsupported platform: ${OS_NAME} / ${ARCH_NAME}" >&2
    exit 1
    ;;
esac

PREFIX="${DEFAULT_PREFIX}"
BIN_DIR="$HOME/.local/bin"
PROJECTS_DIR="$HOME/LatexEditorProjects"
PORTABLE=0
NO_DESKTOP=0
USE_SYSTEM_PYTHON=0

usage() {
  cat <<EOF
LatexEditor offline installer (${TARGET})

Usage: $(basename "$0") [options]

Options:
  --prefix DIR         Install directory (default: ${DEFAULT_PREFIX})
  --bin-dir DIR        Launcher directory on PATH (default: ${BIN_DIR})
  --projects-dir DIR   User LaTeX projects folder (default: ${PROJECTS_DIR})
  --portable           Configure in-place inside this folder (no copying TeX Live)
  --no-desktop         Skip desktop/app launcher entry
  --use-system-python  Use host python3 if bundle has no standalone Python archive
  -h, --help           Show this help message
EOF
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --prefix) PREFIX="$2"; shift 2 ;;
    --bin-dir) BIN_DIR="$2"; shift 2 ;;
    --projects-dir) PROJECTS_DIR="$2"; shift 2 ;;
    --portable) PORTABLE=1; shift ;;
    --no-desktop) NO_DESKTOP=1; shift ;;
    --use-system-python) USE_SYSTEM_PYTHON=1; shift ;;
    -h|--help) usage; exit 0 ;;
    *) echo "Unknown option: $1" >&2; usage >&2; exit 2 ;;
  esac
done

# Validate bundle layout (must be run from a built offline bundle).
if [[ ! -d "${BUNDLE_DIR}/app/backend" || ! -f "${BUNDLE_DIR}/app/frontend/dist/index.html" ]]; then
  cat >&2 <<EOF
Error: This script must be run from inside a built offline bundle directory.
Expected:
  ${BUNDLE_DIR}/app/backend/
  ${BUNDLE_DIR}/app/frontend/dist/index.html

To build the offline bundle first (on a machine with internet access), run:
  ./scripts/build-offline-bundle.sh
EOF
  exit 1
fi

PYTHON_ARCHIVE="${BUNDLE_DIR}/runtime/python/${TARGET}.tar.gz"
WHEELS_DIR="${BUNDLE_DIR}/runtime/wheels/${TARGET}"
BUNDLE_TEX_DIR="${BUNDLE_DIR}/runtime/tex"

if [[ "${PORTABLE}" -eq 1 ]]; then
  INSTALL_DIR="${BUNDLE_DIR}/installed-${TARGET}"
  PROJECTS_DIR="${BUNDLE_DIR}/projects"
else
  INSTALL_DIR="${PREFIX}"
fi

echo "==> Installing LatexEditor offline (${TARGET})"
echo "    Install dir  : ${INSTALL_DIR}"
echo "    Projects dir : ${PROJECTS_DIR}"
if [[ "${PORTABLE}" -eq 1 ]]; then
  echo "    Mode         : portable (in-place)"
else
  echo "    Launcher dir : ${BIN_DIR}"
fi

mkdir -p "${INSTALL_DIR}/bin" "${INSTALL_DIR}/runtime" "${PROJECTS_DIR}"

# 1. Copy application code & static UI
echo "==> [1/5] Installing application files..."
rm -rf "${INSTALL_DIR}/backend" "${INSTALL_DIR}/frontend" "${INSTALL_DIR}/prompts"
mkdir -p "${INSTALL_DIR}/backend" "${INSTALL_DIR}/frontend/dist" "${INSTALL_DIR}/prompts"
cp -a "${BUNDLE_DIR}/app/backend/." "${INSTALL_DIR}/backend/"
cp -a "${BUNDLE_DIR}/app/frontend/dist/." "${INSTALL_DIR}/frontend/dist/"
cp -a "${BUNDLE_DIR}/app/prompts/." "${INSTALL_DIR}/prompts/"

if [[ -f "${BUNDLE_DIR}/.env.example" && ! -f "${INSTALL_DIR}/.env" ]]; then
  cp "${BUNDLE_DIR}/.env.example" "${INSTALL_DIR}/.env"
fi

if [[ -f "${BUNDLE_DIR}/uninstall.sh" ]]; then
  cp -a "${BUNDLE_DIR}/uninstall.sh" "${INSTALL_DIR}/uninstall.sh"
  chmod +x "${INSTALL_DIR}/uninstall.sh"
fi

# Seed starter projects without overwriting user projects.
if [[ -d "${BUNDLE_DIR}/app/projects-template" ]]; then
  for proj in "${BUNDLE_DIR}/app/projects-template/"*; do
    [[ -d "$proj" ]] || continue
    name="$(basename "$proj")"
    if [[ ! -e "${PROJECTS_DIR}/${name}" ]]; then
      cp -a "$proj" "${PROJECTS_DIR}/${name}"
    fi
  done
fi

# 2. Extract standalone Python runtime (strictly offline)
echo "==> [2/5] Setting up isolated Python runtime (offline)..."
PY_HOME="${INSTALL_DIR}/runtime/python"
PYTHON_BIN=""

if [[ -f "${PYTHON_ARCHIVE}" ]]; then
  rm -rf "${PY_HOME}"
  mkdir -p "${PY_HOME}"
  tar -xzf "${PYTHON_ARCHIVE}" -C "${PY_HOME}" --strip-components=1
  if [[ -x "${PY_HOME}/bin/python3" ]]; then
    PYTHON_BIN="${PY_HOME}/bin/python3"
  elif [[ -x "${PY_HOME}/python/bin/python3" ]]; then
    PYTHON_BIN="${PY_HOME}/python/bin/python3"
  fi
elif [[ "${USE_SYSTEM_PYTHON}" -eq 1 ]] && command -v python3 >/dev/null 2>&1; then
  rm -rf "${PY_HOME}"
  python3 -m venv "${PY_HOME}"
  PYTHON_BIN="${PY_HOME}/bin/python3"
else
  echo "Error: Standalone Python archive not found: ${PYTHON_ARCHIVE}" >&2
  echo "       Rebuild the bundle with --targets including ${TARGET}, or pass --use-system-python." >&2
  exit 1
fi

if [[ -z "${PYTHON_BIN}" || ! -x "${PYTHON_BIN}" ]]; then
  echo "Error: Could not locate python3 inside ${PY_HOME}" >&2
  exit 1
fi

# 3. Install Python dependencies strictly offline from bundled wheels
echo "==> [3/5] Installing Python packages from local wheelhouse (no network)..."
if [[ ! -d "${WHEELS_DIR}" ]]; then
  echo "Error: Offline wheels directory not found: ${WHEELS_DIR}" >&2
  exit 1
fi

PIP_NO_INDEX=1 PIP_DISABLE_PIP_VERSION_CHECK=1 \
  "${PYTHON_BIN}" -m pip install \
    --no-index \
    --find-links "${WHEELS_DIR}" \
    --quiet \
    -r "${INSTALL_DIR}/backend/requirements.txt"

# The desktop window needs Qt, which some older systems cannot run. Fall back to the browser there.
DESKTOP_WINDOW=0
if PIP_NO_INDEX=1 PIP_DISABLE_PIP_VERSION_CHECK=1 \
    "${PYTHON_BIN}" -m pip install --no-index --find-links "${WHEELS_DIR}" --quiet \
      -r "${INSTALL_DIR}/backend/requirements-desktop.txt" \
  && PYTHONPATH="${INSTALL_DIR}/backend" "${PYTHON_BIN}" -c "import app.desktop"; then
  DESKTOP_WINDOW=1
else
  echo "    Note: the desktop window cannot run on this system (see above). Using the web browser instead."
fi

# 4. Wire Portable TeX Live (copy only this OS's binaries in standard mode)
TEX_BIN_RESOLVED=""
if [[ -d "${BUNDLE_TEX_DIR}/bin/${TL_PLATFORM}" ]]; then
  if [[ "${PORTABLE}" -eq 1 ]]; then
    echo "==> [4/5] Linking Portable TeX Live in-place (${TL_PLATFORM})..."
    TEX_BIN_RESOLVED="${BUNDLE_TEX_DIR}/bin/${TL_PLATFORM}"
  else
    echo "==> [4/5] Installing Portable TeX Live for ${TL_PLATFORM}..."
    DST_TEX="${INSTALL_DIR}/tex"
    rm -rf "${DST_TEX}"
    mkdir -p "${DST_TEX}/bin"
    cp -a "${BUNDLE_TEX_DIR}/bin/${TL_PLATFORM}" "${DST_TEX}/bin/${TL_PLATFORM}"
    for item in "${BUNDLE_TEX_DIR}/"*; do
      [[ -e "$item" ]] || continue
      base="$(basename "$item")"
      [[ "$base" == "bin" ]] && continue
      cp -a "$item" "${DST_TEX}/${base}"
    done
    TEX_BIN_RESOLVED="${DST_TEX}/bin/${TL_PLATFORM}"
  fi
else
  echo "==> [4/5] Note: Bundled TeX Live for ${TL_PLATFORM} not present in bundle; will fall back to system PATH."
fi

# 5. Write launcher & desktop integration
echo "==> [5/5] Creating launcher..."
LAUNCHER="${INSTALL_DIR}/bin/latexeditor"
cat > "${LAUNCHER}" <<EOF
#!/usr/bin/env bash
set -euo pipefail
export LATEXEDITOR_HOME="${INSTALL_DIR}"
export PROJECTS_ROOT="\${PROJECTS_ROOT:-${PROJECTS_DIR}}"
export PROMPTS_ROOT="${INSTALL_DIR}/prompts"
export STATIC_ROOT="${INSTALL_DIR}/frontend/dist"
export PYTHONPATH="${INSTALL_DIR}/backend\${PYTHONPATH:+:\$PYTHONPATH}"
EOF

if [[ -n "${TEX_BIN_RESOLVED}" ]]; then
  cat >> "${LAUNCHER}" <<EOF
export TEX_BIN_DIR="${TEX_BIN_RESOLVED}"
export PATH="${TEX_BIN_RESOLVED}:\${PATH}"
EOF
fi

cat >> "${LAUNCHER}" <<EOF
EOF
if [[ "${DESKTOP_WINDOW}" -eq 1 ]]; then
  echo "exec \"${PYTHON_BIN}\" -m app.launcher \"\$@\"" >> "${LAUNCHER}"
else
  cat >> "${LAUNCHER}" <<EOF
if [[ \$# -eq 0 ]]; then set -- --browser; fi
exec "${PYTHON_BIN}" -m app.launcher "\$@"
EOF
fi
chmod +x "${LAUNCHER}"

DESKTOP_FILE=""
if [[ "${PORTABLE}" -eq 1 ]]; then
  ln -sf "${LAUNCHER}" "${BUNDLE_DIR}/latexeditor"
else
  mkdir -p "${BIN_DIR}"
  ln -sf "${LAUNCHER}" "${BIN_DIR}/latexeditor"

  if [[ "${NO_DESKTOP}" -eq 0 ]]; then
    if [[ "${OS_NAME}" == "Linux" ]]; then
      APPS_DIR="${XDG_DATA_HOME:-$HOME/.local/share}/applications"
      mkdir -p "${APPS_DIR}"
      DESKTOP_FILE="${APPS_DIR}/latexeditor.desktop"
      cat > "${DESKTOP_FILE}" <<EOF
[Desktop Entry]
Type=Application
Name=LatexEditor
Comment=Local offline LaTeX IDE
Exec="${LAUNCHER}"
Icon=${INSTALL_DIR}/frontend/dist/bird.svg
Terminal=$( [[ "${DESKTOP_WINDOW}" -eq 1 ]] && echo false || echo true )
StartupWMClass=latexeditor
Categories=Office;Education;Development;
EOF
    elif [[ "${OS_NAME}" == "Darwin" ]]; then
      mkdir -p "$HOME/Applications"
      rm -f "$HOME/Applications/LatexEditor.command"  # from versions that opened a browser
      if [[ "${DESKTOP_WINDOW}" -eq 1 ]]; then
        DESKTOP_FILE="$HOME/Applications/LatexEditor.app"
        APP_EXE="${DESKTOP_FILE}/Contents/MacOS/LatexEditor"
        mkdir -p "$(dirname "${APP_EXE}")"
        cat > "${DESKTOP_FILE}/Contents/Info.plist" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleName</key><string>LatexEditor</string>
  <key>CFBundleIdentifier</key><string>local.latexeditor</string>
  <key>CFBundleExecutable</key><string>LatexEditor</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>NSHighResolutionCapable</key><true/>
</dict>
</plist>
EOF
      else
        DESKTOP_FILE="$HOME/Applications/LatexEditor.command"
        APP_EXE="${DESKTOP_FILE}"
      fi
      cat > "${APP_EXE}" <<EOF
#!/usr/bin/env bash
exec "${LAUNCHER}"
EOF
      chmod +x "${APP_EXE}"
    fi
  fi
fi

# Record install metadata for uninstall.sh
cat > "${INSTALL_DIR}/install-meta.env" <<EOF
INSTALL_DIR="${INSTALL_DIR}"
BIN_LINK="$( [[ "${PORTABLE}" -eq 1 ]] && echo "${BUNDLE_DIR}/latexeditor" || echo "${BIN_DIR}/latexeditor" )"
PROJECTS_DIR="${PROJECTS_DIR}"
DESKTOP_FILE="${DESKTOP_FILE}"
TARGET="${TARGET}"
PORTABLE="${PORTABLE}"
EOF

echo "==> Running offline self-check..."
"${LAUNCHER}" --check

echo ""
echo "LatexEditor installed successfully (100% offline)."
if [[ "${PORTABLE}" -eq 1 ]]; then
  echo "  Start with: ${BUNDLE_DIR}/latexeditor"
else
  echo "  Start with: ${BIN_DIR}/latexeditor"
  case ":${PATH}:" in
    *":${BIN_DIR}:"*) ;;
    *) echo "  Tip: add '${BIN_DIR}' to your PATH to run 'latexeditor' from anywhere." ;;
  esac
fi
echo "  Projects  : ${PROJECTS_DIR}"
echo "  Uninstall : ${INSTALL_DIR}/uninstall.sh"
