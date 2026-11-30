# GPX-editor som app (Capacitor)

iOS- og Android-app med GPX-editoren. App-id: `dk.rpix.gpxed`. Capacitor 8 (samme versioner som MitSpor-appen).

## Opbygning

- Appen viser editoren fra `../web` **lokalt** (virker uden net, bortset fra kortet).
- `npm run web` bygger `www/` (ikke i git):
  - kopierer `../web` uden PHP-filer,
  - lægger `www-app/` i `www/app/` og Capacitor-bibliotekerne i `www/app/vendor/`,
  - sætter appens scripts ind i `index.html`.
- `www-app/`: det, der kun gælder appen:
  - `config-app.js`: højdedata direkte fra Open Topo Data via `CapacitorHttp` (ingen CORS, ingen proxy), og kortfliser uden Referer.
  - `fil-app.js`: native udgave af `GpxFile` (åbn med filvælger, gem i Dokumenter, del).
  - `app-native.js`: Android-tilbageknappen og appens hjælpetekst om Gem.
- `android/` og `ios/` er de native projekter (genereret af Capacitor, i git). iOS bruger Swift Package Manager.
- `scripts/patch-dialoger.mjs` (bygger på MitSpors): knapperne i alert/confirm/prompt på telefonens sprog. Android bruger systemets oversatte tekster; iOS vælger mellem dansk, engelsk, tysk, fransk og spansk ud fra telefonens sprog. Køres efter `npm install`.
- Sprog: editorens egen sprogvælger og `navigator.languages`. På iOS står sprogene i `CFBundleLocalizations` i `Info.plist`; uden dem melder WKWebView kun engelsk.

## Filer

- **Åbn**: systemets filvælger (`@capawesome/capacitor-file-picker`, MIT). Filen læses som en kopi.
- **Gem**: `@capacitor/filesystem` skriver i
  - Android: den fælles mappe `Dokumenter/GPX-editor/`. Android 8–10 kræver tilladelse (`WRITE_EXTERNAL_STORAGE`, `maxSdkVersion 29`, `requestLegacyExternalStorage`).
  - iOS: appens Dokumenter, som vises i Filer under På min iPhone › GPX-editor (`UIFileSharingEnabled`, `LSSupportsOpeningDocumentsInPlace`).
  Første Gem af en åbnet fil laver en fil med samme navn dér; derefter gemmes der oven i den.
- **Del filen …**: `@capacitor/share` (delemenuen).

## Kortfliser

`web/tilecache.js` gemmer de fliser, brugeren ser, i IndexedDB efter OSMs regler (Cache-Control følges, udløbne fliser vises højst 7 dage uden net, højst 100 MB). Appen identificerer sig over for OSM med `appendUserAgent` i `capacitor.config.json` (`GPX-editor/0.1 (+https://rpix.dk/gpxed)`). Offline-kort (hent et område på forhånd) er ikke tilladt med OSMs fliser.

## Bygning

```
cd mobile
npm ci
npm run sync                     # www/ + cap sync
cd android && ./gradlew assembleDebug
# -> android/app/build/outputs/apk/debug/app-debug.apk
```

Lokalt kræver Android `android/local.properties` med `sdk.dir=/root/android-sdk` (ikke i git). iOS bygges i Codemagic (`codemagic.yaml` i repoets rod).

## Mangler

- Ikon og splash (`@capacitor/assets`).
- "Åbn med": GPX-filer fra andre apps (Android intent-filter, iOS dokumenttyper).
- Test på rigtige telefoner: filvælger, Gem i Dokumenter (også Android 8–10), deling, tilbageknap.
- Butikkerne: privatlivspolitik (filer forlader ikke telefonen; koordinater sendes til Open Topo Data ved højdeopslag; kortfliser fra OSM).
