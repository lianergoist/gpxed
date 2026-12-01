#!/usr/bin/env bash
# Laver alle ikoner og splash-billeder (PNG) til web og app ud fra
# web/grafik/favicon.svg.
#
#   tools/ikoner.sh
#
# Kræver rsvg-convert og ImageMagick (apt install librsvg2-bin imagemagick).
#
# favicon.svg skal have viewBox "0 0 180 180" og en <rect> som baggrund
# (den afrundede firkant). Grafikken er resten af elementerne; den lægges på
# en firkantet, rund eller afrundet baggrund efter behov.
#
# Android-vektorerne (drawable/ic_launcher_*.xml) bruges til det adaptive
# ikon og splash-skærmen på Android 8+ og laves IKKE her. Ændres ikonet,
# skal de rettes i hånden, så de passer til SVG'en.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
SRC="$ROOT/web/grafik/favicon.svg"
RES="$ROOT/mobile/android/app/src/main/res"
IOS="$ROOT/mobile/ios/App/App/Assets.xcassets"
BG="#1E4F7A"

for cmd in rsvg-convert magick; do
  command -v "$cmd" >/dev/null || { echo "Mangler $cmd (apt install librsvg2-bin imagemagick)" >&2; exit 1; }
done

TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

# Grafikken uden baggrunds-<rect> og uden <svg>-tags.
INNER="$(grep -v -e '<svg' -e '</svg>' -e '<rect' "$SRC")"

# svg <navn> <viewBox-størrelse> <baggrund> <grafik>
svg() {
  printf '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 %s %s">%s%s</svg>\n' "$2" "$2" "$3" "$4" > "$TMP/$1.svg"
}
svg rounded 180 "<rect width=\"180\" height=\"180\" rx=\"40\" fill=\"$BG\"/>" "$INNER"
svg square 180 "<rect width=\"180\" height=\"180\" fill=\"$BG\"/>" "$INNER"
# Rundt ikon: grafikken skaleres lidt ind, så den holder sig inden for cirklen.
svg circle 180 "<circle cx=\"90\" cy=\"90\" r=\"90\" fill=\"$BG\"/>" \
  "<g transform=\"translate(90 90) scale(0.82) translate(-90 -90)\">$INNER</g>"
# Splash: grafikken alene midt på den blå baggrund.
svg splash 2732 "<rect width=\"2732\" height=\"2732\" fill=\"$BG\"/>" \
  "<g transform=\"translate(1366 1366) scale(4.2) translate(-88 -94)\">$INNER</g>"

# png <svg> <størrelse> <fil> [opaque]
png() {
  rsvg-convert -w "$2" -h "$2" "$TMP/$1.svg" -o "$3"
  # App Store kræver app-ikoner uden alfakanal.
  if [ "${4:-}" = opaque ]; then magick "$3" -background "$BG" -alpha remove -alpha off "$3"; fi
  echo "  $3 (${2}px)"
}

echo "Web:"
png rounded 32 "$ROOT/web/grafik/favicon-32.png"
# iOS runder selv hjørnerne på hjemmeskærmen.
png square 180 "$ROOT/web/grafik/apple-touch-icon.png" opaque

echo "Android (ikoner til Android 7, som ikke kender adaptive ikoner):"
for d in mdpi:48 hdpi:72 xhdpi:96 xxhdpi:144 xxxhdpi:192; do
  png rounded "${d#*:}" "$RES/mipmap-${d%%:*}/ic_launcher.png"
  png circle "${d#*:}" "$RES/mipmap-${d%%:*}/ic_launcher_round.png"
done

echo "iOS:"
png square 1024 "$IOS/AppIcon.appiconset/AppIcon-512@2x.png" opaque
png splash 2732 "$IOS/Splash.imageset/splash-2732x2732.png" opaque
for f in splash-2732x2732-1.png splash-2732x2732-2.png; do
  cp "$IOS/Splash.imageset/splash-2732x2732.png" "$IOS/Splash.imageset/$f"
  echo "  $IOS/Splash.imageset/$f (kopi)"
done

echo "Færdig. Kør 'npm run web' i mobile/ for at kopiere web/ til appen."
