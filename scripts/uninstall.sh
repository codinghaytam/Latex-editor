#!/usr/bin/env bash
# Clean uninstaller for LatexEditor on Linux and macOS.
# Preserves user projects by default unless --purge-projects is passed.
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
OS_NAME="$(uname -s)"
if [[ "${OS_NAME}" == "Darwin" ]]; then
  DEFAULT_PREFIX="$HOME/Library/Application Support/LatexEditor"
else
  DEFAULT_PREFIX="${XDG_DATA_HOME:-$HOME/.local/share}/latexeditor"
fi

PREFIX=""
PURGE_PROJECTS=0

usage() {
  cat <<EOF
Usage: $(basename "$0") [options]

Options:
  --prefix DIR       Install directory to remove (default: auto-detected)
  --purge-projects   Also delete the user projects directory (DESTRUCTIVE)
  -h, --help         Show this help message
EOF
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --prefix) PREFIX="$2"; shift 2 ;;
    --purge-projects) PURGE_PROJECTS=1; shift ;;
    -h|--help) usage; exit 0 ;;
    *) echo "Unknown option: $1" >&2; usage >&2; exit 2 ;;
  esac
done

if [[ -z "${PREFIX}" ]]; then
  if [[ -f "${SCRIPT_DIR}/install-meta.env" ]]; then
    PREFIX="${SCRIPT_DIR}"
  else
    PREFIX="${DEFAULT_PREFIX}"
  fi
fi

INSTALL_DIR="${PREFIX}"
BIN_LINK="$HOME/.local/bin/latexeditor"
DESKTOP_FILE=""
PROJECTS_DIR=""

if [[ -f "${PREFIX}/install-meta.env" ]]; then
  # shellcheck disable=SC1090
  source "${PREFIX}/install-meta.env"
fi

echo "==> Uninstalling LatexEditor from: ${INSTALL_DIR}"

if [[ -n "${BIN_LINK}" && ( -L "${BIN_LINK}" || -f "${BIN_LINK}" ) ]]; then
  rm -f "${BIN_LINK}"
  echo "    Removed launcher: ${BIN_LINK}"
fi

if [[ -n "${DESKTOP_FILE}" && -f "${DESKTOP_FILE}" ]]; then
  rm -f "${DESKTOP_FILE}"
  echo "    Removed desktop entry: ${DESKTOP_FILE}"
elif [[ "${DESKTOP_FILE}" == */LatexEditor.app && -d "${DESKTOP_FILE}" ]]; then
  rm -rf "${DESKTOP_FILE}"
  echo "    Removed app: ${DESKTOP_FILE}"
fi

if [[ -d "${INSTALL_DIR}" ]]; then
  rm -rf "${INSTALL_DIR}"
  echo "    Removed install dir: ${INSTALL_DIR}"
else
  echo "    Install dir not found (already removed): ${INSTALL_DIR}"
fi

if [[ "${PURGE_PROJECTS}" -eq 1 && -n "${PROJECTS_DIR}" && -d "${PROJECTS_DIR}" ]]; then
  rm -rf "${PROJECTS_DIR}"
  echo "    Deleted projects dir: ${PROJECTS_DIR}"
elif [[ -n "${PROJECTS_DIR}" ]]; then
  echo "    Preserved projects dir: ${PROJECTS_DIR}"
fi

echo "==> Uninstall complete."
