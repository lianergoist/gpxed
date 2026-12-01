# GPX-editor (lokal)

En GPX-editor, der arbejder direkte på filer på brugerens egen enhed: åbn en GPX-fil, redigér den på kortet, og gem den igen. Ingen login og ingen server; filen forlader ikke enheden.

Bygget på GPX-editoren fra MitSpor (`/var/www/dev.mitspor.dk/public/editor/`, kopieret 30.11.2026). Brugerfladen er på dansk, og kommentarer i koden skrives på dansk.

Web: https://rpix.dk/gpxed/web/

## Struktur

- `web/`: selve editoren, almindelig HTML/JS/CSS uden build-trin. Appen i `mobile/` bygges af denne mappe.
  - `index.html`: siden (tilpasset fra MitSpors `editor/index.php`).
  - `app.js`: editoren (tilpasset fra MitSpors `editor/app.js`).
  - `fil.js`: `GpxFile`, al åbning og gemning af filer. Appen skal have sin egen udgave af dette modul.
  - `config.js`: kortfliser og adressen til højdeopslag.
  - `i18n.js` og `i18n/<sprog>.js`: sprogene (se nedenfor).
  - `tilecache.js`: fliselag, der gemmer de viste kortfliser i IndexedDB efter OSMs regler.
  - `style.css`: uændret fra MitSpor. `lokal.css`: tilføjelser.
  - `assets/`: `gpx-tools.js`, `gpx-field-labels.js` og `tema.js` fra MitSpor. `gpx-tools.js` har fået en `fetch`-indstilling til højdeopslag, så appen kan bruge native HTTP.
  - `vendor/`: Leaflet, leaflet-path-drag og SortableJS fra MitSpor.
  - `elevation-proxy.php`: proxy til Open Topo Data (som ikke sender CORS-headere).
- `mobile/`: appen (Capacitor). Se `mobile/README.md`.
- `codemagic.yaml`: bygning af appen i Codemagic.
- `original/`: MitSpors `app.js` og `index.php` som de så ud ved kopieringen, til sammenligning, når der skal hentes rettelser fra MitSpor.

## Sprog

Dansk, engelsk, tysk, fransk og spansk. Den danske tekst er selv nøglen ("gettext"-stil): koden skriver `t("Trackpoint flyttet")`, og `i18n/en.js` osv. oversætter. HTML'en oversættes med `data-i18n` (tekst), `data-i18n-attr` (title, aria-label, placeholder) og `data-i18n-html` (Hjælp og Om, som står i ordbøgerne som `@help` og `@about`).

- Sproget vælges ud fra `?lang=xx`, derefter brugerens tidligere valg (`localStorage` `gpxed-sprog`), derefter browserens/telefonens sprog. Norsk og svensk får dansk; alt andet engelsk.
- Sprogvælgeren (globus + sprogkode) står i værktøjslinjen. Skift sker uden genindlæsning.
- Tal og datoer formateres efter sproget.
- Ny tekst: skriv den på dansk med `t("...")` og tilføj den i alle fire ordbøger. Kør `node tools/i18n-tjek.mjs`, der finder manglende nøgler og forkerte `{pladsholdere}`.

## Ikoner og splash-skærm

Kilden er `web/grafik/favicon.svg` (viewBox 0 0 180 180, med en `<rect>` som baggrund). `tools/ikoner.sh` laver alle PNG-filerne ud fra den: favicon og apple-touch-icon, Android-ikonerne til Android 7 og iOS' app-ikon og splash-billeder. Det kræver `rsvg-convert` og ImageMagick (`apt install librsvg2-bin imagemagick`).

Android-vektorerne i `mobile/android/app/src/main/res/drawable/` (`ic_launcher_background/foreground/monochrome.xml`) bruges til det adaptive ikon og splash-skærmen og skal rettes i hånden, hvis ikonet ændres.

## Forskelle fra MitSpors editor

- **Åbn / Ny / Gem** i stedet for tilbage-pil og Vis side. Filer kan også trækkes ind på kortet.
- **Gem**: i Chrome/Edge på computer skrives der direkte i den åbnede fil (File System Access API). Andre steder hentes filen som download. Menuen har **Gem som …** og **Del filen …** (Web Share, fx til Filer på iOS).
- **Kladde**: ugemte ændringer gemmes løbende i `localStorage` (`gpxed-kladde`) og tilbydes gendannet ved næste besøg.
- **Rediger metadata** retter filens `<metadata><name>/<desc>` (og navnet på det første spor), som en ændring man kan fortryde.
- **Markering → Gem som ny fil** og **Opdeling → Gem etaperne** gemmer nye filer i stedet for at oprette ruter/grupper.
- **Billeder**: ingen upload. Waypoints' `<link>` kan redigeres, og links til billeder på nettet vises som miniaturer.
- Fjernet: gruppe-tilstand, "Vælg blandt mine billeder", rute/spor-type, aktivitet, visninger på rutens side, gem af original ved udtynding.

## Næste skridt

1. Prøve web-udgaven og appens test-APK af på telefoner (iOS Safari og Android Chrome): åbning af .gpx, gem, deling.
2. Appen: ikon og splash, "Åbn med" GPX-filer fra andre apps, iOS-bygning i Codemagic. Se `mobile/README.md`.
3. Senere: offline-sider (service worker/PWA) i web-udgaven. Kortet kan ikke gøres offline med OSMs fliser.
