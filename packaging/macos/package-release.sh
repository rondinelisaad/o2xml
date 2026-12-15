#!/usr/bin/env bash
set -euo pipefail

if [ "$#" -ne 2 ]; then
  echo "Usage: bash packaging/macos/package-release.sh <rust-target> <output-directory>" >&2
  exit 2
fi

case "$1" in
  aarch64-apple-darwin) binary_arch=arm64; asset_arch=aarch64 ;;
  x86_64-apple-darwin) binary_arch=x86_64; asset_arch=x64 ;;
  *) echo "Unsupported macOS target: $1" >&2; exit 2 ;;
esac

repo=$(cd "$(dirname "$0")/../.." && pwd)
app="$repo/target/$1/release/bundle/macos/SciXML.app"
mkdir -p "$2"
output=$(cd "$2" && pwd)
work=$(mktemp -d "${TMPDIR:-/tmp}/scixml-macos.XXXXXX")
mount="$work/mount"
mounted=false
cleanup() {
  if [ "$mounted" = true ]; then hdiutil detach "$mount" >/dev/null || return; fi
  rm -rf "$work"
}
trap cleanup EXIT
mkdir "$mount"

app_version=$(plutil -extract CFBundleShortVersionString raw -o - "$app/Contents/Info.plist")
expected_version=$(python3 -c 'import json, sys; print(json.load(open(sys.argv[1]))["version"])' "$repo/app/src-tauri/tauri.conf.json")
test "$app_version" = "$expected_version"
name="SciXML_${app_version}_${asset_arch}"
ditto "$app" "$work/SciXML.app"
bundle="$work/SciXML.app"
executables="$bundle/Contents/MacOS"

for executable in scixml-desktop xml-libxml2-helper scixml-packtools-validator; do
  test "$(lipo -archs "$executables/$executable")" = "$binary_arch"
done
codesign --force --sign - --options runtime "$executables/xml-libxml2-helper"
# PyInstaller extracts Python libraries with no signing Team ID. Scope the
# library-validation exception to the separate Packtools executable.
codesign --force --sign - --options runtime \
  --entitlements "$repo/packaging/macos/packtools-entitlements.plist" \
  "$executables/scixml-packtools-validator"
codesign --force --sign - --options runtime "$bundle"
codesign --verify --deep --strict "$bundle"
python3 "$repo/tools/packtools-validator/smoke_test.py" "$executables/scixml-packtools-validator"

size_kib=$(du -sk "$bundle" | awk '{ print $1 + 32768 }')
hdiutil create -quiet -size "${size_kib}k" -volname SciXML -fs HFS+ -format UDRW "$work/staging.dmg"
hdiutil attach "$work/staging.dmg" -nobrowse -owners off -mountpoint "$mount" >/dev/null
mounted=true
ditto "$bundle" "$mount/SciXML.app"
ln -s /Applications "$mount/Applications"
codesign --verify --deep --strict "$mount/SciXML.app"
hdiutil detach "$mount" >/dev/null
mounted=false

hdiutil convert "$work/staging.dmg" -quiet -format UDZO -o "$work/$name.dmg"
hdiutil verify "$work/$name.dmg"
COPYFILE_DISABLE=1 tar -czf "$work/$name.app.tar.gz" -C "$work" SciXML.app
mv "$work/$name.dmg" "$work/$name.app.tar.gz" "$output/"
