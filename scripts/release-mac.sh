#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT_DIR"

REMOTE_HOST="${OLIN_RELEASE_HOST:-root@43.157.235.166}"
LIVE_VERSION="$(curl -fsSL https://olin-ai.asisten.umang.my.id/version.json 2>/dev/null | node -e "const d=JSON.parse(require('fs').readFileSync(0,'utf8')); console.log(d.version || '')" || true)"
TARGET_VERSION="${1:-${LIVE_VERSION:-0.1.35}}"

echo "=== Building OLINe Assistant macOS v${TARGET_VERSION} locally ==="
ORIG_PKG="$(cat apps/desktop-companion/package.json)"
cleanup() {
  printf '%s' "$ORIG_PKG" > apps/desktop-companion/package.json
  rm -rf apps/desktop-companion/release
}
trap cleanup EXIT

npm version "$TARGET_VERSION" --no-git-tag-version --workspace=@oline/desktop-companion >/dev/null
npm run build:core
CSC_IDENTITY_AUTO_DISCOVERY=false npm --prefix apps/desktop-companion run dist:mac

DMG_FILE="$(ls -1 apps/desktop-companion/release/*.dmg | head -n 1)"
ZIP_FILE="$(ls -1 apps/desktop-companion/release/*.zip | head -n 1)"

echo "=== Uploading macOS binaries to ${REMOTE_HOST} ==="
ssh -o ConnectTimeout=10 "$REMOTE_HOST" "mkdir -p /opt/oline-releases/downloads && rm -f /opt/oline-releases/downloads/*.dmg /opt/oline-releases/downloads/*.zip"
scp -o ConnectTimeout=10 "$DMG_FILE" "$ZIP_FILE" "${REMOTE_HOST}:/opt/oline-releases/downloads/"
scp -o ConnectTimeout=10 scripts/generate-downloads-page.mjs "${REMOTE_HOST}:/tmp/generate-downloads-page.mjs"
ssh -o ConnectTimeout=10 "$REMOTE_HOST" "VERSION='${TARGET_VERSION}' NOTES='Local macOS build + CI release (v${TARGET_VERSION})' node /tmp/generate-downloads-page.mjs /opt/oline-releases/downloads --manifest /opt/oline-releases/version.json && rm -f /tmp/generate-downloads-page.mjs"

echo "=== Done! Live at https://olin-ai.asisten.umang.my.id/downloads/ ==="
