#!/usr/bin/env bash
# Build a self-contained, zero-download offline LatexEditor bundle for
# Linux (x86_64/aarch64), macOS (arm64/x86_64), and Windows (x86_64).
#
# Run this script ONCE on a build machine with internet access. The resulting
# folder/archive can then be transferred (USB, LAN, release asset) to any target
# machine and installed completely offline via install.sh or install.ps1.
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "${SCRIPT_DIR}/.." && pwd)"

ALL_TARGETS="linux-x86_64,linux-aarch64,macos-arm64,macos-x86_64,windows-x86_64"
TARGETS="${ALL_TARGETS}"
TEX_SCHEME="medium"
OUTPUT_DIR="${REPO_ROOT}/dist-offline/latexeditor-offline"
ARCHIVE_MODE="none"
PYTHON_MINOR="3.12"
PYTHON_TAG="latest"
SKIP_FRONTEND=0
SKIP_PYTHON=0
SKIP_WHEELS=0
SKIP_TEX=0

usage() {
  cat <<EOF
Usage: $(basename "$0") [options]

Options:
  --targets LIST         Comma-separated targets or 'current'
                         (default: ${ALL_TARGETS})
  --tex-scheme SCHEME    TeX Live scheme: basic | medium | full (default: medium)
  --output DIR           Output bundle directory (default: ${OUTPUT_DIR})
  --archive MODE         Package bundle: none | tar.gz | zip | both (default: none)
  --python-version VER   Python major.minor to bundle (default: 3.12)
  --python-tag TAG       python-build-standalone release tag or 'latest' (default: latest)
  --skip-frontend        Reuse existing frontend/dist without running npm build
  --skip-python          Skip downloading standalone Python runtimes
  --skip-wheels          Skip downloading offline Python wheels
  --skip-tex             Skip downloading/installing Portable TeX Live
  -h, --help             Show this help message
EOF
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --targets) TARGETS="$2"; shift 2 ;;
    --tex-scheme) TEX_SCHEME="$2"; shift 2 ;;
    --output) OUTPUT_DIR="$2"; shift 2 ;;
    --archive) ARCHIVE_MODE="$2"; shift 2 ;;
    --python-version) PYTHON_MINOR="$2"; shift 2 ;;
    --python-tag) PYTHON_TAG="$2"; shift 2 ;;
    --skip-frontend) SKIP_FRONTEND=1; shift ;;
    --skip-python) SKIP_PYTHON=1; shift ;;
    --skip-wheels) SKIP_WHEELS=1; shift ;;
    --skip-tex) SKIP_TEX=1; shift ;;
    -h|--help) usage; exit 0 ;;
    *) echo "Unknown option: $1" >&2; usage >&2; exit 2 ;;
  esac
done

detect_current_target() {
  local os arch
  os="$(uname -s)"
  arch="$(uname -m)"
  case "${os}:${arch}" in
    Linux:x86_64|Linux:amd64) echo "linux-x86_64" ;;
    Linux:aarch64|Linux:arm64) echo "linux-aarch64" ;;
    Darwin:arm64|Darwin:aarch64) echo "macos-arm64" ;;
    Darwin:x86_64) echo "macos-x86_64" ;;
    *) echo "Unsupported build host for --targets current: ${os}/${arch}" >&2; exit 1 ;;
  esac
}

if [[ "${TARGETS}" == "current" ]]; then
  TARGETS="$(detect_current_target)"
fi

IFS=',' read -r -a TARGET_LIST <<< "${TARGETS}"
for t in "${TARGET_LIST[@]}"; do
  case "$t" in
    linux-x86_64|linux-aarch64|macos-arm64|macos-x86_64|windows-x86_64) ;;
    *) echo "Unsupported target: $t" >&2; exit 2 ;;
  esac
done

case "${TEX_SCHEME}" in
  basic|medium|full) ;;
  *) echo "Unsupported --tex-scheme: ${TEX_SCHEME} (use basic, medium, or full)" >&2; exit 2 ;;
esac

