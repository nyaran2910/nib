#!/usr/bin/env bash
# Install the latest CI-built Nib (macOS arm64) from GitHub Releases.
# The nib repo is public, so no auth is needed: plain HTTPS download.
# curl does not set com.apple.quarantine, and we strip it anyway, so the
# ad-hoc signed app launches normally without a Gatekeeper prompt.
set -euo pipefail

REPO="nyaran2910/nib"
API="https://api.github.com/repos/${REPO}/releases/latest"

echo "Fetching latest release of ${REPO}..."
DMG_URL="$(curl -fsSL "${API}" | grep -o '"browser_download_url": *"[^"]*\.dmg"' | head -1 | cut -d'"' -f4)"
if [ -z "${DMG_URL}" ]; then
  echo "No .dmg asset found in the latest release." >&2
  exit 1
fi
echo "Downloading ${DMG_URL} ..."
TMP="$(mktemp -d)"
trap 'rm -rf "${TMP}"' EXIT
curl -fL -o "${TMP}/Nib.dmg" "${DMG_URL}"

MOUNT="$(hdiutil attach -nobrowse -readonly -mountpoint "${TMP}/mnt" "${TMP}/Nib.dmg" >/dev/null && echo "${TMP}/mnt")"
APP_SRC="$(/usr/bin/find "${MOUNT}" -maxdepth 2 -name '*.app' | head -1)"
if [ -z "${APP_SRC}" ]; then
  echo "No .app found inside the dmg." >&2
  hdiutil detach "${MOUNT}" >/dev/null || true
  exit 1
fi

echo "Installing $(basename "${APP_SRC}") to /Applications ..."
rm -rf "/Applications/$(basename "${APP_SRC}")"
ditto "${APP_SRC}" "/Applications/$(basename "${APP_SRC}")"
hdiutil detach "${MOUNT}" >/dev/null || true

# Belt and braces: remove any quarantine flag so first launch is silent.
xattr -dr com.apple.quarantine "/Applications/$(basename "${APP_SRC}")" 2>/dev/null || true

echo "Installed: /Applications/$(basename "${APP_SRC}")"
