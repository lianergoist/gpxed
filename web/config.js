/* ------------------------------------------------------------------
   Settings for the GPX editor. Change them here, not in app.js.

   In the app, mobile/www-app/config-app.js is applied on top of this file.

   tileUrl         Map tiles. OpenStreetMap's own tiles may be used to a
                   limited extent (see operations.osmfoundation.org/policies/tiles/)
                   and are cached locally by tilecache.js. If the editor gets many
                   users, or the map must work offline, point it at your own
                   tiles or a provider that allows it.
   elevationUrl    An address that answers like Open Topo Data
                   (?locations=lat,lon|lat,lon). Open Topo Data sends no
                   CORS headers, so in the browser it has to go through a proxy
                   (elevation-proxy.php). null = "Fetch from the internet" is disabled.
------------------------------------------------------------------- */
window.GPXED_CONFIG = {
  tileUrl: "https://tile.openstreetmap.org/{z}/{x}/{y}.png",
  // null = OSM attribution and a "Map error?" link in the user's language
  // (app.js). Another provider needs its own text here.
  tileAttribution: null,
  tileMaxZoom: 19,
  elevationUrl: "elevation-proxy.php"
};
