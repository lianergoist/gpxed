# GPXed

GPXed is a GPX editor that works directly on files on your own device: open a GPX file, edit it on the map and save it again. No login and no server — the file never leaves the device.

Try it: https://gpxed.rpix.dk/

Available as a web page and as an Android/iOS app (Capacitor, see [`mobile/`](mobile/README.md)). The interface is in English, Danish, German, French and Spanish.

## Features

- Open GPX files (tracks `<trk>` and routes `<rte>`), or drag a file onto the map. Draw a new route by clicking the map.
- Move, insert and delete track points; add, edit and move waypoints.
- Select a stretch to see its statistics, delete it, or save it as a new file.
- Split a route into stages and save each stage as its own file. Files with several tracks are shown with one colour per stage, and stages can be merged again.
- Tools: delete data fields (heart rate, cadence, …), fetch or delete elevation data, thin out points (Douglas-Peucker).
- Save over the opened file (Chrome/Edge on desktop), or download/share it. Undo/redo, a draft of unsaved changes, and the open file survives a reload.
- All other data in the file (extensions, namespaces, links) is kept unchanged.

## Structure

- `web/`: the editor itself, plain HTML/JS/CSS without a build step. The app in `mobile/` is built from this folder.
  - `index.html`: the page.
  - `privacy.html`: the privacy policy (web and app), https://gpxed.rpix.dk/privacy.html.
  - `app.js`: the editor.
  - `file.js`: `GpxFile`, all opening and saving of files. The app has its own version (`mobile/www-app/file-app.js`).
  - `config.js`: map tiles and the address for elevation lookups.
  - `i18n.js` and `i18n/<lang>.js`: translations (see below).
  - `tilecache.js`: tile layer that caches the tiles the user sees in IndexedDB, following OSM's tile usage policy.
  - `style.css` (shared with MitSpor) and `local.css` (additions).
  - `assets/`: `gpx-tools.js` (thinning, data fields, elevation), `gpx-field-labels.js` and `theme.js` (dark theme).
  - `vendor/`: Leaflet, leaflet-path-drag and SortableJS.
  - `elevation-proxy.php`: proxy for Open Topo Data, which sends no CORS headers.
  - `img/`: icons.
- `mobile/`: the app (Capacitor). See [`mobile/README.md`](mobile/README.md).
- `tools/`: `i18n-check.mjs` (checks the translations) and `icons.sh` (generates icons and splash images).
- `codemagic.yaml`: app builds in Codemagic.

## Running it locally

`web/` is static; serve it with any web server, e.g.:

```
cd web
php -S localhost:8000      # with PHP, "Fetch from the internet" (elevation) works too
python3 -m http.server     # without PHP
```

## Translations

The English text is itself the key ("gettext" style): the code writes `t("Track point moved")`, and `i18n/da.js`, `de.js`, `fr.js` and `es.js` translate it. Placeholders are written `{name}`: `t("{n} points", { n: 12 })`. The HTML is translated with `data-i18n` (text), `data-i18n-attr` (title, aria-label, placeholder) and `data-i18n-html` (Help and About, which are in the dictionaries as `@help` and `@about`).

- The language is chosen from `?lang=xx`, then the user's previous choice (`localStorage` `gpxed-lang`), then the browser's/phone's languages. Norwegian and Swedish get Danish; everything else English.
- The language picker (globe + language code) is in the toolbar. Switching happens without a reload.
- Numbers and dates are formatted according to the language.
- New text: write it in English with `t("...")` and add it to all four dictionaries. Run `node tools/i18n-check.mjs`, which finds missing keys and mismatched `{placeholders}`.

## Icons and splash screen

The source is `web/img/favicon.svg` (viewBox 0 0 180 180, with a `<rect>` as background). `tools/icons.sh` generates all PNG files from it: favicon and apple-touch-icon, the Android icons for Android 7, and the iOS app icon and splash images. It requires `rsvg-convert` and ImageMagick (`apt install librsvg2-bin imagemagick`).

The Android vectors in `mobile/android/app/src/main/res/drawable/` (`ic_launcher_background/foreground/monochrome.xml`) are used for the adaptive icon and the splash screen and must be updated by hand if the icon changes.

## Background

GPXed started as a copy of the GPX editor in [MitSpor](https://mitspor.dk), a Danish platform for saving and sharing routes, adapted to work on local files: Open/New/Save instead of the platform's routes and groups, selections and stages are saved as new files, and there is no image upload. `style.css`, `assets/gpx-tools.js` and `assets/gpx-field-labels.js` are still shared with MitSpor.

## Ideas

- "Open with": receive GPX files from other apps (Android intent filter, iOS document types).
- Offline pages (service worker/PWA) for the web version. The map itself cannot be made offline with OSM's tiles.

## License

[MIT](LICENSE)
