#!/usr/bin/env bash
#
# Build Capture + (Release, signed with the Developer ID certificate, hardened
# runtime on) and install it to /Applications. This is the normal way to
# (re)build the app.
#
# First time on a new Mac: Xcode → Settings → Accounts → Manage Certificates
# must show "Developer ID Application" (import it from the Mac that created it),
# then run this.
set -euo pipefail
cd "$(dirname "$0")/.."

CN="Developer ID Application"
APP_NAME="Capture +"

command -v xcodegen >/dev/null || { echo "✗ xcodegen not found — run: brew install xcodegen"; exit 1; }
security find-identity -v -p codesigning 2>/dev/null | grep -q "$CN" \
  || { echo "✗ No '$CN' certificate in the keychain — add it in Xcode → Settings → Accounts → Manage Certificates"; exit 1; }

xcodegen generate

echo "▶ Building (Release, signed)…"
xcodebuild -project CapturePlus.xcodeproj -scheme CapturePlus -configuration Release \
  -destination 'platform=macOS' build | tail -3

APP=$(find "$HOME/Library/Developer/Xcode/DerivedData/CapturePlus-"*/Build/Products/Release \
  -maxdepth 1 -name "$APP_NAME.app" 2>/dev/null | head -1)
[ -n "${APP:-}" ] || { echo "✗ Build product not found"; exit 1; }

# Xcode re-signs Sparkle.framework itself but not the helpers nested inside it
# (Updater.app, Autoupdate, the XPC services), which keep Sparkle's own
# signature — Apple's notary service rejects those. Re-sign inside-out with our
# Developer ID, then the app so its seal covers the new signatures.
SPARKLE="$APP/Contents/Frameworks/Sparkle.framework/Versions/B"
if [ -d "$SPARKLE" ]; then
  for nested in "$SPARKLE"/XPCServices/*.xpc "$SPARKLE/Autoupdate" "$SPARKLE/Updater.app" "$APP/Contents/Frameworks/Sparkle.framework"; do
    codesign -f -s "$CN" -o runtime --timestamp --preserve-metadata=entitlements "$nested" 2>/dev/null
  done
  codesign -f -s "$CN" -o runtime --timestamp --entitlements Resources/CapturePlus.entitlements "$APP" 2>/dev/null
fi

codesign --verify --deep --strict "$APP" && echo "✓ signature valid"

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
