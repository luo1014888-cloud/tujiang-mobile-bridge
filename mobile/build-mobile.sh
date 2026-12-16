#!/bin/bash
set -euo pipefail
ROOT="$(cd "$(dirname "$0")" && pwd)"
if [[ -z "${THEOS:-}" || ! -d "$THEOS" ]]; then
  echo "ERROR: THEOS is not set. Build this package on macOS with Theos installed." >&2
  exit 2
fi
FRAMEWORK="$ROOT/TJRealtimeBridge/vendor/WebRTC.framework"
if [[ ! -d "$FRAMEWORK" || ! -f "$FRAMEWORK/WebRTC" ]]; then
  echo "ERROR: missing device WebRTC.framework at $FRAMEWORK" >&2
  exit 3
fi
if ! command -v lipo >/dev/null 2>&1; then
  echo "ERROR: lipo is required to verify the device framework architecture." >&2
  exit 4
fi
ARCHS="$(lipo -archs "$FRAMEWORK/WebRTC")"
if [[ "$ARCHS" != *arm64* ]]; then
  echo "ERROR: WebRTC.framework must contain arm64 device code; found: $ARCHS" >&2
  exit 5
fi
# Bundle the user-supplied framework in the tweak package. The tweak carries
# an @loader_path-relative rpath for rootful and rootless layouts.
mkdir -p "$ROOT/TJRealtimeBridge/layout/Library/Frameworks"
rm -rf "$ROOT/TJRealtimeBridge/layout/Library/Frameworks/WebRTC.framework"
cp -R "$FRAMEWORK" "$ROOT/TJRealtimeBridge/layout/Library/Frameworks/WebRTC.framework"
(
  cd "$ROOT/TJRealtimeBridge"
  make clean package
)
(
  cd "$ROOT/TJRealtimeBridgePrefs"
  make clean package
)
echo "Mobile source packages built. Inspect each packages/ directory and install on a test device first."