# Choose a host Python to run helper steps (pip download, GitHub API query, manifest).
HOST_PYTHON=""
if [[ -x "${REPO_ROOT}/backend/.venv/bin/python" ]]; then
  HOST_PYTHON="${REPO_ROOT}/backend/.venv/bin/python"
elif command -v python3 >/dev/null 2>&1; then
  HOST_PYTHON="$(command -v python3)"
else
  echo "Error: python3 is required on the build machine." >&2
  exit 1
fi

echo "==> Building offline LatexEditor bundle"
echo "    Output     : ${OUTPUT_DIR}"
echo "    Targets    : ${TARGETS}"
echo "    TeX scheme : ${TEX_SCHEME}"
echo "    Python     : ${PYTHON_MINOR} (tag: ${PYTHON_TAG})"

mkdir -p "${OUTPUT_DIR}/app" "${OUTPUT_DIR}/runtime"

# 1. Build frontend (with locally bundled Monaco + EN/FR spellcheck dicts)
if [[ "${SKIP_FRONTEND}" -eq 0 ]]; then
  echo "==> [1/6] Building offline frontend..."
  (
    cd "${REPO_ROOT}/frontend"
    if [[ ! -d node_modules ]]; then
      npm ci
    fi
    npm run build
  )
else
  echo "==> [1/6] Skipping frontend build (--skip-frontend)."
fi

if [[ ! -f "${REPO_ROOT}/frontend/dist/index.html" ]]; then
  echo "Error: frontend/dist/index.html not found. Run without --skip-frontend." >&2
  exit 1
fi

# 2. Copy application files (backend, frontend/dist, prompts, starter project)
echo "==> [2/6] Copying application sources and static UI..."
rm -rf "${OUTPUT_DIR}/app/backend" "${OUTPUT_DIR}/app/frontend" \
       "${OUTPUT_DIR}/app/prompts" "${OUTPUT_DIR}/app/projects-template"
mkdir -p "${OUTPUT_DIR}/app/backend" "${OUTPUT_DIR}/app/frontend/dist" \
         "${OUTPUT_DIR}/app/prompts" "${OUTPUT_DIR}/app/projects-template"

cp -a "${REPO_ROOT}/backend/app" "${OUTPUT_DIR}/app/backend/"
cp -a "${REPO_ROOT}/backend/requirements.txt" "${REPO_ROOT}/backend/requirements-desktop.txt" "${OUTPUT_DIR}/app/backend/"
find "${OUTPUT_DIR}/app/backend" -type d -name "__pycache__" -exec rm -rf {} +
find "${OUTPUT_DIR}/app/backend" -type f -name "*.py[co]" -delete

cp -a "${REPO_ROOT}/frontend/dist/." "${OUTPUT_DIR}/app/frontend/dist/"
cp -a "${REPO_ROOT}/prompts/." "${OUTPUT_DIR}/app/prompts/"
cp -a "${REPO_ROOT}/.env.example" "${OUTPUT_DIR}/.env.example"

# Copy sample projects without compiled/root-owned LaTeX artifacts.
if [[ -d "${REPO_ROOT}/projects/hello-world" ]]; then
  mkdir -p "${OUTPUT_DIR}/app/projects-template/hello-world"
  for f in "${REPO_ROOT}/projects/hello-world/"* "${REPO_ROOT}/projects/hello-world/.latexeditor.json"; do
    [[ -e "$f" ]] || continue
    base="$(basename "$f")"
    case "$base" in
      *.aux|*.log|*.out|*.toc|*.fls|*.fdb_latexmk|*.synctex.gz|*.pdf) continue ;;
    esac
    cp -a "$f" "${OUTPUT_DIR}/app/projects-template/hello-world/"
  done
fi

# 3. Copy offline installers & uninstallers into bundle root
echo "==> [3/6] Installing cross-OS install/uninstall scripts into bundle..."
for f in install.sh uninstall.sh install.ps1 uninstall.ps1; do
  if [[ -f "${SCRIPT_DIR}/${f}" ]]; then
    cp -a "${SCRIPT_DIR}/${f}" "${OUTPUT_DIR}/${f}"
  fi
