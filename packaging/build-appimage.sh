#!/usr/bin/env bash
# Pack a linux-x86_64 app folder from build_payload.py into one AppImage.
#   packaging/build-appimage.sh PAYLOAD OUTPUT.AppImage
# ZSTD_LEVEL=3 packs much faster for a test build.
# Needs docker or podman (for old, widely compatible system libraries) and patchelf.
set -euo pipefail

REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
PAYLOAD="$(realpath "$1")"
OUTPUT="$(realpath -m "$2")"
WORK="$(mktemp -d "$(dirname "${OUTPUT}")/appimage.XXXXXX")"
trap 'rm -rf "${WORK}"' EXIT

fetch() { # url sha256 file
  curl -fsSL --retry 3 -o "$3" "$1"
  echo "$2  $3" | sha256sum --check --quiet
  chmod +x "$3"
}
fetch https://github.com/AppImage/appimagetool/releases/download/1.9.1/appimagetool-x86_64.AppImage \
  ed4ce84f0d9caff66f50bcca6ff6f35aae54ce8135408b3fa33abfc3cb384eb0 "${WORK}/appimagetool"
fetch https://github.com/AppImage/type2-runtime/releases/download/20251108/runtime-x86_64 \
  2fca8b443c92510f1483a883f60061ad09b46b978b2631c807cd873a47ec260d "${WORK}/runtime"

APPDIR="${WORK}/AppDir"
mkdir -p "${APPDIR}/usr/lib"
cp -a "${PAYLOAD}" "${APPDIR}/usr/lib/latexeditor"

# Qt needs these, and not every desktop has them. Debian 11 is old enough to work on
# most systems, and the dated archive gives the same files every time.
echo "==> Adding system libraries"
ENGINE="$(command -v podman || command -v docker)"
LIBS="$(echo "${APPDIR}"/usr/lib/latexeditor/runtime/python/lib/python3.*/site-packages/PySide6/Qt/lib)"
mkdir "${WORK}/libs"
"${ENGINE}" run --rm -i docker.io/library/debian:11-slim bash -s > "${WORK}/libs.tar" <<'SH'
set -euo pipefail
exec 3>&1 1>&2
cd "$(mktemp -d)"
snapshot=http://snapshot.debian.org/archive
cat > /etc/apt/sources.list <<LIST
deb [check-valid-until=no] $snapshot/debian/20260901T000000Z bullseye main
deb [check-valid-until=no] $snapshot/debian-security/20260901T000000Z bullseye-security main
LIST
apt-get -o Acquire::Retries=5 update -qq
apt-get -o Acquire::Retries=5 download -qq libnss3 libnspr4 libxcb-cursor0 libxcb-icccm4 libxcb-image0 libxcb-keysyms1 \
  libxcb-render-util0 libxcb-util1 libxcb-xinerama0 libxcb-xkb1 libxkbcommon0 libxkbcommon-x11-0 \
  libxkbfile1 libxcomposite1 libxdamage1 libxtst6 libxrandr2 \
  libatomic1 libxfixes3 libxcb-render0 libxcb-shape0 libwayland-cursor0 libwayland-egl1
for deb in ./*.deb; do dpkg-deb -x "$deb" root; done
mkdir out
find root -name '*.so*' ! -type l ! -name '*.chk' | while read -r file; do
  soname="$(basename "$file")"
  # Programs look a library up by its short name, e.g. libxcb-cursor.so.0.
  cp "$file" "out/$(echo "$soname" | sed -E 's/(\.so\.[0-9]+)\..*/\1/')"
done
tar -C out -c . >&3
SH
tar -xf "${WORK}/libs.tar" -C "${WORK}/libs"
test -f "${WORK}/libs/libxcb-cursor.so.0" && test -f "${WORK}/libs/libnss3.so" || {
  echo "Could not collect the system libraries." >&2
  exit 1
}
for lib in "${WORK}"/libs/*; do
  chmod u+w "${lib}"
  patchelf --set-rpath '$ORIGIN' "${lib}"
  cp "${lib}" "${LIBS}/"
done

echo "==> Adding the menu entry and icon"
cat > "${APPDIR}/AppRun" <<'SH'
#!/bin/sh
here="$(dirname "$(readlink -f "$0")")"
exec "$here/usr/lib/latexeditor/runtime/python/bin/python3" -I -m app.launcher "$@"
SH
chmod +x "${APPDIR}/AppRun"
cat > "${APPDIR}/latexeditor.desktop" <<'SH'
[Desktop Entry]
Type=Application
Name=LatexEditor
Comment=Write LaTeX and see the PDF as you type
Exec=latexeditor
Icon=latexeditor
Terminal=false
StartupWMClass=latexeditor
Categories=Office;
SH
cp "${REPO}/frontend/public/bird.svg" "${APPDIR}/latexeditor.svg"
cp "${REPO}/packaging/icon.png" "${APPDIR}/.DirIcon"

echo "==> Packing"
rm -f "${OUTPUT}"
ARCH=x86_64 APPIMAGE_EXTRACT_AND_RUN=1 "${WORK}/appimagetool" --no-appstream \
  --runtime-file "${WORK}/runtime" --comp zstd --mksquashfs-opt -Xcompression-level --mksquashfs-opt "${ZSTD_LEVEL:-19}" \
  "${APPDIR}" "${OUTPUT}"
ls -lh "${OUTPUT}"
