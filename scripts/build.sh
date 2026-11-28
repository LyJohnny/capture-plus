#!/usr/bin/env bash
#
# Build Capture + (Release, signed with the local self-signed cert) and install it
# to /Applications. This is the normal way to (re)build the app.
#
# First time on a new Mac: run `scripts/setup-signing.sh` once, then this.
set -euo pipefail
cd "$(dirname "$0")/.."

# Signing cert is still named "Capture Plus Self-Signed" (renaming it would reset the granted
# Screen Recording / Mic permissions, which are keyed to it + the bundle id).
CN="Capture Plus Self-Signed"
KC="$HOME/Library/Keychains/capture-plus-signing.keychain-db"
KCPASS="capture-plus-local"
APP_NAME="Capture +"

command -v xcodegen >/dev/null || { echo "✗ xcodegen not found — run: brew install xcodegen"; exit 1; }
security find-identity -p codesigning "$KC" 2>/dev/null | grep -q "$CN" \
  || { echo "✗ No signing identity — run scripts/setup-signing.sh first"; exit 1; }

security unlock-keychain -p "$KCPASS" "$KC"
xcodegen generate

echo "▶ Building (Release, signed)…"
xcodebuild -project CapturePlus.xcodeproj -scheme CapturePlus -configuration Release \
  -destination 'platform=macOS' build | tail -3

APP=$(find "$HOME/Library/Developer/Xcode/DerivedData/CapturePlus-"*/Build/Products/Release \
  -maxdepth 1 -name "$APP_NAME.app" 2>/dev/null | head -1)
[ -n "${APP:-}" ] || { echo "✗ Build product not found"; exit 1; }

# The Safari extension is re-signed with the Apple Development identity so Safari loads it
# without "Allow unsigned extensions" (Xcode refuses mixed certs at build time, so it's done
# here). The app is then re-sealed with the same self-signed cert, so its permissions stay.
APPEX="$APP/Contents/PlugIns/Capture + Video.appex"
DEV_ID=$(security find-identity -v -p codesigning | grep -v REVOKED | grep -o '"Apple Development: [^"]*"' | head -1 | tr -d '"')
if [ -d "$APPEX" ] && [ -n "$DEV_ID" ]; then
  codesign -f -s "$DEV_ID" --preserve-metadata=identifier,entitlements,flags --timestamp=none "$APPEX"
  codesign -f -s "$CN" --keychain "$KC" --preserve-metadata=identifier,entitlements,requirements,flags \
    --timestamp=none "$APP"
  echo "✓ Safari extension signed with $DEV_ID"
elif [ -d "$APPEX" ]; then
  echo "⚠ No Apple Development identity: Safari will need Develop > Allow Unsigned Extensions"
fi

codesign --verify --deep "$APP" && echo "✓ signature valid"

# The build product in DerivedData also contains the extension; unregister it so Safari
# doesn't list "Capture + Video" twice.
/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister \
  -u "$APP" 2>/dev/null || true

DEST="/Applications/$APP_NAME.app"
[ -w /Applications ] || { mkdir -p "$HOME/Applications"; DEST="$HOME/Applications/$APP_NAME.app"; }

osascript -e "tell application \"$APP_NAME\" to quit" 2>/dev/null || true
# pkill -x never matches (space in the name); kill by path and wait until it's gone.
for p in $(pgrep -f "MacOS/$APP_NAME"); do kill "$p" 2>/dev/null || true; done
while pgrep -f "MacOS/$APP_NAME" >/dev/null; do sleep 0.3; done
rm -rf "$DEST"
cp -R "$APP" "$DEST"
echo "✓ Installed: $DEST"

open "$DEST" && echo "✓ Launched"
