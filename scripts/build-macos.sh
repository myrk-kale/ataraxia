#!/usr/bin/env bash
# Builds Ataraxia for macOS on a Linux machine, with no Mac involved: the universal binary (Apple
# silicon and Intel) and the app around it, signed ad hoc. The files end up where
# `tauri build --target universal-apple-darwin` leaves them, so scripts/collect-release-files.sh
# reads them the same way:
#
#   src-tauri/target/universal-apple-darwin/release/ataraxia
#   src-tauri/target/universal-apple-darwin/release/bundle/macos/Ataraxia.app
#
# Tauri's bundler makes a macOS app only on macOS, so the app is put together here: the binary, the
# icon and an Info.plist made from tauri.conf.json and src-tauri/Info.plist, as it was done on a Mac.
#
# Needs the macos-cross action (Zig, cargo-zigbuild, SDKROOT), rcodesign, jq, python3 and pnpm with
# the JS workspace installed.
set -euo pipefail

cd "$(dirname "$0")/.."

conf=src-tauri/tauri.conf.json
product="$(jq -r .productName "$conf")"
binary="$(jq -r .mainBinaryName "$conf")"

# What `build.beforeBuildCommand` of tauri.conf.json runs: the interface the binary serves.
pnpm --filter @ataraxia/desktop build

# custom-protocol is what `tauri build` turns on, so the binary serves that interface from itself
# and not from a dev server. universal2 builds both architectures and joins them.
(cd src-tauri && cargo zigbuild --release --locked --features custom-protocol \
  --target universal2-apple-darwin)

out="src-tauri/target/universal-apple-darwin/release"
mkdir -p "$out"
cp "src-tauri/target/universal2-apple-darwin/release/${binary}" "${out}/${binary}"
# Apple silicon refuses a binary that has no signature at all, so it is signed ad hoc, which is
# all the app has ever had: the app built on a Mac carried this signature and no seal on the bundle.
# The bare binary is what the Homebrew formula installs, and the app holds a copy of it.
rcodesign sign "${out}/${binary}"

app="${out}/bundle/macos/${product}.app"
rm -rf "$app"
mkdir -p "${app}/Contents/MacOS" "${app}/Contents/Resources"
cp "${out}/${binary}" "${app}/Contents/MacOS/${binary}"
cp src-tauri/icons/icon.icns "${app}/Contents/Resources/icon.icns"

python3 -I - "$conf" src-tauri/Info.plist "${app}/Contents/Info.plist" <<'PY'
import json
import plistlib
import sys

conf_path, extra_path, out_path = sys.argv[1:4]
conf = json.load(open(conf_path))
bundle = conf["bundle"]

categories = {"DeveloperTool": "public.app-category.developer-tools"}

info = {
    "CFBundleDevelopmentRegion": "en",
    "CFBundleDisplayName": conf["productName"],
    "CFBundleExecutable": conf["mainBinaryName"],
    "CFBundleIconFile": "icon.icns",
    "CFBundleIdentifier": conf["identifier"],
    "CFBundleInfoDictionaryVersion": "6.0",
    "CFBundleName": conf["productName"],
    "CFBundlePackageType": "APPL",
    "CFBundleShortVersionString": conf["version"],
    "CFBundleVersion": conf["version"],
    "CSResourcesFileMapped": True,
    "LSApplicationCategoryType": categories[bundle["category"]],
    "LSMinimumSystemVersion": bundle["macOS"]["minimumSystemVersion"],
    "NSHighResolutionCapable": True,
    "NSHumanReadableCopyright": bundle["copyright"],
}
info.update(plistlib.load(open(extra_path, "rb")))
with open(out_path, "wb") as out:
    plistlib.dump(info, out)
PY

echo "built ${app}"
