/* ------------------------------------------------------------------
   Indstillinger for GPX-editoren. Ret her, ikke i app.js.

   I appen lægges mobile/www-app/config-app.js oven i denne fil.

   tileUrl         Kortfliser. OpenStreetMaps egne fliser må bruges i
                   begrænset omfang (se operations.osmfoundation.org/policies/tiles/)
                   og caches lokalt af tilecache.js. Får editoren mange
                   brugere, eller skal kortet virke offline, skal den pege
                   på egne fliser eller en udbyder, der tillader det.
   elevationUrl    Adresse, der svarer som Open Topo Data
                   (?locations=lat,lon|lat,lon). Open Topo Data sender ingen
                   CORS-headere, så i browseren skal det gå via en proxy
                   (elevation-proxy.php). null = "Hent fra internettet" er slået fra.
------------------------------------------------------------------- */
window.GPXED_CONFIG = {
  tileUrl: "https://tile.openstreetmap.org/{z}/{x}/{y}.png",
  // null = OSMs kildeangivelse og "Fejl i kortet?"-link på brugerens sprog
  // (app.js). En anden udbyder skal have sin egen tekst her.
  tileAttribution: null,
  tileMaxZoom: 19,
  elevationUrl: "elevation-proxy.php"
};
