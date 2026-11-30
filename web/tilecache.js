/* ------------------------------------------------------------------
   CachedTileLayer — Leaflet-fliselag med lokal cache i IndexedDB.

   Følger OSMs regler for fliser (operations.osmfoundation.org/policies/tiles/):
   - Kun fliser, brugeren faktisk ser, hentes og gemmes. Ingen
     forudhentning og ingen "hent område til offline".
   - Serverens Cache-Control følges: en flise bruges uden at spørge
     serveren, så længe den er frisk (max-age, hos OSM ca. 1 døgn).
   - Derefter hentes den igen. Selve genvalideringen (If-None-Match/ETag)
     klarer browserens HTTP-cache, fordi OSM ikke tillader den header fra
     JavaScript (CORS). Inden for stale-while-revalidate vises den gamle
     flise med det samme, mens den nye hentes.
   - Uden net vises en gammel flise inden for stale-if-error (hos OSM 7 dage).
   - Fliser slettes, når de er ældre end max-age + 7 dage, og cachen holdes
     under MAX_BYTES ved at slette de mindst brugte først.

   Virker også uden IndexedDB (privat vindue o.l.): så hentes fliserne
   bare som et almindeligt fliselag.
------------------------------------------------------------------- */
(function () {
  "use strict";

  const DB_NAME = "gpxed-fliser";
  const STORE = "fliser";
  const MAX_BYTES = 100 * 1024 * 1024; // 100 MB
  const DEFAULT_MAX_AGE = 7 * 24 * 3600; // uden Cache-Control: mindst 7 dage (OSMs regel)
  const KEEP_AFTER_EXPIRY = 7 * 24 * 3600; // så længe en udløbet flise må vises uden net
  const TOUCH_INTERVAL = 3600 * 1000; // "senest brugt" opdateres højst én gang i timen
  const CLEANUP_EVERY = 200; // oprydning efter så mange nye fliser

  let dbPromise = null;
  let writesSinceCleanup = 0;

  function openDb() {
    if (dbPromise) return dbPromise;
    dbPromise = new Promise((resolve) => {
      let req;
      try {
        req = indexedDB.open(DB_NAME, 1);
      } catch (e) {
        resolve(null);
        return;
      }
      req.onupgradeneeded = () => {
        const store = req.result.createObjectStore(STORE, { keyPath: "url" });
        store.createIndex("used", "used");
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
      req.onblocked = () => resolve(null);
    });
    return dbPromise;
  }

  function tx(db, mode, fn) {
    return new Promise((resolve) => {
      let result;
      try {
        const t = db.transaction(STORE, mode);
        result = fn(t.objectStore(STORE));
        t.oncomplete = () => resolve(result && "result" in result ? result.result : undefined);
        t.onerror = () => resolve(undefined);
        t.onabort = () => resolve(undefined);
      } catch (e) {
        resolve(undefined);
      }
    });
  }

  const getEntry = (db, url) => tx(db, "readonly", (s) => s.get(url));
  const putEntry = (db, entry) => tx(db, "readwrite", (s) => s.put(entry));

  // Cache-Control fra svaret (en "safelisted" header, som JavaScript må læse).
  function cachePolicy(res) {
    const cc = (res.headers.get("Cache-Control") || "").toLowerCase();
    const num = (name) => {
      const m = cc.match(new RegExp("(?:^|,)\\s*" + name + "=(\\d+)"));
      return m ? parseInt(m[1], 10) : null;
    };
    let maxAge = num("max-age");
    if (maxAge === null) {
      const exp = Date.parse(res.headers.get("Expires") || "");
      maxAge = Number.isNaN(exp) ? DEFAULT_MAX_AGE : Math.max(0, Math.round((exp - Date.now()) / 1000));
    }
    return {
      maxAge,
      swr: num("stale-while-revalidate") || 0,
      sie: Math.min(num("stale-if-error") || 0, KEEP_AFTER_EXPIRY)
    };
  }

  // Sletter udløbne fliser og derefter de mindst brugte, til cachen er
  // under MAX_BYTES.
  async function cleanup() {
    const db = await openDb();
    if (!db) return;
    const now = Date.now();
    await tx(db, "readwrite", (store) => {
      const keep = [];
      let total = 0;
      store.index("used").openCursor().onsuccess = (e) => {
        const cur = e.target.result;
        if (!cur) {
          // Ældst brugte står først: slet forfra, til resten kan være der.
          for (let i = 0; i < keep.length && total > MAX_BYTES; i++) {
            store.delete(keep[i].url);
            total -= keep[i].size;
          }
          return;
        }
        const v = cur.value;
        if (now - v.fetched > (v.maxAge + KEEP_AFTER_EXPIRY) * 1000) {
          cur.delete();
        } else {
          keep.push({ url: v.url, size: v.size || 0 });
          total += v.size || 0;
        }
        cur.continue();
      };
    });
  }

  async function fetchTile(url, referrerPolicy) {
    const res = await fetch(url, { mode: "cors", credentials: "omit", cache: "default", referrerPolicy });
    if (!res.ok) throw new Error("HTTP " + res.status);
    const blob = await res.blob();
    return Object.assign({ url, blob, size: blob.size, fetched: Date.now(), used: Date.now() }, cachePolicy(res));
  }

  async function store(entry) {
    const db = await openDb();
    if (!db) return;
    await putEntry(db, entry);
    if (++writesSinceCleanup >= CLEANUP_EVERY) {
      writesSinceCleanup = 0;
      cleanup();
    }
  }

  // Svarer med en blob til flisen: fra cachen, hvis reglerne tillader
  // det, ellers fra nettet.
  async function loadTile(url, referrerPolicy) {
    const db = await openDb();
    const entry = db ? await getEntry(db, url) : null;
    const now = Date.now();

    if (entry) {
      const age = (now - entry.fetched) / 1000;
      if (age < entry.maxAge) {
        if (now - entry.used > TOUCH_INTERVAL) {
          entry.used = now;
          putEntry(db, entry);
        }
        return entry.blob;
      }
      if (age < entry.maxAge + entry.swr) {
        // Gammel, men må vises, mens en ny hentes i baggrunden.
        fetchTile(url, referrerPolicy).then(store, () => {});
        return entry.blob;
      }
    }

    try {
      const fresh = await fetchTile(url, referrerPolicy);
      store(fresh);
      return fresh.blob;
    } catch (e) {
      if (entry && (now - entry.fetched) / 1000 < entry.maxAge + entry.sie) return entry.blob;
      throw e;
    }
  }

  L.TileLayer.Cached = L.TileLayer.extend({
    options: {
      // I appen sendes ingen Referer (OSM: "Native apps usually do not have
      // a referer, this is ok"). På nettet sendes den som normalt.
      referrerPolicy: "strict-origin-when-cross-origin"
    },

    createTile: function (coords, done) {
      const tile = document.createElement("img");
      tile.alt = "";
      tile.setAttribute("role", "presentation");
      const url = this.getTileUrl(coords);
      loadTile(url, this.options.referrerPolicy).then((blob) => {
        const objectUrl = URL.createObjectURL(blob);
        tile.onload = () => {
          URL.revokeObjectURL(objectUrl);
          done(null, tile);
        };
        tile.onerror = () => {
          URL.revokeObjectURL(objectUrl);
          done(new Error("Flisen kunne ikke vises"), tile);
        };
        tile.src = objectUrl;
      }, (err) => done(err, tile));
      return tile;
    }
  });

  L.tileLayer.cached = (url, options) => new L.TileLayer.Cached(url, options);

  // Oprydning lidt efter start, så den ikke forsinker de første fliser.
  setTimeout(cleanup, 5000);
})();
