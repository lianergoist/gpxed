#!/usr/bin/env bash
# Generates all icons and splash images (PNG) for web and app from
# web/img/favicon.svg.
#
#   tools/icons.sh
#
# Requires rsvg-convert and ImageMagick (apt install librsvg2-bin imagemagick).
#
# favicon.svg must have viewBox "0 0 180 180" and a <rect> as background
# (the rounded square). The graphic is the rest of the elements; it is put on
# a square, round or rounded background as needed.
#
# The Android vectors (drawable/ic_launcher_*.xml) are used for the adaptive
# icon and the splash screen and are NOT generated here. If the icon changes,
# they must be updated by hand to match the SVG.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
SRC="$ROOT/web/img/favicon.svg"
RES="$ROOT/mobile/android/app/src/main/res"
IOS="$ROOT/mobile/ios/App/App/Assets.xcassets"
BG="#0E3A5B"

for cmd in rsvg-convert magick; do
  command -v "$cmd" >/dev/null || { echo "Missing $cmd (apt install librsvg2-bin imagemagick)" >&2; exit 1; }
done

TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

# The graphic without the background <rect> and without the <svg> tags.
INNER="$(grep -v -e '<svg' -e '</svg>' -e '<rect' "$SRC")"

# svg <name> <viewBox size> <background> <graphic>
svg() {
  printf '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 %s %s">%s%s</svg>\n' "$2" "$2" "$3" "$4" > "$TMP/$1.svg"
}
svg rounded 180 "<rect width=\"180\" height=\"180\" rx=\"40\" fill=\"$BG\"/>" "$INNER"
svg square 180 "<rect width=\"180\" height=\"180\" fill=\"$BG\"/>" "$INNER"
# Round icon: the graphic is centred on its own middle (87.5, 94) and scaled
# in, so the ends of the track stay inside the circle.
svg circle 180 "<circle cx=\"90\" cy=\"90\" r=\"90\" fill=\"$BG\"/>" \
  "<g transform=\"translate(90 90) scale(0.84) translate(-87.5 -94)\">$INNER</g>"
# Splash: the graphic alone in the middle of the blue background.
svg splash 2732 "<rect width=\"2732\" height=\"2732\" fill=\"$BG\"/>" \
  "<g transform=\"translate(1366 1366) scale(4.2) translate(-88 -94)\">$INNER</g>"

# png <svg> <size> <file> [opaque]
png() {
  rsvg-convert -w "$2" -h "$2" "$TMP/$1.svg" -o "$3"
  # The App Store requires app icons without an alpha channel.
  if [ "${4:-}" = opaque ]; then magick "$3" -background "$BG" -alpha remove -alpha off "$3"; fi
  echo "  $3 (${2}px)"
}

echo "Web:"
png rounded 32 "$ROOT/web/img/favicon-32.png"
# iOS rounds the corners itself on the home screen.
png square 180 "$ROOT/web/img/apple-touch-icon.png" opaque

echo "Android (icons for Android 7, which does not know adaptive icons):"
for d in mdpi:48 hdpi:72 xhdpi:96 xxhdpi:144 xxxhdpi:192; do
  png rounded "${d#*:}" "$RES/mipmap-${d%%:*}/ic_launcher.png"
  png circle "${d#*:}" "$RES/mipmap-${d%%:*}/ic_launcher_round.png"
done

echo "F-Droid:"
png square 512 "$ROOT/fastlane/metadata/android/en-US/images/icon.png" opaque

echo "iOS:"
png square 1024 "$IOS/AppIcon.appiconset/AppIcon-512@2x.png" opaque
png splash 2732 "$IOS/Splash.imageset/splash-2732x2732.png" opaque
for f in splash-2732x2732-1.png splash-2732x2732-2.png; do
  cp "$IOS/Splash.imageset/splash-2732x2732.png" "$IOS/Splash.imageset/$f"
  echo "  $IOS/Splash.imageset/$f (copy)"
done

echo "Done. Run 'npm run web' in mobile/ to copy web/ into the app."
