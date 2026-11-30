/* ------------------------------------------------------------------
   Indstillinger for GPX-editoren. Ret her, ikke i app.js.

   tileUrl         Kortfliser. OpenStreetMaps egne fliser må bruges i
                   begrænset omfang (se operations.osmfoundation.org/policies/tiles/).
                   Får editoren mange brugere, bør den pege på en egen
                   cache/proxy eller en kommerciel udbyder.
   elevationUrl    Adresse, der svarer som Open Topo Data
                   (?locations=lat,lon|lat,lon). Open Topo Data sender ingen
                   CORS-headere, så i browseren skal det gå via en proxy
                   (elevation-proxy.php). null = "Hent fra internettet" er slået fra.
------------------------------------------------------------------- */
window.GPXED_CONFIG = {
  tileUrl: "https://tile.openstreetmap.org/{z}/{x}/{y}.png",
  tileAttribution: '&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a>-bidragydere',
  tileMaxZoom: 19,
  elevationUrl: "elevation-proxy.php"
};
