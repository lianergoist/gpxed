# GPX-editor (lokal)

En GPX-editor, der arbejder direkte på filer på brugerens egen enhed: åbn en GPX-fil, redigér den på kortet, og gem den igen. Ingen login og ingen server; filen forlader ikke enheden.

Bygget på GPX-editoren fra MitSpor (`/var/www/dev.mitspor.dk/public/editor/`, kopieret 30.11.2026). Brugerfladen er på dansk, og kommentarer i koden skrives på dansk.

Web: https://rpix.dk/gpxed/web/

## Struktur

- `web/`: selve editoren, almindelig HTML/JS/CSS uden build-trin. Mappen er også tænkt som `webDir` for en senere Capacitor-app.
  - `index.html`: siden (tilpasset fra MitSpors `editor/index.php`).
  - `app.js`: editoren (tilpasset fra MitSpors `editor/app.js`).
  - `fil.js`: `GpxFile`, al åbning og gemning af filer. Appen skal have sin egen udgave af dette modul.
  - `config.js`: kortfliser og adressen til højdeopslag.
  - `style.css`: uændret fra MitSpor. `lokal.css`: tilføjelser.
  - `assets/`: `gpx-tools.js`, `gpx-field-labels.js` og `tema.js` fra MitSpor (uændrede).
  - `vendor/`: Leaflet, leaflet-path-drag og SortableJS fra MitSpor.
  - `elevation-proxy.php`: proxy til Open Topo Data (som ikke sender CORS-headere).
- `original/`: MitSpors `app.js` og `index.php` som de så ud ved kopieringen, til sammenligning, når der skal hentes rettelser fra MitSpor.

## Forskelle fra MitSpors editor

- **Åbn / Ny / Gem** i stedet for tilbage-pil og Vis side. Filer kan også trækkes ind på kortet.
- **Gem**: i Chrome/Edge på computer skrives der direkte i den åbnede fil (File System Access API). Andre steder hentes filen som download. Menuen har **Gem som …** og **Del filen …** (Web Share, fx til Filer på iOS).
- **Kladde**: ugemte ændringer gemmes løbende i `localStorage` (`gpxed-kladde`) og tilbydes gendannet ved næste besøg.
- **Rediger metadata** retter filens `<metadata><name>/<desc>` (og navnet på det første spor), som en ændring man kan fortryde.
- **Markering → Gem som ny fil** og **Opdeling → Gem etaperne** gemmer nye filer i stedet for at oprette ruter/grupper.
- **Billeder**: ingen upload. Waypoints' `<link>` kan redigeres, og links til billeder på nettet vises som miniaturer.
- Fjernet: gruppe-tilstand, "Vælg blandt mine billeder", rute/spor-type, aktivitet, visninger på rutens side, gem af original ved udtynding.

## Næste skridt

1. Prøve web-udgaven af på telefoner (iOS Safari og Android Chrome): åbning af .gpx fra Filer, download og deling.
2. App med Capacitor i `mobile/` med `webDir` = `../web`:
   - `fil.js` i en native udgave: åbne via en filvælger (fx `@capawesome/capacitor-file-picker`), gemme via `@capacitor/filesystem` + `@capacitor/share`.
   - "Åbn med" GPX-filer fra andre apps (Android intent-filter, iOS document types).
   - Højdeopslag direkte mod Open Topo Data via `CapacitorHttp` (ingen CORS i appen).
   - Kortfliser: OSM kræver en identificerbar app. Overvej egen flisecache som MitSpors `tile.php`.
3. Senere: offline (service worker/PWA), så web-udgaven også virker uden net (bortset fra kortet).
