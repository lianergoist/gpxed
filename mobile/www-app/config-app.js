/* ------------------------------------------------------------------
   The app's additions to web/config.js (loaded right after it).

   - Elevation data: the app calls Open Topo Data directly via native HTTP
     (CapacitorHttp), which is not subject to CORS. No proxy.
   - Map tiles: no Referer (OSM: "Native apps usually do not have a
     referer, this is ok"). The app identifies itself with appendUserAgent
     in capacitor.config.json.
------------------------------------------------------------------- */
(function () {
  "use strict";
  if (!window.Capacitor || !window.Capacitor.isNativePlatform()) return;
  const cfg = window.GPXED_CONFIG;
  const http = window.capacitorExports && window.capacitorExports.CapacitorHttp;

  cfg.tileReferrerPolicy = "no-referrer";

  if (http) {
    cfg.elevationUrl = "https://api.opentopodata.org/v1/srtm30m";
    // Answers like fetch() as far as gpx-tools.js uses it.
    cfg.elevationFetch = (url) => http.get({ url, responseType: "json" }).then((r) => ({
      ok: r.status >= 200 && r.status < 300,
      status: r.status,
      json: async () => (typeof r.data === "string" ? JSON.parse(r.data) : r.data)
    }));
  }
})();
