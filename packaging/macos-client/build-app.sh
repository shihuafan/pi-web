#!/usr/bin/env bash
# Build "Pi Web.app", the client: a small Swift launcher whose one window is
# a web view with the page of a Pi Web server the user names at the first
# launch (docs/macos-client-app.md). Nothing of pi-web is inside: no Node.js,
# no npm package, so the app is a few megabytes and the server's updates show
# without an app update. Ad-hoc signed, zipped as out/Pi-Web-macos-client-<arch>.zip.
# The zip name carries no version, so releases/latest/download/<name> always
# works, and the app's updater finds its asset by that name (appZipName in
# launcher/main.swift).
#
#   packaging/macos-client/build-app.sh
#
# ARCH            arm64 (default) or x64; either builds on either Mac
# PI_WEB_VERSION  the app's version (default: this checkout's package.json)
# MIN_MACOS       the lowest macOS the app runs on (default: 13.5, that of
#                 the full Pi Web.app, so one requirement covers both)
#
# Needs node on PATH, for the version and the locale check; and Xcode's
# command line tools for swiftc, iconutil and codesign.

set -euo pipefail

here="$(cd "$(dirname "$0")" && pwd)"
repo="$(cd "$here/../.." && pwd)"
arch="${ARCH:-arm64}"
case "$arch" in
  arm64) swift_arch=arm64 ;;
  x64) swift_arch=x86_64 ;;
  *) echo "ARCH must be arm64 or x64" >&2; exit 1 ;;
esac
version="${PI_WEB_VERSION:-$(node -p "require('$repo/package.json').version")}"
min_macos="${MIN_MACOS:-13.5}"

out="$here/out"
work="$out/work-$arch"
app="$out/Pi Web.app"

rm -rf "$work" "$app"
mkdir -p "$work" "$app/Contents/MacOS" "$app/Contents/Resources"

echo "==> Launcher"
# The updater is the server app's (packaging/macos/launcher/updater.swift).
swiftc -O -target "$swift_arch-apple-macos$min_macos" -o "$app/Contents/MacOS/PiWeb" \
  "$here"/launcher/*.swift "$here"/../macos/launcher/updater.swift
echo "    macOS $min_macos or later"

iconset="$work/AppIcon.iconset"
mkdir -p "$iconset"
for size in 16 32 128 256 512; do
  sips -z $size $size "$repo/public/icons/icon-512.png" --out "$iconset/icon_${size}x${size}.png" >/dev/null
  double=$((size * 2))
  sips -z $double $double "$repo/public/icons/icon-512.png" --out "$iconset/icon_${size}x${size}@2x.png" >/dev/null
done
iconutil -c icns "$iconset" -o "$app/Contents/Resources/AppIcon.icns"

# Menu and alert text, shared with the other apps (packaging/locales): each
# table must hold exactly the keys the launchers ask for.
node "$here/../locales/strings.mjs"
cp -R "$here"/../locales/*.lproj "$app/Contents/Resources/"
localizations="$(cd "$here/../locales" && for l in *.lproj; do printf '<string>%s</string>' "${l%.lproj}"; done)"

cat > "$app/Contents/Info.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleName</key><string>Pi Web</string>
  <key>CFBundleDisplayName</key><string>Pi Web</string>
  <key>CFBundleIdentifier</key><string>io.github.agegr.pi-web.client</string>
  <key>CFBundleExecutable</key><string>PiWeb</string>
  <key>CFBundleIconFile</key><string>AppIcon</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleShortVersionString</key><string>$version</string>
  <key>CFBundleVersion</key><string>$version</string>
  <key>LSMinimumSystemVersion</key><string>$min_macos</string>
  <key>LSApplicationCategoryType</key><string>public.app-category.developer-tools</string>
  <key>NSHighResolutionCapable</key><true/>
  <key>CFBundleDevelopmentRegion</key><string>en</string>
  <key>CFBundleLocalizations</key><array>$localizations</array>
  <key>NSAppTransportSecurity</key>
  <dict>
    <key>NSAllowsArbitraryLoadsInWebContent</key><true/>
    <key>NSAllowsLocalNetworking</key><true/>
  </dict>
</dict>
</plist>
PLIST

echo "==> Ad-hoc signing"
# Apple Silicon runs no unsigned Mach-O. See packaging/macos/build-app.sh.
find "$app" -name "._*" -delete
codesign --force --sign - "$app"
codesign --verify --strict "$app"

echo "==> Zip"
zip="$out/Pi-Web-macos-client-$arch.zip"
rm -f "$zip"
ditto -c -k --keepParent "$app" "$zip"
# Unpack it as a download or the app's updater would, and check the seal.
mkdir "$work/unzipped"
ditto -x -k "$zip" "$work/unzipped"
codesign --verify --strict "$work/unzipped/Pi Web.app"
rm -rf "$work"
echo "    app $(du -sh "$app" | cut -f1), zip $(du -sh "$zip" | cut -f1)"
echo "    $zip"