done
chmod +x "${OUTPUT_DIR}/install.sh" "${OUTPUT_DIR}/uninstall.sh" 2>/dev/null || true

# 4. Download standalone relocatable Python runtimes (python-build-standalone)
PYTHON_RESOLVED_TAG="skipped"
if [[ "${SKIP_PYTHON}" -eq 0 ]]; then
  echo "==> [4/6] Downloading standalone Python ${PYTHON_MINOR} runtimes..."
  mkdir -p "${OUTPUT_DIR}/runtime/python"
  PYTHON_RESOLVED_TAG="$("${HOST_PYTHON}" - "${PYTHON_MINOR}" "${PYTHON_TAG}" "${OUTPUT_DIR}/runtime/python" "${TARGET_LIST[@]}" <<'PY'
import hashlib
import re
import subprocess
import sys
from pathlib import Path

py_minor = sys.argv[1]
tag = sys.argv[2]
dest_dir = Path(sys.argv[3])
targets = sys.argv[4:]

TRIPLES = {
    "linux-x86_64": "x86_64-unknown-linux-gnu",
    "linux-aarch64": "aarch64-unknown-linux-gnu",
    "macos-arm64": "aarch64-apple-darwin",
    "macos-x86_64": "x86_64-apple-darwin",
    "windows-x86_64": "x86_64-pc-windows-msvc",
}

if tag == "latest":
    effective = subprocess.check_output(
        [
            "curl", "-fsSLI", "--retry", "3", "--retry-delay", "2",
            "-o", "/dev/null", "-w", "%{url_effective}",
            "https://github.com/astral-sh/python-build-standalone/releases/latest",
        ],
        text=True,
    ).strip()
    if "/tag/" not in effective:
        raise SystemExit(f"Could not resolve latest python-build-standalone tag from: {effective}")
    resolved_tag = effective.rsplit("/tag/", 1)[1]
else:
    resolved_tag = tag

base_url = f"https://github.com/astral-sh/python-build-standalone/releases/download/{resolved_tag}"
sums_text = subprocess.check_output(
    ["curl", "-fsSL", "--retry", "3", "--retry-delay", "2", f"{base_url}/SHA256SUMS"],
    text=True,
)

checksums: dict[str, str] = {}
for line in sums_text.splitlines():
    parts = line.strip().split()
    if len(parts) == 2:
        checksums[parts[1]] = parts[0]

def sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as f:
        while chunk := f.read(1024 * 256):
            h.update(chunk)
    return h.hexdigest()

for target in targets:
    triple = TRIPLES[target]
    pattern = re.compile(
        rf"^cpython-{re.escape(py_minor)}\.\d+\+{re.escape(resolved_tag)}-{re.escape(triple)}-install_only_stripped\.tar\.gz$"
    )
    filename = next((name for name in sorted(checksums) if pattern.match(name)), None)
    if not filename:
        fallback = re.compile(
            rf"^cpython-{re.escape(py_minor)}\.\d+\+{re.escape(resolved_tag)}-{re.escape(triple)}-install_only\.tar\.gz$"
        )
        filename = next((name for name in sorted(checksums) if fallback.match(name)), None)
    if not filename:
        raise SystemExit(f"Could not find python-build-standalone asset for {target} ({triple}) in tag {resolved_tag}")

    expected_sha = checksums[filename]
    out_path = dest_dir / f"{target}.tar.gz"
    if out_path.is_file() and sha256_file(out_path) == expected_sha:
        print(f"    [cached] {target}: {filename}", file=sys.stderr)
        continue

    print(f"    [fetch]  {target}: {filename}", file=sys.stderr)
    part_path = dest_dir / f"{target}.tar.gz.part"
    subprocess.run(
        [
            "curl", "-fsSL", "--retry", "3", "--retry-delay", "2",
            "-o", str(part_path),
            f"{base_url}/{filename}",
        ],
        check=True,
    )
    actual_sha = sha256_file(part_path)
    if actual_sha != expected_sha:
        part_path.unlink(missing_ok=True)
        raise SystemExit(f"SHA-256 mismatch for {filename}: expected {expected_sha}, got {actual_sha}")
    part_path.replace(out_path)

