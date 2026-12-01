/* ------------------------------------------------------------------
   CachedTileLayer — Leaflet tile layer with a local cache in IndexedDB.

   Follows OSM's tile usage policy (operations.osmfoundation.org/policies/tiles/):
   - Only tiles the user actually sees are fetched and stored. No
     prefetching and no "download area for offline use".
   - The server's Cache-Control is followed: a tile is used without asking
     the server as long as it is fresh (max-age, about 1 day at OSM).
   - After that it is fetched again. The revalidation itself (If-None-Match/ETag)
     is handled by the browser's HTTP cache, because OSM does not allow that header
     from JavaScript (CORS). Within stale-while-revalidate the old tile is
     shown right away while the new one is fetched.
   - Offline, an old tile is shown within stale-if-error (7 days at OSM).
   - Tiles are deleted when they are older than max-age + 7 days, and the cache
     is kept below MAX_BYTES by deleting the least recently used first.

   Also works without IndexedDB (private window etc.): then the tiles are
   simply fetched like an ordinary tile layer.
------------------------------------------------------------------- */
(function () {
  "use strict";

  const DB_NAME = "gpxed-tiles";
  const STORE = "fliser";
  const MAX_BYTES = 100 * 1024 * 1024; // 100 MB
  const DEFAULT_MAX_AGE = 7 * 24 * 3600; // without Cache-Control: at least 7 days (OSM's rule)
  const KEEP_AFTER_EXPIRY = 7 * 24 * 3600; // how long an expired tile may be shown offline
  const TOUCH_INTERVAL = 3600 * 1000; // "last used" is updated at most once an hour
  const CLEANUP_EVERY = 200; // clean up after this many new tiles

  let dbPromise = null;
  let writesSinceCleanup = 0;

  function openDb() {
    if (dbPromise) return dbPromise;
    dbPromise = new Promise((resolve) => {
      let req;
      try {
        req = indexedDB.open(DB_NAME, 1);
        // The cache used to be called "gpxed-fliser" (before 2026-12).
        indexedDB.deleteDatabase("gpxed-fliser");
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

  // Cache-Control from the response (a "safelisted" header JavaScript may read).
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

  // Deletes expired tiles and then the least recently used, until the cache is
  // below MAX_BYTES.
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
          // Least recently used come first: delete from the start until the rest fits.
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

  // Resolves with a blob for the tile: from the cache if the rules allow
  // it, otherwise from the network.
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
        // Old, but may be shown while a new one is fetched in the background.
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
      // In the app no Referer is sent (OSM: "Native apps usually do not have
      // a referer, this is ok"). On the web it is sent as normal.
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
          done(new Error("The tile could not be shown"), tile);
        };
        tile.src = objectUrl;
      }, (err) => done(err, tile));
      return tile;
    }
  });

  L.tileLayer.cached = (url, options) => new L.TileLayer.Cached(url, options);

  // Cleanup a little after start, so it does not delay the first tiles.
  setTimeout(cleanup, 5000);
})();
