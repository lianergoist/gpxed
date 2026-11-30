/* ------------------------------------------------------------------
   Appens tilføjelser til web/config.js (indlæses lige efter den).

   - Højdedata: appen kalder Open Topo Data direkte via native HTTP
     (CapacitorHttp), som ikke er underlagt CORS. Ingen proxy.
   - Kortfliser: ingen Referer (OSM: "Native apps usually do not have a
     referer, this is ok"). Appen identificerer sig med appendUserAgent
     i capacitor.config.json.
------------------------------------------------------------------- */
(function () {
  "use strict";
  if (!window.Capacitor || !window.Capacitor.isNativePlatform()) return;
  const cfg = window.GPXED_CONFIG;
  const http = window.capacitorExports && window.capacitorExports.CapacitorHttp;

  cfg.tileReferrerPolicy = "no-referrer";

  if (http) {
    cfg.elevationUrl = "https://api.opentopodata.org/v1/srtm30m";
    // Svarer som fetch() i det omfang, gpx-tools.js bruger det.
    cfg.elevationFetch = (url) => http.get({ url, responseType: "json" }).then((r) => ({
      ok: r.status >= 200 && r.status < 300,
      status: r.status,
      json: async () => (typeof r.data === "string" ? JSON.parse(r.data) : r.data)
    }));
  }
})();