print(resolved_tag)
PY
)"
else
  echo "==> [4/6] Skipping standalone Python download (--skip-python)."
fi

# 5. Download platform-specific offline Python wheels
if [[ "${SKIP_WHEELS}" -eq 0 ]]; then
  echo "==> [5/6] Downloading offline Python wheels for targets..."
  mkdir -p "${OUTPUT_DIR}/runtime/wheels"
  "${HOST_PYTHON}" - "${REPO_ROOT}/backend" "${PYTHON_MINOR}" "${OUTPUT_DIR}/runtime/wheels" "${TARGET_LIST[@]}" <<'PY'
import subprocess
import sys
from pathlib import Path

backend_dir = Path(sys.argv[1])
py_minor = sys.argv[2]
py_nodot = py_minor.replace(".", "")
wheels_root = Path(sys.argv[3])
targets = sys.argv[4:]

PLATFORMS = {
    "linux-x86_64": ["manylinux2014_x86_64", "manylinux_2_17_x86_64", "manylinux_2_28_x86_64", "linux_x86_64"],
    "linux-aarch64": ["manylinux2014_aarch64", "manylinux_2_17_aarch64", "manylinux_2_28_aarch64", "manylinux_2_39_aarch64", "linux_aarch64"],
    "macos-arm64": ["macosx_11_0_arm64", "macosx_12_0_arm64", "macosx_13_0_arm64", "macosx_14_0_arm64", "macosx_12_0_universal2"],
    "macos-x86_64": ["macosx_10_15_x86_64", "macosx_11_0_x86_64", "macosx_12_0_x86_64", "macosx_12_0_universal2"],
    "windows-x86_64": ["win_amd64"],
}

raw_reqs = [
    line.strip()
    for name in ("requirements.txt", "requirements-desktop.txt")
    for line in (backend_dir / name).read_text(encoding="utf-8").splitlines()
    if line.strip() and not line.strip().startswith(("#", "-r"))
]

# Expand uvicorn[standard] per target OS so cross-platform `pip download`
# never fails on Linux trying to fetch uvloop for Windows (or misses colorama).
def expand_reqs(target: str) -> list[str]:
    expanded: list[str] = []
    for req in raw_reqs:
        if req.startswith("uvicorn[standard]"):
            ver = req.removeprefix("uvicorn[standard]")
            expanded.append(f"uvicorn{ver}")
            expanded.extend(["httptools>=0.6.3", "python-dotenv>=0.13", "pyyaml>=5.1", "watchfiles>=0.13"])
            if target.startswith("windows-"):
                expanded.append("colorama>=0.4")
            else:
                expanded.append("uvloop>=0.14.0")
        else:
            expanded.append(req)
    return expanded

for target in targets:
    dest = wheels_root / target
    dest.mkdir(parents=True, exist_ok=True)
    cmd = [
        sys.executable, "-m", "pip", "download",
        "--dest", str(dest),
        "--python-version", py_minor,
        "--implementation", "cp",
        "--abi", f"cp{py_nodot}",
        "--abi", "abi3",
        "--abi", "none",
        "--only-binary=:all:",
    ]
    for plat in PLATFORMS[target]:
        cmd.extend(["--platform", plat])
    cmd.extend(expand_reqs(target))
    print(f"    [wheels] {target} -> {dest}")
    subprocess.run(cmd, check=True)
PY
else
  echo "==> [5/6] Skipping offline Python wheel download (--skip-wheels)."
fi

# 6. Build Portable multi-platform TeX Live tree (shared texmf-dist + per-OS bin/)
if [[ "${SKIP_TEX}" -eq 0 ]]; then
  echo "==> [6/6] Building Portable TeX Live (scheme-${TEX_SCHEME})..."
  if ! command -v perl >/dev/null 2>&1; then
    echo "Error: perl is required on the build machine to run TeX Live install-tl." >&2
    exit 1
  fi
  if ! command -v curl >/dev/null 2>&1; then
    echo "Error: curl is required on the build machine to fetch install-tl." >&2
    exit 1
  fi

  TEX_DIR="${OUTPUT_DIR}/runtime/tex"
  WORK_TL="$(mktemp -d)"
  trap 'rm -rf "${WORK_TL}"' EXIT

  echo "    Fetching TeX Live net installer (install-tl-unx.tar.gz)..."
  curl -fsSL "https://mirror.ctan.org/systems/texlive/tlnet/install-tl-unx.tar.gz" -o "${WORK_TL}/install-tl-unx.tar.gz"
  tar -xzf "${WORK_TL}/install-tl-unx.tar.gz" -C "${WORK_TL}"
  INSTALL_TL_DIR="$(find "${WORK_TL}" -maxdepth 1 -type d -name 'install-tl-*' | head -n 1)"

  # Map bundle targets -> TeX Live binary platforms (deduplicated).
  TL_PLATFORMS=()
  add_tl_plat() {
    local p="$1"
    for existing in "${TL_PLATFORMS[@]:-}"; do
      [[ "${existing}" == "${p}" ]] && return
    done
    TL_PLATFORMS+=("${p}")
  }
  for t in "${TARGET_LIST[@]}"; do
    case "$t" in
      linux-x86_64) add_tl_plat "x86_64-linux" ;;
      linux-aarch64) add_tl_plat "aarch64-linux" ;;
      macos-arm64|macos-x86_64) add_tl_plat "universal-darwin" ;;
      windows-x86_64) add_tl_plat "windows" ;;
    esac
  done

  PROFILE="${WORK_TL}/texlive.profile"
  {
    echo "selected_scheme scheme-${TEX_SCHEME}"
    echo "TEXDIR ${TEX_DIR}"
    # install-tl needs absolute paths here: a literal "$TEXDIR" is not expanded and
    # creates a stray "$TEXDIR/" folder (holding the formats) in the current directory.
    echo "TEXMFCONFIG ${TEX_DIR}/texmf-config"
    echo "TEXMFHOME ${TEX_DIR}/texmf-local"
    echo "TEXMFLOCAL ${TEX_DIR}/texmf-local"
    echo "TEXMFSYSCONFIG ${TEX_DIR}/texmf-config"
    echo "TEXMFSYSVAR ${TEX_DIR}/texmf-var"
    echo "TEXMFVAR ${TEX_DIR}/texmf-var"
    for p in "${TL_PLATFORMS[@]}"; do
      echo "binary_${p} 1"
    done
    echo "instopt_portable 1"
    echo "instopt_adjustpath 0"
    echo "instopt_adjustrepo 1"
    echo "instopt_letter 0"
    echo "tlpdbopt_install_docfiles 0"
    echo "tlpdbopt_install_srcfiles 0"
    echo "tlpdbopt_autobackup 0"
  } > "${PROFILE}"

  rm -rf "${TEX_DIR}"
  echo "    Running install-tl (platforms: ${TL_PLATFORMS[*]})..."
  "${INSTALL_TL_DIR}/install-tl" --profile="${PROFILE}" --no-interaction

  # Ensure latexmk, xelatex, lualatex, and core academic packages are always present.
  # tlmgr/fmtutil must run with the build host's own binaries (not e.g. aarch64 via qemu).
  case "$(uname -s):$(uname -m)" in
    Linux:x86_64|Linux:amd64) HOST_TL_PLAT="x86_64-linux" ;;
    Linux:aarch64|Linux:arm64) HOST_TL_PLAT="aarch64-linux" ;;
    Darwin:*) HOST_TL_PLAT="universal-darwin" ;;
    *) HOST_TL_PLAT="" ;;
  esac
  HOST_TL_BIN="${TEX_DIR}/bin/${HOST_TL_PLAT}"
  if [[ -z "${HOST_TL_PLAT}" || ! -x "${HOST_TL_BIN}/tlmgr" ]]; then
    echo "Error: the build host's TeX Live platform (${HOST_TL_PLAT:-unknown}) must be one of the" >&2
    echo "       bundle targets so tlmgr/fmtutil can run natively. Add the current OS to --targets." >&2
    exit 1
  fi
  echo "    Ensuring latexmk + core packages via tlmgr (${HOST_TL_PLAT})..."
  EXTRA_PKGS=(latexmk xetex luatex amsmath hyperref babel babel-french geometry graphics xcolor)
  if [[ "${TEX_SCHEME}" == "medium" ]]; then
    EXTRA_PKGS+=(collection-latexextra collection-mathscience collection-bibtexextra collection-langfrench collection-fontsrecommended)
  fi
  "${HOST_TL_BIN}/tlmgr" install "${EXTRA_PKGS[@]}"

  # Rebuild all formats natively, then make texmf.cnf relocatable so the tree
  # works from any install path or USB drive on every OS.
  "${HOST_TL_BIN}/fmtutil-sys" --all >/dev/null
  sed -i.bak -e "s#${TEX_DIR}#\$SELFAUTOPARENT#g" -e 's#\$TEXDIR#$SELFAUTOPARENT#g' "${TEX_DIR}/texmf.cnf"
  rm -f "${TEX_DIR}/texmf.cnf.bak"
  if ! find "${TEX_DIR}/texmf-var" -name 'pdflatex.fmt' | grep -q .; then
    echo "Error: pdflatex.fmt was not generated; the TeX Live bundle is incomplete." >&2
    exit 1
  fi
  echo "    TeX formats built and texmf.cnf made relocatable."
else
  echo "==> [6/6] Skipping Portable TeX Live (--skip-tex)."
fi

# Generate bundle-manifest.json
echo "==> Writing bundle-manifest.json..."
"${HOST_PYTHON}" - "${OUTPUT_DIR}" "${PYTHON_MINOR}" "${PYTHON_RESOLVED_TAG}" "${TEX_SCHEME}" "${SKIP_TEX}" "${TARGET_LIST[@]}" <<'PY'
import datetime as dt
import json
import sys
from pathlib import Path

out_dir = Path(sys.argv[1])
py_minor = sys.argv[2]
py_tag = sys.argv[3]
tex_scheme = sys.argv[4]
skip_tex = sys.argv[5] == "1"
targets = sys.argv[6:]

manifest = {
    "name": "LatexEditor",
    "version": "0.1.0",
    "built_at_utc": dt.datetime.now(dt.timezone.utc).isoformat(),
    "targets": targets,
    "python_minor": py_minor,
    "python_standalone_tag": py_tag,
    "tex_included": not skip_tex and (out_dir / "runtime" / "tex" / "bin").is_dir(),
    "tex_scheme": None if skip_tex else tex_scheme,
}
(out_dir / "bundle-manifest.json").write_text(json.dumps(manifest, indent=2) + "\n", encoding="utf-8")
PY

# Optional archive packaging
PARENT_DIR="$(dirname "${OUTPUT_DIR}")"
BASE_NAME="$(basename "${OUTPUT_DIR}")"
if [[ "${ARCHIVE_MODE}" == "tar.gz" || "${ARCHIVE_MODE}" == "both" ]]; then
  echo "==> Packing ${PARENT_DIR}/${BASE_NAME}.tar.gz..."
  tar -C "${PARENT_DIR}" -czf "${PARENT_DIR}/${BASE_NAME}.tar.gz" "${BASE_NAME}"
fi
if [[ "${ARCHIVE_MODE}" == "zip" || "${ARCHIVE_MODE}" == "both" ]]; then
  echo "==> Packing ${PARENT_DIR}/${BASE_NAME}.zip..."
  (cd "${PARENT_DIR}" && zip -qr "${BASE_NAME}.zip" "${BASE_NAME}")
fi

echo "==> Done! Offline bundle ready at: ${OUTPUT_DIR}"
echo "    Transfer that folder (or archive) to any supported machine and run:"
echo "      Linux / macOS : ./install.sh"
echo "      Windows       : powershell -ExecutionPolicy Bypass -File .\\install.ps1"
