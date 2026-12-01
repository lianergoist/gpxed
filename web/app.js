/* ------------------------------------------------------------------
   GPX-editor — lokal udgave

   Arbejder direkte på en GPX-fil på brugerens egen enhed: filen åbnes,
   redigeres og gemmes igen via GpxFile (fil.js). Intet sendes til en
   server (undtagen kortfliser og, hvis brugeren beder om det,
   koordinaterne til højdeopslag).

   Bygget på GPX-editoren fra MitSpor. Forskelle:
   - Ingen login, ingen platform: Gem skriver filen på enheden.
   - "Rediger metadata" retter filens egen <metadata> (navn/beskrivelse).
   - Markering og etaper gemmes som nye filer i stedet for nye ruter.
   - Der kan ikke indsættes billeder eller nye links. Waypoints' eksisterende
     <link> bevares, når filen gemmes, og kan ses, byttes om og fjernes.
   - Ugemte ændringer gemmes løbende som kladde i localStorage og kan
     gendannes, hvis siden lukkes ved et uheld.
   - Nye, håndtegnede punkter får IKKE noget tidsstempel.
   - Har en fil mere end THIN_SUGGEST_POINTS punkter, spørges der om
     udtynding, før den tegnes (se askThin()).
------------------------------------------------------------------- */

(function () {
  "use strict";

  // ---------- Globalt state ----------
  let map, trackLayer, wptLayer;
  let wptMarkers = {};
  let state = null;
  let historyStack = [];
  let redoStack = [];
  const MAX_HISTORY = 50;
  let geometryDirty = false; // ændringer i geometri/waypoints siden sidste server-gem
  // Hvad et klik på kortet gør: "route" tegner ruten, "waypoint" sætter et
  // waypoint et vilkårligt sted, "select" markerer en strækning (se
  // tilstandsvælgeren btn-edit-mode og markeringen længere nede).
  let editMode = "route";
  let suppressNextMapClick = false; // se map.on("click") og tilstandsvælgeren
  // Markeringen: id på første og sidste punkt (b er null, indtil det andet
  // punkt er valgt). Punkternes id'er skifter ved fortryd, så den nulstilles dér.
  let selection = { a: null, b: null };
  // Opdel-tilstand: delepunkterne (punkt-id -> "at" = punktet slutter én
  // etape og begynder den næste, "before" = ny etape begynder ved punktet,
  // brugt ved filens egne spor). Har sin egen fortryd-historik, som
  // Fortryd/Gentag bruger i opdel-tilstand. Nulstilles, når punkternes
  // id'er skifter (fortryd af en anden ændring, indlæsning).
  let splitCuts = new Map();
  let splitUndo = [];
  let splitRedo = [];
  let currentFilename = null; // filens navn (til Gem og titlen øverst)
  let fileHandle = null; // File System Access-handle, når filen kan gemmes oven i sig selv
  let everSaved = false; // filen findes på enheden (åbnet derfra eller gemt mindst én gang)
  const DRAFT_KEY = "gpxed-kladde";
  const SESSION_KEY = "gpxed-session";
  const THIN_SUGGEST_POINTS = 2000;

  function setRouteTitleLabel(title) {
    const label = el("route-title-label");
    if (!label) return;
    label.textContent = title || t("Ny rute (ikke gemt endnu)");
    label.title = title || "";
    document.title = (title ? title + " – " : "") + t("GPX-editor");
  }
  let idCounter = 1;

  const el = (id) => document.getElementById(id);
  // Oversættelse (i18n.js): den danske tekst er nøglen.
  const t = (text, params) => window.I18N.t(text, params);
  const loc = () => window.I18N.locale();
  const fmtNum = (n, decimals) => Number(n).toLocaleString(loc(), { minimumFractionDigits: decimals, maximumFractionDigits: decimals });

  function nextId() {
    return "p" + (idCounter++);
  }

  // Beskeden vises i linjen under værktøjslinjen, sammen med rutens
  // antal punkter og længde.
  function setStatus(msg) {
    let statsText = "";
    if (state && map) {
      let totalMeters = 0;
      state.segments.forEach((seg) => {
        for (let i = 0; i < seg.length - 1; i++) {
          const p1 = L.latLng(seg[i].lat, seg[i].lon);
          const p2 = L.latLng(seg[i + 1].lat, seg[i + 1].lon);
          totalMeters += map.distance(p1, p2);
        }
      });
      statsText = "· " + t("{n} punkter", { n: fmtNum(countPoints(), 0) }) + " · " + formatKm(totalMeters);
    }
    el("route-stats").textContent = statsText;
    el("status").textContent = msg || "";
  }

  // ---------- Historik ----------
  function pushHistory() {
    if (!state) return;
    const currentXmlStr = new XMLSerializer().serializeToString(state.xml);
    historyStack.push({ xmlStr: currentXmlStr, filename: currentFilename });
    if (historyStack.length > MAX_HISTORY) historyStack.shift();
    redoStack = [];
    updateUndoRedoButtons();
  }

  function updateUndoRedoButtons() {
    const btnUndo = el("btn-undo");
    const btnRedo = el("btn-redo");
    const splitting = editMode === "split";
    if (btnUndo) btnUndo.disabled = (splitting ? splitUndo : historyStack).length === 0;
    if (btnRedo) btnRedo.disabled = (splitting ? splitRedo : redoStack).length === 0;
  }

  function performUndo() {
    if (editMode === "split") {
      undoSplitCut(splitUndo, splitRedo, "Fortrudt");
      return;
    }
    if (historyStack.length === 0 || !state) return;
    const currentXmlStr = new XMLSerializer().serializeToString(state.xml);
    redoStack.push({ xmlStr: currentXmlStr, filename: currentFilename });
    const previous = historyStack.pop();
    restoreStateFromXml(previous.xmlStr, previous.filename, false);
    render._hasFitBounds = true;
    render();
    updateUndoRedoButtons();

    if (historyStack.length === 0) {
      // Intet mere at fortryde — vi er tilbage ved udgangspunktet, så
      // Gem-knappen skal være grøn igen, ikke rød.
      markAllSaved();
    } else {
      markDirty();
    }

    setStatus(t("Fortrudt seneste handling"));
  }

  function performRedo() {
    if (editMode === "split") {
      undoSplitCut(splitRedo, splitUndo, "Gentaget");
      return;
    }
    if (redoStack.length === 0 || !state) return;
    const currentXmlStr = new XMLSerializer().serializeToString(state.xml);
    historyStack.push({ xmlStr: currentXmlStr, filename: currentFilename });
    const next = redoStack.pop();
    restoreStateFromXml(next.xmlStr, next.filename, false);
    render._hasFitBounds = true;
    render();
    updateUndoRedoButtons();
    markDirty();
    setStatus(t("Gendannet handling"));
  }

  function restoreStateFromXml(xmlStr, filename, resetHistory = false) {
    const parsed = parseGPX(xmlStr);
    state = parsed;
    selection = { a: null, b: null };
    resetSplit();
    currentFilename = filename;
    if (resetHistory) {
      historyStack = [];
      redoStack = [];
      updateUndoRedoButtons();
    }
  }

  // ---------- Init kort ----------
  let tileLayer = null;

  // OSMs kildeangivelse (krav) og et link til at melde fejl i kortet (anbefalet).
  function osmAttribution() {
    const osm = '<a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a>';
    return "&copy; " + t("{osm}-bidragydere", { osm }) +
      ' · <a href="https://www.openstreetmap.org/fixthemap" target="_blank" rel="noopener">' + escapeHtml(t("Fejl i kortet?")) + "</a>";
  }

  function initMap() {
    map = L.map("map").setView([55.8559, 9.8773], 13);
    // Linjen over kortet bliver højere, når en besked bryder om på flere
    // linjer, og kortet dermed lavere — så Leaflet skal have besked.
    if (window.ResizeObserver) {
      new ResizeObserver(() => map.invalidateSize({ pan: false })).observe(el("map"));
    }
    // Fliserne gemmes lokalt efter OSMs regler (se tilecache.js).
    const cfg = window.GPXED_CONFIG || {};
    const tileOptions = {
      maxZoom: cfg.tileMaxZoom || 19,
      attribution: cfg.tileAttribution || osmAttribution()
    };
    if (cfg.tileReferrerPolicy) tileOptions.referrerPolicy = cfg.tileReferrerPolicy;
    const tileUrl = cfg.tileUrl || "https://tile.openstreetmap.org/{z}/{x}/{y}.png";
    tileLayer = (L.tileLayer.cached ? L.tileLayer.cached(tileUrl, tileOptions) : L.tileLayer(tileUrl, tileOptions)).addTo(map);

    // Tilstandsvælgeren ligger på selve kortet (ved zoom-knapperne), ikke i
    // værktøjslinjen — den skal være synlig, lige der hvor man klikker, mens
    // man arbejder med kortet. Knappen viser den valgte tilstand og åbner en
    // liste med tilstandene.
    const EditModeControl = L.Control.extend({
      options: { position: "topleft" },
      onAdd: function () {
        const wrap = L.DomUtil.create("div", "edit-mode-control");
        const btn = L.DomUtil.create("button", "waypoint-mode-map-btn", wrap);
        btn.type = "button";
        btn.id = "btn-edit-mode";
        btn.title = t("Vælg, hvad et klik på kortet gør");
        btn.setAttribute("aria-haspopup", "true");
        btn.setAttribute("aria-expanded", "false");
        btn.setAttribute("aria-controls", "edit-mode-list");
        const list = L.DomUtil.create("div", "edit-mode-list", wrap);
        list.id = "edit-mode-list";
        list.setAttribute("role", "menu");
        list.hidden = true;
        EDIT_MODES.forEach((m) => {
          const item = L.DomUtil.create("button", "", list);
          item.type = "button";
          item.setAttribute("role", "menuitemradio");
          item.setAttribute("data-edit-mode", m.key);
          item.innerHTML = editModeItemHtml(m);
        });
        L.DomEvent.disableClickPropagation(wrap);
        L.DomEvent.disableScrollPropagation(wrap);
        return wrap;
      }
    });
    map.addControl(new EditModeControl());

    map.createPane("trackPane").style.zIndex = 400;
    map.createPane("trackMarkerPane").style.zIndex = 410;
    map.createPane("wptPane").style.zIndex = 450;

    trackLayer = L.layerGroup().addTo(map);
    wptLayer = L.layerGroup().addTo(map);

    // Klik på kortet tilføjer et nyt trackpoint i slutningen af ruten —
    // MEDMINDRE waypointPlacementMode er slået til, hvor et klik i
    // stedet sætter et fritstående waypoint på det klikkede sted,
    // uafhængigt af selve rutens geometri (se btn-waypoint-mode).
    // VIGTIGT: nye, håndtegnede trackpoints får IKKE noget tidsstempel —
    // det ville ellers give en misvisende/umulig hastighed, da tiden
    // blot ville afspejle hvor hurtigt man klikkede rundt på kortet.
    map.on("click", (e) => {
      if (!state) return;

      // Klikket på "Rute-/Waypoint-tilstand"-knappen (en Leaflet-
      // kontrol oven på kortet) ser ud til at nå kortets eget
      // click-håndtag, SELVOM disableClickPropagation() er sat på
      // knappen — derfor dette eksplicitte, tilstandsbaserede
      // sikkerhedsnet i stedet: knappens egen klik-handler sætter
      // suppressNextMapClick, og her sluges det (kun) allerførste
      // kort-klik bagefter, uanset hvordan det er nået frem.
      if (suppressNextMapClick) {
        suppressNextMapClick = false;
        return;
      }

      if (editMode === "select") {
        setStatus(selectionHint());
        return;
      }
      if (editMode === "split") {
        setStatus(splitHint());
        return;
      }

      if (editMode === "waypoint") {
        // Samme lille menu som på et trackpoint (Indsæt waypoint),
        // bare uden "Slet punkt". Waypointet oprettes først, når dialogen gemmes.
        openFreeWaypointPopup(e.latlng);
        setStatus(t("Giv waypointet et navn. Klik et nyt sted for at sætte flere, eller vælg Rute-tilstand for at tegne videre på ruten."));
        return;
      }

      pushHistory();

      if (state.segments.length === 0) {
        state.segments.push(emptySegmentForNewPoints());
      }

      const currentSegment = state.segments[state.segments.length - 1];
      const newPt = {
        id: nextId(),
        lat: e.latlng.lat,
        lon: e.latlng.lng,
        ele: null,
        time: null // bevidst intet tidsstempel på håndtegnede punkter
      };

      newPt.node = createPointNode(currentSegment, newPt.lat, newPt.lon, newPt.ele, newPt.time);
      insertPointNode(currentSegment, newPt.node, currentSegment.length);
      currentSegment.push(newPt);

      markDirty();
      render();
      setStatus(t("Trackpoint tilføjet i slutningen af ruten"));
    });
  }

  // ---------- DOM & GPX parsing ----------
  function tagAll(root, tag) {
    if (!root) return [];
    return Array.from(root.getElementsByTagNameNS("*", tag));
  }

  function firstText(root, tag) {
    const els = tagAll(root, tag);
    return els.length ? els[0].textContent : null;
  }

  function parseLinks(root) {
    return tagAll(root, "link").map((linkEl) => ({
      node: linkEl,
      href: linkEl.getAttribute("href") || "",
      text: firstText(linkEl, "text") || "",
      type: firstText(linkEl, "type") || ""
    }));
  }

  // Rækkefølgen af et <wpt>'s børn i GPX 1.1. Et nyt <name> eller <desc>
  // skal stå før fx <link>, ellers er filen ikke gyldig GPX.
  const WPT_CHILD_ORDER = ["ele", "time", "magvar", "geoidheight", "name", "cmt", "desc", "src", "link",
    "sym", "type", "fix", "sat", "hdop", "vdop", "pdop", "ageofdgpsdata", "dgpsid", "extensions"];

  function setNodeText(parent, tag, text, ns) {
    let node = tagAll(parent, tag)[0];
    if (text) {
      if (!node) {
        node = parent.ownerDocument.createElementNS(ns, tag);
        const pos = (parent.localName === "wpt") ? WPT_CHILD_ORDER.indexOf(tag) : -1;
        const after = pos < 0 ? null : Array.from(parent.children).find((c) =>
          WPT_CHILD_ORDER.indexOf(c.localName) > pos);
        parent.insertBefore(node, after || null);
      }
      node.textContent = text;
    } else if (node) {
      node.remove();
    }
  }

  // Et segment er enten et <trkseg> med <trkpt> (spor) eller en <rte> med
  // <rtept> (rute). Nye punkter får samme type som segmentet, så filen
  // gemmes i det format, den blev uploadet i.
  function makeSegment(node, pointTag) {
    const seg = [];
    seg.node = node;
    seg.pointTag = pointTag;
    return seg;
  }

  // Segment til det første punkt, når ruten ikke har nogen punkter (ny rute,
  // eller alle punkter er slettet). Et tomt <trkseg> eller en tom <rte>, der
  // allerede findes i filen, genbruges, så en rute ikke skifter til <trk>.
  function emptySegmentForNewPoints() {
    const existing = tagAll(state.xml, "*").find((n) =>
      (n.localName === "trkseg" || n.localName === "rte") &&
      !Array.from(n.children).some((c) => c.localName === "trkpt" || c.localName === "rtept"));
    if (existing) {
      return makeSegment(existing, existing.localName === "rte" ? "rtept" : "trkpt");
    }
    const trkseg = state.xml.createElementNS(state.ns, "trkseg");
    let trk = tagAll(state.xml, "trk")[0];
    if (!trk) {
      trk = state.xml.createElementNS(state.ns, "trk");
      state.xml.documentElement.appendChild(trk);
    }
    trk.appendChild(trkseg);
    return makeSegment(trkseg, "trkpt");
  }

  // Indsætter et punkt på plads nr. index i segmentet. Sidst i segmentet
  // sættes det lige efter det hidtil sidste punkt (ikke efter fx <extensions>).
  function insertPointNode(seg, node, index) {
    if (index < seg.length) {
      seg.node.insertBefore(node, seg[index].node);
    } else if (seg.length > 0) {
      seg.node.insertBefore(node, seg[seg.length - 1].node.nextSibling);
    } else {
      seg.node.appendChild(node);
    }
  }

  function createPointNode(seg, lat, lon, ele, time) {
    const ns = state.ns;
    const pt = state.xml.createElementNS(ns, seg.pointTag || "trkpt");
    pt.setAttribute("lat", lat);
    pt.setAttribute("lon", lon);
    if (ele !== null && ele !== undefined && ele !== "") {
      const eleEl = state.xml.createElementNS(ns, "ele");
      eleEl.textContent = ele;
      pt.appendChild(eleEl);
    }
    if (time) {
      const tm = state.xml.createElementNS(ns, "time");
      tm.textContent = time;
      pt.appendChild(tm);
    }
    return pt;
  }

  const TAGS_AFTER_LINK = ["sym", "type", "fix", "sat", "hdop", "vdop", "pdop", "ageofdgpsdata", "dgpsid", "extensions"];

  function insertLinkIntoWptNode(wNode, linkNode) {
    for (const child of Array.from(wNode.children)) {
      const tagName = child.localName || child.tagName;
      if (TAGS_AFTER_LINK.includes(tagName)) {
        wNode.insertBefore(linkNode, child);
        return;
      }
    }
    wNode.appendChild(linkNode);
  }

  function createLinkNode(wNode, href, text, type) {
    const linkEl = state.xml.createElementNS(state.ns, "link");
    linkEl.setAttribute("href", href);
    if (text) {
      const textEl = state.xml.createElementNS(state.ns, "text");
      textEl.textContent = text;
      linkEl.appendChild(textEl);
    }
    if (type) {
      const typeEl = state.xml.createElementNS(state.ns, "type");
      typeEl.textContent = type;
      linkEl.appendChild(typeEl);
    }
    insertLinkIntoWptNode(wNode, linkEl);
    return { node: linkEl, href, text: text || "", type: type || "" };
  }

  function parseGPX(text) {
    const xml = new DOMParser().parseFromString(text, "application/xml");
    const err = xml.querySelector("parsererror");
    if (err) {
      console.error("GPX parser-fejl:", err.textContent);
      throw new Error(t("Kunne ikke fortolke GPX-filen. Se konsollen (F12) for detaljer."));
    }

    const ns = xml.documentElement.namespaceURI || "http://www.topografix.com/GPX/1/1";

    // Spor (<trkseg>/<trkpt>) og ruter (<rte>/<rtept>) læses begge som
    // segmenter, i den rækkefølge de står i filen.
    const segments = [];
    tagAll(xml, "*").filter((n) => n.localName === "trkseg" || n.localName === "rte").forEach((segEl) => {
      const pointTag = segEl.localName === "rte" ? "rtept" : "trkpt";
      const pts = makeSegment(segEl, pointTag);
      Array.from(segEl.children).filter((c) => c.localName === pointTag).forEach((ptEl) => {
        pts.push({
          id: nextId(),
          node: ptEl,
          lat: parseFloat(ptEl.getAttribute("lat")),
          lon: parseFloat(ptEl.getAttribute("lon")),
          ele: firstText(ptEl, "ele"),
          time: firstText(ptEl, "time")
        });
      });
      segments.push(pts);
    });

    const waypoints = tagAll(xml, "wpt").map((wEl) => ({
      id: nextId(),
      node: wEl,
      lat: parseFloat(wEl.getAttribute("lat")),
      lon: parseFloat(wEl.getAttribute("lon")),
      name: firstText(wEl, "name") || "",
      desc: firstText(wEl, "desc") || "",
      links: parseLinks(wEl)
    }));

    return { xml, ns, segments, waypoints };
  }

  // Findes der en <bounds> i <metadata>, rettes den til de nuværende
  // punkter og waypoints, så den ikke viser rutens gamle udstrækning.
  // Der tilføjes ingen <bounds>, hvis filen ikke havde en.
  function updateMetadataBounds(st) {
    const bounds = tagAll(st.xml, "bounds")[0];
    if (!bounds) return;
    const all = st.segments.flat().concat(st.waypoints)
      .filter((p) => Number.isFinite(p.lat) && Number.isFinite(p.lon));
    if (all.length === 0) {
      bounds.remove();
      return;
    }
    let minLat = Infinity, minLon = Infinity, maxLat = -Infinity, maxLon = -Infinity;
    for (const p of all) {
      if (p.lat < minLat) minLat = p.lat;
      if (p.lat > maxLat) maxLat = p.lat;
      if (p.lon < minLon) minLon = p.lon;
      if (p.lon > maxLon) maxLon = p.lon;
    }
    bounds.setAttribute("minlat", String(minLat));
    bounds.setAttribute("minlon", String(minLon));
    bounds.setAttribute("maxlat", String(maxLat));
    bounds.setAttribute("maxlon", String(maxLon));
  }

  // XML-erklæring øverst og på sin egen linje.
  function withXmlDeclaration(out) {
    if (!out.startsWith("<?xml")) return '<?xml version="1.0" encoding="UTF-8"?>\n' + out;
    return out.replace(/^(<\?xml[^>]*\?>)(?!\n)/, "$1\n");
  }

  function serializeGPX(st) {
    updateMetadataBounds(st);
    return withXmlDeclaration(new XMLSerializer().serializeToString(st.xml));
  }

  // Alle ændringer i filen spores her (også metadata).
  function markDirty() {
    geometryDirty = true;
    updateSaveButtonState();
    scheduleDraftSave();
  }

  // Kladde: ugemte ændringer gemmes løbende i browseren, så de kan
  // gendannes, hvis siden lukkes eller telefonen smider den ud af
  // hukommelsen. Kun én kladde; den slettes, når filen gemmes.
  let draftTimer = null;
  function scheduleDraftSave() {
    clearTimeout(draftTimer);
    draftTimer = setTimeout(saveDraft, 800);
  }

  function saveDraft() {
    if (!state || !geometryDirty) return;
    try {
      localStorage.setItem(DRAFT_KEY, JSON.stringify({
        name: currentFilename,
        time: Date.now(),
        xml: serializeGPX(state)
      }));
    } catch (e) {
      /* for stor eller lagring utilgængelig: ingen kladde */
    }
  }

  function clearDraft() {
    clearTimeout(draftTimer);
    try {
      localStorage.removeItem(DRAFT_KEY);
    } catch (e) {
      /* ikke kritisk */
    }
  }

  function readDraft() {
    try {
      const d = JSON.parse(localStorage.getItem(DRAFT_KEY) || "null");
      return d && typeof d.xml === "string" ? d : null;
    } catch (e) {
      return null;
    }
  }

  function markAllSaved() {
    geometryDirty = false;
    updateSaveButtonState();
    clearDraft();
  }

  // ---------- Fanens session ----------
  // Den åbne fil huskes i fanens sessionStorage (også uden ændringer), så
  // den er der igen efter Opdater og ved tilbage/frem i browseren. Lukkes
  // fanen, glemmes den (ugemte ændringer ligger stadig i kladden).
  // Filens handle (Chrome/Edge) kan ikke stå i sessionStorage og gemmes i
  // IndexedDB under fanens id, så Gem stadig kan skrive oven i filen.
  const HANDLE_DB = "gpxed";
  const HANDLE_STORE = "handles";

  function tabId() {
    try {
      let id = sessionStorage.getItem("gpxed-tab");
      if (!id) {
        id = Date.now().toString(36) + Math.random().toString(36).slice(2);
        sessionStorage.setItem("gpxed-tab", id);
      }
      return id;
    } catch (e) {
      return null;
    }
  }

  function handleDb() {
    return new Promise((resolve, reject) => {
      if (!window.indexedDB) return reject(new Error("no indexedDB"));
      const req = indexedDB.open(HANDLE_DB, 1);
      req.onupgradeneeded = () => req.result.createObjectStore(HANDLE_STORE);
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }

  // Gemmer (eller fjerner, handle = null) fanens handle. Handles fra
  // faner, der ikke er brugt i en uge, ryddes væk.
  async function storeTabHandle(handle) {
    const id = tabId();
    if (!id) return;
    try {
      const db = await handleDb();
      const tx = db.transaction(HANDLE_STORE, "readwrite");
      const store = tx.objectStore(HANDLE_STORE);
      if (handle) store.put({ handle, time: Date.now() }, id);
      else store.delete(id);
      const old = Date.now() - 7 * 24 * 3600 * 1000;
      store.openCursor().onsuccess = (e) => {
        const c = e.target.result;
        if (!c) return;
        if (c.key !== id && (!c.value || c.value.time < old)) c.delete();
        c.continue();
      };
      tx.oncomplete = () => db.close();
    } catch (e) {
      /* ikke kritisk: Gem spørger så efter et filnavn */
    }
  }

  async function readTabHandle() {
    const id = tabId();
    if (!id) return null;
    try {
      const db = await handleDb();
      return await new Promise((resolve) => {
        const req = db.transaction(HANDLE_STORE).objectStore(HANDLE_STORE).get(id);
        req.onsuccess = () => { db.close(); resolve(req.result ? req.result.handle : null); };
        req.onerror = () => { db.close(); resolve(null); };
      });
    } catch (e) {
      return null;
    }
  }

  // Er der intet at huske (en tom, ny rute), fjernes sessionen.
  function saveSession() {
    try {
      if (!state || (!currentFilename && countPoints() === 0 && state.waypoints.length === 0 && !geometryDirty)) {
        sessionStorage.removeItem(SESSION_KEY);
        return;
      }
      const c = map ? map.getCenter() : null;
      sessionStorage.setItem(SESSION_KEY, JSON.stringify({
        name: currentFilename,
        xml: serializeGPX(state),
        dirty: geometryDirty,
        everSaved,
        // Appens handle er et almindeligt objekt ({ native, path }).
        nativeHandle: fileHandle && fileHandle.native ? fileHandle : null,
        view: c ? { lat: c.lat, lng: c.lng, zoom: map.getZoom() } : null
      }));
    } catch (e) {
      /* for stor eller lagring utilgængelig: filen skal åbnes igen */
    }
  }

  function readSession() {
    try {
      const d = JSON.parse(sessionStorage.getItem(SESSION_KEY) || "null");
      return d && typeof d.xml === "string" ? d : null;
    } catch (e) {
      return null;
    }
  }

  // Åbner fanens fil igen. Returnerer true, hvis det lykkedes.
  async function restoreSession() {
    const sess = readSession();
    if (!sess) return false;
    let parsed;
    try {
      parsed = parseGPX(sess.xml);
    } catch (e) {
      try { sessionStorage.removeItem(SESSION_KEY); } catch (e2) { /* */ }
      return false;
    }
    loadState(parsed, sess.name || null);
    everSaved = !!sess.everSaved;
    fileHandle = sess.nativeHandle || (await readTabHandle());
    if (sess.dirty) markDirty();
    else updateSaveButtonState();
    if (sess.view) {
      map.setView([sess.view.lat, sess.view.lng], sess.view.zoom, { animate: false });
    }
    updateTitleLabel();
    setStatus(sess.name
      ? t("{name} er åbnet igen", { name: sess.name })
      : t("Ruten er åbnet igen"));
    return true;
  }

  function isAnyDirty() {
    return geometryDirty;
  }

  function updateSaveButtonState() {
    const btn = el("btn-save-server");
    btn.disabled = !state;
    btn.classList.toggle("save-dirty", geometryDirty);
    // Grøn ("gemt") giver kun mening for en fil, der findes på enheden.
    btn.classList.toggle("save-clean", !geometryDirty && everSaved);
    btn.title = geometryDirty
      ? t("Der er ugemte ændringer (Ctrl+S)")
      : (everSaved ? t("Filen er gemt") : t("Filen er ikke gemt endnu"));
  }

  // ---------- Rendering ----------
  function render() {
    trackLayer.clearLayers();
    wptLayer.clearLayers();
    wptMarkers = {};

    const allLatLngs = [];

    const selecting = editMode === "select";
    const splitting = editMode === "split";
    const selected = selectedIdSet();

    const trackIcon = L.divIcon({
      className: "touch-marker",
      html: '<div class="dot-track"></div>',
      iconSize: [40, 40],
      iconAnchor: [20, 20]
    });
    const selectedIcon = L.divIcon({
      className: "touch-marker",
      html: '<div class="dot-track dot-selected"></div>',
      iconSize: [40, 40],
      iconAnchor: [20, 20]
    });
    const splitIcon = L.divIcon({
      className: "touch-marker",
      html: '<div class="dot-track dot-split"></div>',
      iconSize: [40, 40],
      iconAnchor: [20, 20]
    });

    // Flere etaper (<trk>/<rte>) i filen: prikkerne får etapens farve
    // (uden for opdel-tilstand), som i MitSpors gruppe-visning.
    const stageOf = fileStageIndex();
    const stageIcons = {};
    const stageIcon = (stage) => stageIcons[stage] || (stageIcons[stage] = L.divIcon({
      className: "touch-marker",
      html: `<div class="dot-track" style="background-color:${stageColor(stage)}"></div>`,
      iconSize: [40, 40],
      iconAnchor: [20, 20]
    }));

    state.segments.forEach((seg) => {
      const latlngs = seg.map((p) => [p.lat, p.lon]);
      const segStage = stageOf ? stageOf(seg) : -1;
      const pointIcon = segStage >= 0 && !splitting ? stageIcon(segStage) : trackIcon;
      allLatLngs.push(...latlngs);
      if (latlngs.length > 1) {
        // I opdel-tilstand tegnes etaperne i hver sin farve (længere nede).
        // Flere etaper i filen: hver etape i sin farve.
        if (!splitting) {
          const color = segStage >= 0 ? stageColor(segStage) : "#2563eb";
          L.polyline(latlngs, { color, weight: 3, opacity: 0.8, pane: "trackPane" }).addTo(trackLayer);
        }
        // Den markerede strækning tegnes oven på, i grøn (orange er waypoints).
        selectedRuns(seg, selected).forEach((run) => {
          L.polyline(run, { color: "#16a34a", weight: 6, opacity: 0.9, pane: "trackPane", interactive: false }).addTo(trackLayer);
        });
        L.polyline(latlngs, { weight: 16, opacity: 0, interactive: true, pane: "trackPane" })
          .addTo(trackLayer)
          .on("click", (e) => {
            L.DomEvent.stopPropagation(e);
            // I markerings- og opdel-tilstand indsætter et klik på linjen ikke et punkt.
            if (selecting || splitting) {
              setStatus(selecting ? selectionHint() : splitHint());
              return;
            }
            insertTrackpointOnSegment(seg, e.layerPoint);
          });
      }

      seg.forEach((p) => {
        // I markerings- og opdel-tilstand kan punkterne ikke trækkes; et
        // tryk markerer eller sætter/fjerner et delepunkt.
        const marker = L.marker([p.lat, p.lon], {
          icon: splitting && splitCuts.has(p.id) ? splitIcon : (selected.has(p.id) ? selectedIcon : pointIcon),
          draggable: !selecting && !splitting,
          pane: "trackMarkerPane"
        }).addTo(trackLayer);

        // Dobbeltklik viser info om punktet. I markerings- og opdel-tilstand
        // tegnes punkterne forfra efter hvert klik, så dér genkendes to klik
        // på samme punkt i pointClick() i stedet.
        if (selecting) {
          marker.on("click", () => pointClick(p.id, () => selectPointUndoable(p.id)));
          return;
        }
        if (splitting) {
          marker.on("click", () => pointClick(p.id, () => toggleSplitCutUndoable(p.id)));
          return;
        }
        marker.on("dblclick", (e) => {
          L.DomEvent.stop(e);
          openPointInfo(p.id);
        });

        marker.bindPopup(trackpointPopupHtml(p.id), { className: "gpx-popup" });
        marker.on("popupopen", () => bindTrackpointPopupEvents(p.id));

        marker.on("dragstart", () => {
          map.dragging.disable();
        });

        marker.on("dragend", () => {
          map.dragging.enable();
          const newLatLng = marker.getLatLng();

          const TAP_THRESHOLD_PX = 4;
          const fromPx = map.latLngToContainerPoint([p.lat, p.lon]);
          const toPx = map.latLngToContainerPoint(newLatLng);

          if (fromPx.distanceTo(toPx) < TAP_THRESHOLD_PX) {
            marker.setLatLng([p.lat, p.lon]);
            marker.openPopup();
            return;
          }

          p.lat = newLatLng.lat;
          p.lon = newLatLng.lng;

          pushHistory();
          p.node.setAttribute("lat", p.lat);
          p.node.setAttribute("lon", p.lon);

          markDirty();
          render();
          setStatus(t("Trackpoint flyttet"));
        });
      });
    });

    const wptIcon = L.divIcon({
      className: "touch-marker",
      html: '<div class="dot-wpt"></div>',
      iconSize: [40, 40],
      iconAnchor: [20, 20]
    });

    const wptImgIcon = L.divIcon({
      className: "touch-marker",
      html: '<div class="dot-wpt-img"></div>',
      iconSize: [40, 40],
      iconAnchor: [20, 20]
    });

    state.waypoints.forEach((w) => {
      allLatLngs.push([w.lat, w.lon]);
      const hasImage = !!(w.links && w.links.length);
      const marker = L.marker([w.lat, w.lon], {
        icon: hasImage ? wptImgIcon : wptIcon,
        draggable: true,
        pane: "wptPane"
      }).addTo(wptLayer);

      // Klik på et eksisterende waypoint åbner den relevante dialog
      // direkte — lilla prik (har billeder) åbner billed-dialogen,
      // orange prik (kun tekst) åbner tekst-dialogen. Ingen
      // mellemliggende Leaflet-popup længere.
      const openWaypointDialog = () => {
        if (hasImage) {
          openEditImagesDialogForExistingWaypoint(w.id);
        } else {
          openEditWaypointTextDialog(w.id);
        }
      };
      marker.on("click", openWaypointDialog);

      // Waypoints kan trækkes til en ny plads, ligesom trackpoints —
      // uanset om de er sat på et trackpoint eller (i waypoint-tilstand)
      // et vilkårligt sted på kortet. Et lille træk (under tærsklen) tæller
      // som et klik: waypointet springer tilbage, og dialogen åbnes, fordi
      // Leaflet ikke sender et klik, når markøren har været trukket.
      marker.on("dragstart", () => {
        map.dragging.disable();
      });

      marker.on("dragend", () => {
        map.dragging.enable();
        const newLatLng = marker.getLatLng();

        const TAP_THRESHOLD_PX = 4;
        const fromPx = map.latLngToContainerPoint([w.lat, w.lon]);
        const toPx = map.latLngToContainerPoint(newLatLng);

        if (fromPx.distanceTo(toPx) < TAP_THRESHOLD_PX) {
          marker.setLatLng([w.lat, w.lon]);
          openWaypointDialog();
          return;
        }

        w.lat = newLatLng.lat;
        w.lon = newLatLng.lng;

        pushHistory();
        w.node.setAttribute("lat", w.lat);
        w.node.setAttribute("lon", w.lon);

        markDirty();
        render();
        setStatus(t("Waypoint flyttet"));
      });

      wptMarkers[w.id] = marker;
    });

    if (allLatLngs.length && !render._hasFitBounds) {
      map.fitBounds(allLatLngs, { padding: [30, 30] });
      render._hasFitBounds = true;
    }

    if (splitting) {
      splitStages().forEach((stage, i) => {
        stageRuns(stage).forEach((run) => {
          L.polyline(run, { color: stageColor(i), weight: 5, opacity: 0.9, pane: "trackPane", interactive: false }).addTo(trackLayer);
        });
      });
    }

    updateSelectionBar();
    updateSplitBar();
  }

  // ---------- Markering ----------
  // Tilstandene i tilstandsvælgeren på kortet.
  const EDIT_MODES = [
    // label og hint oversættes, når de vises (editModeItemHtml()).
    { key: "route", icon: "🔵", label: "Rute-tilstand", hint: "Klik tegner ruten" },
    { key: "waypoint", icon: "📍", label: "Waypoint-tilstand", hint: "Klik sætter et waypoint" },
    { key: "select", icon: "🟢", label: "Markerings-tilstand", hint: "Tryk på to punkter" },
    { key: "split", icon: "✂️", label: "Opdel-tilstand", hint: "Del ruten i etaper" }
  ];

  function editModeItemHtml(m) {
    return `<span aria-hidden="true">${m.icon}</span> <span><strong>${escapeHtml(t(m.label))}</strong><small>${escapeHtml(t(m.hint))}</small></span>`;
  }

  // Alle punkter i filens rækkefølge, med segmentets nummer.
  function flatPoints() {
    const out = [];
    state.segments.forEach((seg, segIndex) => {
      seg.forEach((p) => out.push({ p, segIndex }));
    });
    return out;
  }

  // De markerede punkter i rækkefølge (også når det sidste punkt ligger før
  // det første). Kun første punkt valgt = det ene punkt.
  function selectedPoints() {
    if (!state || !selection.a) return [];
    const flat = flatPoints();
    const ia = flat.findIndex((x) => x.p.id === selection.a);
    const ib = selection.b ? flat.findIndex((x) => x.p.id === selection.b) : ia;
    if (ia === -1 || ib === -1) return [];
    return flat.slice(Math.min(ia, ib), Math.max(ia, ib) + 1);
  }

  function selectedIdSet() {
    return new Set(selectedPoints().map((x) => x.p.id));
  }

  // Sammenhængende stykker af segmentet, der er markeret (til den grønne linje).
  function selectedRuns(seg, selected) {
    const runs = [];
    let run = [];
    seg.forEach((p) => {
      if (selected.has(p.id)) {
        run.push([p.lat, p.lon]);
      } else {
        if (run.length > 1) runs.push(run);
        run = [];
      }
    });
    if (run.length > 1) runs.push(run);
    return runs;
  }

  function selectionHint() {
    if (!selection.a) return t("Markerings-tilstand: tryk på det første punkt af strækningen.");
    if (!selection.b) return t("Tryk på det sidste punkt af strækningen.");
    return t("Strækningen er markeret. Tryk på et nyt punkt for at begynde en ny markering.");
  }

  function selectPoint(id) {
    if (!selection.a || selection.b) {
      selection = { a: id, b: null };
    } else if (id === selection.a) {
      selection = { a: null, b: null }; // samme punkt igen: fortryd det første tryk
    } else {
      selection.b = id;
    }
    render._hasFitBounds = true;
    render();
    setStatus(selectionHint());
  }

  // Afstand langs ruten (m) for punkterne i rækkefølge. Der regnes ikke
  // afstand mellem to segmenter, som i linjen under værktøjslinjen.
  function selectionDistances(pts) {
    const cum = [0];
    for (let i = 1; i < pts.length; i++) {
      const same = pts[i].segIndex === pts[i - 1].segIndex;
      cum.push(cum[i - 1] + (same ? map.distance([pts[i - 1].p.lat, pts[i - 1].p.lon], [pts[i].p.lat, pts[i].p.lon]) : 0));
    }
    return cum;
  }

  function formatKm(meters) {
    return fmtNum(meters / 1000, 2) + " km";
  }

  function updateSelectionBar() {
    const bar = el("selection-bar");
    const pts = editMode === "select" && selection.b ? selectedPoints() : [];
    bar.hidden = pts.length === 0;
    if (bar.hidden) return;
    const cum = selectionDistances(pts);
    el("selection-summary").textContent = t("{n} punkter", { n: fmtNum(pts.length, 0) }) + " · " + formatKm(cum[cum.length - 1]);
    el("btn-selection-save").disabled = pts.length < 2;
  }

  // "Slet" i markeringsbjælken: fjerner de markerede punkter fra ruten (fx en
  // biltur til sidst, eller en omvej). Ét trin i Fortryd; intet gemmes, før
  // der trykkes Gem. Waypoints røres ikke. Ruten skal have mindst 2 punkter tilbage.
  function deleteSelection() {
    const pts = editMode === "select" && selection.b ? selectedPoints() : [];
    if (pts.length === 0) return;
    if (countPoints() - pts.length < 2) {
      window.alert(t("Ruten skal have mindst to punkter tilbage. Markér en mindre strækning."));
      return;
    }
    const cum = selectionDistances(pts);
    const antal = fmtNum(pts.length, 0);
    if (!window.confirm(t("Slet de {n} markerede punkter ({km})?", { n: antal, km: formatKm(cum[cum.length - 1]) }) + "\n\n" + t("Du kan fortryde med Fortryd, og intet gemmes, før du trykker Gem."))) return;

    pushHistory();
    const ids = new Set(pts.map((x) => x.p.id));
    state.segments.forEach((seg) => {
      for (let i = seg.length - 1; i >= 0; i--) {
        if (ids.has(seg[i].id)) {
          seg[i].node.remove();
          seg.splice(i, 1);
        }
      }
      // Et spor-segment uden punkter fjernes helt fra filen.
      if (seg.length === 0 && seg.node && seg.node.localName === "trkseg") seg.node.remove();
    });
    state.segments = state.segments.filter((seg) => seg.length > 0);
    selection = { a: null, b: null };
    markDirty();
    render._hasFitBounds = true;
    render();
    updateSelectionBar();
    setStatus(t("{n} punkter slettet. Tryk Gem for at gemme ændringen.", { n: antal }));
  }

  // ---- Statistik for markeringen ----
  // Samme regler som MitSpors rutevisning: et stykke er "i bevægelse"
  // ved mindst 0,5 m/s, og maks. hastighed måles over mindst 5 sekunder.
  const MOVING_MIN_SPEED = 0.5;
  const SPEED_WINDOW_SECONDS = 5;

  function formatDuration(seconds) {
    seconds = Math.round(seconds);
    const h = Math.floor(seconds / 3600);
    const m = Math.floor((seconds % 3600) / 60);
    const sec = seconds % 60;
    return (h > 0 ? h + t("t") + " " : "") + m + "m " + sec + "s";
  }

  function formatSpeed(mps) {
    return fmtNum(mps * 3.6, 1) + " " + t("km/t");
  }

  // Tal fra et felt i punktets <extensions> (fx puls), eller null.
  function extensionNumber(node, names) {
    for (const name of names) {
      const elx = node.getElementsByTagNameNS("*", name)[0];
      if (elx) {
        const v = parseFloat(elx.textContent);
        if (Number.isFinite(v)) return v;
      }
    }
    return null;
  }

  function selectionStats(pts) {
    const cum = selectionDistances(pts);
    const rows = [
      [t("Punkter"), fmtNum(pts.length, 0)],
      [t("Afstand"), formatKm(cum[cum.length - 1])]
    ];

    // Tid og hastighed
    const times = pts.map((x) => {
      const t = x.p.time ? Date.parse(x.p.time) : NaN;
      return Number.isNaN(t) ? null : t / 1000;
    });
    const withTime = times.map((t, i) => (t === null ? -1 : i)).filter((i) => i >= 0);
    if (withTime.length >= 2) {
      const first = withTime[0], last = withTime[withTime.length - 1];
      const total = times[last] - times[first];
      const dist = cum[last] - cum[first];
      let movingTime = 0, movingDist = 0, maxSpeed = null, ws = 0; // ws: vinduets start i withTime
      for (let k = 1; k < withTime.length; k++) {
        const i = withTime[k], j = withTime[k - 1];
        if (pts[i].segIndex === pts[j].segIndex) {
          const dt = times[i] - times[j];
          const d = cum[i] - cum[j];
          if (dt > 0 && d / dt >= MOVING_MIN_SPEED) {
            movingTime += dt;
            movingDist += d;
          }
        }
        // Udglattet hastighed over mindst SPEED_WINDOW_SECONDS bagud.
        while (ws < k - 1 && times[i] - times[withTime[ws + 1]] >= SPEED_WINDOW_SECONDS) ws++;
        const wdt = times[i] - times[withTime[ws]];
        if (wdt >= SPEED_WINDOW_SECONDS) {
          const w = (cum[i] - cum[withTime[ws]]) / wdt;
          if (maxSpeed === null || w > maxSpeed) maxSpeed = w;
        }
      }
      if (total > 0) {
        rows.push([t("Tid"), formatDuration(total)]);
        rows.push([t("Tid i bevægelse"), formatDuration(movingTime)]);
        rows.push([t("Gennemsnit"), formatSpeed(dist / total)]);
        rows.push([t("Gns. i bevægelse"), movingTime > 0 ? formatSpeed(movingDist / movingTime) : "–"]);
        if (maxSpeed !== null) rows.push([t("Maks. hastighed"), formatSpeed(maxSpeed)]);
      }
    }

    // Højde (som "Rediger højdedata": kun mellem nabopunkter med højde i samme segment)
    let minEle = null, maxEle = null, gain = 0, loss = 0, prev = null, prevSeg = null;
    pts.forEach((x) => {
      const e = x.p.ele === null || x.p.ele === "" ? NaN : parseFloat(x.p.ele);
      if (Number.isNaN(e)) {
        prev = null;
        return;
      }
      minEle = minEle === null ? e : Math.min(minEle, e);
      maxEle = maxEle === null ? e : Math.max(maxEle, e);
      if (prev !== null && prevSeg === x.segIndex) {
        if (e > prev) gain += e - prev;
        else loss += prev - e;
      }
      prev = e;
      prevSeg = x.segIndex;
    });
    if (minEle !== null) {
      const m = (v) => fmtNum(Math.round(v), 0) + " m";
      rows.push([t("Laveste punkt"), m(minEle)]);
      rows.push([t("Højeste punkt"), m(maxEle)]);
      rows.push([t("Stigning i alt"), m(gain)]);
      rows.push([t("Fald i alt"), m(loss)]);
    }

    // Puls, kadence og watt: gennemsnit og maksimum
    [
      ["Puls", ["hr", "heartrate"], "slag/min"],
      ["Kadence", ["cad", "cadence"], "o/min"],
      ["Watt", ["power"], "W"]
    ].forEach(([label, names, unit]) => {
      const vals = pts.map((x) => extensionNumber(x.p.node, names)).filter((v) => v !== null);
      if (!vals.length) return;
      const avg = vals.reduce((a, b) => a + b, 0) / vals.length;
      rows.push([t("{felt}, gns.", { felt: t(label) }), Math.round(avg) + " " + t(unit)]);
      rows.push([t("{felt}, maks.", { felt: t(label) }), Math.round(Math.max(...vals)) + " " + t(unit)]);
    });

    return rows;
  }

  function openSelectionStats() {
    const pts = selectedPoints();
    if (pts.length < 2) return;
    const dl = el("selection-stats");
    dl.innerHTML = "";
    selectionStats(pts).forEach(([k, v]) => {
      const dt = document.createElement("dt");
      dt.textContent = k;
      const dd = document.createElement("dd");
      dd.textContent = v;
      dl.appendChild(dt);
      dl.appendChild(dd);
    });
    el("selection-stats-dialog").showModal();
  }

  // ---------- Info om ét punkt (dobbeltklik) ----------
  function pointTime(x) {
    const t = x.p.time ? Date.parse(x.p.time) : NaN;
    return Number.isNaN(t) ? null : t / 1000;
  }

  // Hastigheden ved punktet i: over mindst SPEED_WINDOW_SECONDS bagud i samme
  // segment (som maks. hastighed i markeringens statistik), ellers fremad.
  function pointSpeed(flat, cum, i) {
    const ti = pointTime(flat[i]);
    if (ti === null) return null;
    const seg = flat[i].segIndex;
    for (const dir of [-1, 1]) {
      for (let j = i + dir; j >= 0 && j < flat.length && flat[j].segIndex === seg; j += dir) {
        const tj = pointTime(flat[j]);
        if (tj === null) continue;
        const dt = Math.abs(ti - tj);
        if (dt >= SPEED_WINDOW_SECONDS) return Math.abs(cum[i] - cum[j]) / dt;
      }
    }
    return null;
  }

  function pointInfo(id) {
    const flat = flatPoints();
    const i = flat.findIndex((x) => x.p.id === id);
    if (i === -1) return [];
    const x = flat[i];
    const cum = selectionDistances(flat);
    const rows = [[t("Punkt"), t("{a} af {b}", { a: fmtNum(i + 1, 0), b: fmtNum(flat.length, 0) })]];
    const segCount = state.segments.filter((seg) => seg.length).length;
    if (segCount > 1) {
      const segNo = state.segments.slice(0, x.segIndex + 1).filter((seg) => seg.length).length;
      rows.push([t("Segment"), t("{a} af {b}", { a: segNo, b: segCount })]);
    }
    rows.push([t("Afstand fra start"), formatKm(cum[i])]);
    rows.push([t("Afstand til slut"), formatKm(cum[cum.length - 1] - cum[i])]);

    const ele = x.p.ele === null || x.p.ele === "" ? NaN : parseFloat(x.p.ele);
    if (!Number.isNaN(ele)) rows.push([t("Højde"), fmtNum(Math.round(ele), 0) + " m"]);

    const tt = pointTime(x);
    if (tt !== null) {
      rows.push([t("Tidspunkt"), new Date(tt * 1000).toLocaleString(loc(), { dateStyle: "short", timeStyle: "medium" })]);
      const first = flat.find((y) => pointTime(y) !== null);
      if (first && first !== x) rows.push([t("Tid fra start"), formatDuration(tt - pointTime(first))]);
      const speed = pointSpeed(flat, cum, i);
      if (speed !== null) rows.push([t("Hastighed"), formatSpeed(speed)]);
    }

    [
      ["Puls", ["hr", "heartrate"], "slag/min"],
      ["Kadence", ["cad", "cadence"], "o/min"],
      ["Watt", ["power"], "W"]
    ].forEach(([label, names, unit]) => {
      const v = extensionNumber(x.p.node, names);
      if (v !== null) rows.push([t(label), Math.round(v) + " " + t(unit)]);
    });

    rows.push([t("Koordinater"), `${x.p.lat.toFixed(6)}, ${x.p.lon.toFixed(6)}`]);
    return rows;
  }

  // Klik på et punkt i markerings- og opdel-tilstand. Kommer et klik mere på
  // samme punkt inden for DOUBLE_CLICK_MS, er det et dobbeltklik: det første
  // klik fortrydes, og info om punktet vises. apply() udfører klikket og
  // svarer med en funktion, der fortryder det.
  const DOUBLE_CLICK_MS = 400;
  let lastPointClick = null;

  function pointClick(id, apply) {
    const now = Date.now();
    if (lastPointClick && lastPointClick.id === id && now - lastPointClick.time < DOUBLE_CLICK_MS) {
      lastPointClick.undo();
      lastPointClick = null;
      openPointInfo(id);
      return;
    }
    lastPointClick = { id, time: now, undo: apply() };
  }

  function selectPointUndoable(id) {
    const before = Object.assign({}, selection);
    selectPoint(id);
    return () => {
      selection = before;
      render._hasFitBounds = true;
      render();
      setStatus(selectionHint());
    };
  }

  function toggleSplitCutUndoable(id) {
    const cuts = new Map(splitCuts), undo = splitUndo.slice(), redo = splitRedo.slice();
    toggleSplitCut(id);
    return () => {
      splitCuts = cuts;
      splitUndo = undo;
      splitRedo = redo;
      updateUndoRedoButtons();
      render._hasFitBounds = true;
      render();
      setStatus(splitHint());
    };
  }

  function openPointInfo(id) {
    const rows = pointInfo(id);
    if (!rows.length) return;
    map.closePopup();
    const dl = el("point-info");
    dl.innerHTML = "";
    rows.forEach(([k, v]) => {
      const dt = document.createElement("dt");
      dt.textContent = k;
      const dd = document.createElement("dd");
      dd.textContent = v;
      dl.appendChild(dt);
      dl.appendChild(dd);
    });
    el("point-info-dialog").showModal();
  }

  // Titlen til nye filer: filens <metadata><name>, ellers filnavnet.
  function currentRouteTitle() {
    return docTitle() || (currentFilename || "").replace(/\.gpx$/i, "") || t("Ny rute");
  }

  function openSaveSelectionDialog() {
    const pts = selectedPoints();
    if (pts.length < 2) return;
    el("save-selection-errors").hidden = true;
    el("btn-save-selection").disabled = false;
    el("save-selection-title").value = currentRouteTitle() + " " + t("(udsnit)");
    el("save-selection-text").textContent =
      t("{n} punkter gemmes i en ny GPX-fil. Den fil, du redigerer, ændres ikke.", { n: fmtNum(pts.length, 0) });
    el("save-selection-dialog").showModal();
  }

  // En ny GPX-fil med de markerede punkter. Filens øvrige indhold (navnerum,
  // extensions på punkterne) beholdes; waypoints, metadata og andre spor
  // kommer ikke med. Punkter fra en <rte> bliver til <trkpt>.
  function selectionGpx(pts, title) {
    return partGpx(pts, title, [], false);
  }

  // En ny GPX-fil med punkterne pts (fra flatPoints()) og waypoints wpts.
  // keepRte: punkter fra en <rte> bliver i en <rte> (ellers <trkpt>).
  function partGpx(pts, title, wpts, keepRte) {
    const doc = state.xml.cloneNode(true);
    const root = doc.documentElement;
    const ns = state.ns;
    Array.from(root.children)
      .filter((c) => ["metadata", "wpt", "rte", "trk"].includes(c.localName))
      .forEach((c) => c.remove());
    // <extensions> på rodniveau skal stå sidst i filen; rækkefølgen er wpt, rte, trk.
    const rootExt = Array.from(root.children).find((c) => c.localName === "extensions") || null;

    wpts.forEach((w) => {
      const node = doc.importNode(w.node, true);
      root.insertBefore(node, rootExt);
    });

    function named(tag) {
      const node = doc.createElementNS(ns, tag);
      const name = doc.createElementNS(ns, "name");
      name.textContent = title;
      node.appendChild(name);
      return node;
    }
    let trk = null;
    let seg = null, segIndex = null, pointTag = "trkpt";
    pts.forEach((x) => {
      if (seg === null || x.segIndex !== segIndex) {
        segIndex = x.segIndex;
        if (keepRte && x.p.node.parentNode && x.p.node.parentNode.localName === "rte") {
          seg = named("rte");
          pointTag = "rtept";
          root.insertBefore(seg, trk || rootExt);
        } else {
          if (!trk) {
            trk = named("trk");
            root.insertBefore(trk, rootExt);
          }
          seg = doc.createElementNS(ns, "trkseg");
          pointTag = "trkpt";
          trk.appendChild(seg);
        }
      }
      const pt = doc.createElementNS(ns, pointTag);
      Array.from(x.p.node.attributes).forEach((a) => pt.setAttribute(a.name, a.value));
      Array.from(x.p.node.childNodes).forEach((c) => pt.appendChild(doc.importNode(c, true)));
      seg.appendChild(pt);
    });

    return withXmlDeclaration(new XMLSerializer().serializeToString(doc));
  }

  async function saveSelectionAsRoute() {
    const pts = selectedPoints();
    const title = el("save-selection-title").value.trim();
    const errors = el("save-selection-errors");
    errors.hidden = true;
    if (title.length < 1) {
      errors.textContent = t("Skriv en titel.");
      errors.hidden = false;
      return;
    }
    const btn = el("btn-save-selection");
    btn.disabled = true;
    try {
      const result = await GpxFile.saveAs(selectionGpx(pts, title), title);
      if (!result) {
        btn.disabled = false;
        return; // fortrudt
      }
      el("save-selection-dialog").close();
      setStatus(result.message || t("Udsnittet er gemt som \"{name}\"", { name: result.name }));
    } catch (e) {
      errors.textContent = t("Filen kunne ikke gemmes: {fejl}", { fejl: e.message || e });
      errors.hidden = false;
      btn.disabled = false;
    }
  }

  // ---------- Opdel-tilstand ----------
  // Ruten deles i etaper ved delepunkter. "Gem etaperne" gemmer hver etape
  // som sin egen GPX-fil; den åbne fil ændres ikke.
  // Ingen grøn (markeringen) og ingen orange/lilla (waypoints).
  const STAGE_COLORS = ["#2563eb", "#dc2626", "#0891b2", "#db2777", "#1e293b", "#92400e", "#7c3aed", "#0f766e"];

  function stageColor(i) {
    return STAGE_COLORS[i % STAGE_COLORS.length];
  }

  // Filens etaper: hvert <trk> og hver <rte> med punkter er én etape.
  // Har filen mindst to, returneres en funktion segment -> etapens nummer
  // (0, 1, ...); ellers null (alt tegnes i den almindelige blå).
  function fileStageIndex() {
    const tops = fileStageTops();
    if (tops.length < 2) return null;
    return (seg) => tops.indexOf(segmentTop(seg));
  }

  // Segmentets etape-element: <rte> selv, eller det <trk>, et <trkseg> ligger i.
  function segmentTop(seg) {
    if (!seg || !seg.node) return null;
    return seg.node.localName === "rte" ? seg.node : seg.node.parentNode;
  }

  // Filens etaper (<trk>/<rte> med punkter) i filens rækkefølge.
  function fileStageTops() {
    const tops = [];
    state.segments.forEach((seg) => {
      if (!seg.length) return;
      const top = segmentTop(seg);
      if (top && !tops.includes(top)) tops.push(top);
    });
    return tops;
  }

  // Ligger punktet først eller sidst i en etape, der kan samles med etapen
  // før/efter? Giver { prev, next }: etapens nummer at samle med, eller -1.
  function stageEdgesOfPoint(pointId) {
    const out = { prev: -1, next: -1 };
    const tops = fileStageTops();
    if (tops.length < 2) return out;
    const seg = state.segments.find((sg) => sg.some((p) => p.id === pointId));
    const k = tops.indexOf(segmentTop(seg));
    if (k < 0) return out;
    const stageSegs = state.segments.filter((sg) => sg.length && segmentTop(sg) === tops[k]);
    const first = stageSegs[0][0];
    const lastSeg = stageSegs[stageSegs.length - 1];
    const last = lastSeg[lastSeg.length - 1];
    if (first.id === pointId && k > 0) out.prev = k - 1;
    if (last.id === pointId && k < tops.length - 1) out.next = k;
    return out;
  }

  // Samler etape nr. k+1 ind i etape nr. k i XML'en: punkterne lægges i
  // forlængelse af etape k's sidste segment (én sammenhængende streg),
  // eventuelle flere segmenter flyttes med, og det tomme element fjernes.
  // Etape k beholder sit navn og sin beskrivelse. Et <trk> og en <rte>
  // kan ikke samles. Returnerer true, hvis etaperne blev samlet.
  function mergeStageNodes(prevTop, nextTop) {
    if (prevTop.localName !== nextTop.localName) return false;
    const isRte = prevTop.localName === "rte";
    const pointTag = isRte ? "rtept" : "trkpt";
    const kids = (n, tag) => Array.from(n.children).filter((c) => c.localName === tag);
    const prevSegs = isRte ? [prevTop] : kids(prevTop, "trkseg").filter((sg) => kids(sg, pointTag).length);
    const nextSegs = isRte ? [nextTop] : kids(nextTop, "trkseg").filter((sg) => kids(sg, pointTag).length);
    const target = prevSegs[prevSegs.length - 1];
    const [firstNext, ...restNext] = nextSegs;
    const moving = kids(firstNext, pointTag);
    const lastPt = kids(target, pointTag).pop();

    // Står delepunktet i begge etaper (som når editoren deler "ved" et
    // punkt), tages det kun med én gang.
    const same = (a, b) => a && b &&
      a.getAttribute("lat") === b.getAttribute("lat") &&
      a.getAttribute("lon") === b.getAttribute("lon") &&
      (firstText(a, "time") || "") === (firstText(b, "time") || "");
    if (same(lastPt, moving[0])) moving.shift().remove();

    let after = lastPt;
    moving.forEach((pt) => {
      target.insertBefore(pt, after.nextSibling);
      after = pt;
    });
    restNext.forEach((sg) => prevTop.appendChild(sg));
    nextTop.remove();
    return true;
  }

  // Efter en ændring i XML'ens opbygning læses segmenterne forfra.
  function reparseAfterStructureChange() {
    const xmlStr = new XMLSerializer().serializeToString(state.xml);
    restoreStateFromXml(xmlStr, currentFilename, false);
    render._hasFitBounds = true;
  }

  // Fjern opdelingen mellem etape nr. k og k+1.
  function mergeStageWithNext(k) {
    const tops = fileStageTops();
    if (k < 0 || k + 1 >= tops.length) return;
    if (tops[k].localName !== tops[k + 1].localName) {
      map.closePopup();
      setStatus(t("Et spor og en rute kan ikke samles til én etape."));
      return;
    }
    pushHistory();
    mergeStageNodes(tops[k], tops[k + 1]);
    reparseAfterStructureChange();
    markDirty();
    map.closePopup();
    render();
    setStatus(t("Etape {a} og {b} er samlet", { a: k + 1, b: k + 2 }));
  }

  // Fjern alle opdelinger: hver etape samles med den forrige, hvis de er
  // af samme slags (<trk>/<rte>).
  function mergeAllStages() {
    if (!state) return;
    const tops = fileStageTops();
    if (tops.length < 2) {
      setStatus(t("Filen har kun én etape."));
      return;
    }
    pushHistory();
    let base = tops[0];
    let merged = 0, kept = 0;
    tops.slice(1).forEach((top) => {
      if (mergeStageNodes(base, top)) {
        merged++;
      } else {
        base = top;
        kept++;
      }
    });
    if (!merged) {
      historyStack.pop();
      updateUndoRedoButtons();
      setStatus(t("Et spor og en rute kan ikke samles til én etape."));
      return;
    }
    reparseAfterStructureChange();
    markDirty();
    render();
    setStatus(kept
      ? t("Etaperne er samlet. Spor og ruter er holdt hver for sig ({n} etaper tilbage).", { n: kept + 1 })
      : t("Alle etaper er samlet til én"));
  }

  function resetSplit() {
    splitCuts = new Map();
    splitUndo = [];
    splitRedo = [];
    updateUndoRedoButtons();
  }

  // Etaperne som lister af punkter fra flatPoints(). Ved et "at"-delepunkt
  // står punktet i begge etaper, medmindre det er første eller sidste punkt
  // i sit segment (så kommer der ikke et segment med ét punkt).
  function splitStages() {
    const flat = flatPoints();
    const stages = [];
    let cur = [];
    flat.forEach((x, i) => {
      const cut = splitCuts.get(x.p.id);
      const prev = flat[i - 1];
      const next = flat[i + 1];
      const firstInSeg = !prev || prev.segIndex !== x.segIndex;
      if (cur.length && (cut === "before" || (cut === "at" && firstInSeg))) {
        stages.push(cur);
        cur = [];
      }
      cur.push(x);
      if (cut === "at" && !firstInSeg && next) {
        stages.push(cur);
        cur = next.segIndex === x.segIndex ? [x] : [];
      }
    });
    if (cur.length) stages.push(cur);
    return stages;
  }

  // Etapens punkter delt op pr. segment (til linjerne på kortet).
  function stageRuns(stage) {
    const runs = [];
    let run = [], segIndex = null;
    stage.forEach((x) => {
      if (x.segIndex !== segIndex && run.length) {
        runs.push(run);
        run = [];
      }
      segIndex = x.segIndex;
      run.push([x.p.lat, x.p.lon]);
    });
    if (run.length > 1) runs.push(run);
    return runs.filter((r) => r.length > 1);
  }

  function splitHint() {
    if (!state || countPoints() < 2) return t("Opdel-tilstand: ruten har for få punkter til at blive delt.");
    const n = splitStages().length;
    if (n <= 1) return t("Opdel-tilstand: tryk på de punkter, hvor en ny etape skal begynde.");
    return t("Ruten er delt i {n} etaper. Tryk på et delepunkt igen for at fjerne det.", { n });
  }

  function changeSplitCuts(fn) {
    splitUndo.push(new Map(splitCuts));
    if (splitUndo.length > MAX_HISTORY) splitUndo.shift();
    splitRedo = [];
    fn();
    updateUndoRedoButtons();
    render._hasFitBounds = true;
    render();
    setStatus(splitHint());
  }

  function undoSplitCut(from, to, label) {
    if (!from.length) return;
    to.push(new Map(splitCuts));
    splitCuts = from.pop();
    updateUndoRedoButtons();
    render._hasFitBounds = true;
    render();
    setStatus(`${t(label)}. ${splitHint()}`);
  }

  function toggleSplitCut(id) {
    const flat = flatPoints();
    const i = flat.findIndex((x) => x.p.id === id);
    const edge = i <= 0 || i === flat.length - 1;
    if (!splitCuts.has(id) && edge) {
      setStatus(t("Rutens første og sidste punkt kan ikke være delepunkter."));
      return;
    }
    changeSplitCuts(() => {
      if (splitCuts.has(id)) splitCuts.delete(id);
      else splitCuts.set(id, "at");
    });
  }

  // Del ved filens egne spor/segmenter: en ny etape ved hvert segment.
  function splitAtSegments() {
    changeSplitCuts(() => {
      splitCuts = new Map();
      state.segments.forEach((seg, i) => {
        if (i > 0 && seg.length) splitCuts.set(seg[0].id, "before");
      });
    });
  }

  function stageDistance(stage) {
    const cum = selectionDistances(stage);
    return cum[cum.length - 1];
  }

  function updateSplitBar() {
    const bar = el("split-bar");
    if (!bar) return;
    const show = editMode === "split" && !!state && countPoints() > 1;
    bar.hidden = !show;
    if (!show) return;
    const n = splitStages().length;
    el("split-summary").textContent = n <= 1 ? t("Ingen delepunkter") : t("{n} etaper", { n });
    el("btn-split-save").disabled = n <= 1;
    el("btn-split-clear").disabled = splitCuts.size === 0;
    el("btn-split-segments").hidden = state.segments.filter((seg) => seg.length).length <= 1;
  }

  // Hvert waypoint kommer med i den etape, hvis spor ligger nærmest.
  function waypointsByStage(stages, wpts = state.waypoints) {
    const out = stages.map(() => []);
    wpts.forEach((w) => {
      let best = 0, bestD = Infinity;
      stages.forEach((stage, i) => {
        stage.forEach((x) => {
          const d = map.distance([w.lat, w.lon], [x.p.lat, x.p.lon]);
          if (d < bestD) {
            bestD = d;
            best = i;
          }
        });
      });
      out[best].push(w);
    });
    return out;
  }

  function openSplitDialog() {
    const parts = splitStages();
    if (parts.length < 2) return;
    el("split-errors").hidden = true;
    el("btn-split-confirm").disabled = false;
    const title = currentRouteTitle();
    const list = el("split-stage-list");
    list.innerHTML = "";
    parts.forEach((part, j) => {
      const li = document.createElement("li");
      const label = document.createElement("label");
      const head = document.createElement("span");
      head.className = "split-stage-head";
      head.innerHTML = `<span class="split-swatch" style="background:${stageColor(j)}"></span>`;
      head.appendChild(document.createTextNode(
        t("Etape {n}", { n: j + 1 }) + " · " + formatKm(stageDistance(part)) + " · " + t("{n} punkter", { n: fmtNum(part.length, 0) })
      ));
      const input = document.createElement("input");
      input.type = "text";
      input.maxLength = 200;
      input.value = `${title} – ${t("etape {n}", { n: j + 1 })}`;
      input.setAttribute("data-split-part", String(j));
      label.appendChild(head);
      label.appendChild(input);
      li.appendChild(label);
      list.appendChild(li);
    });
    el("split-dialog").showModal();
  }

  // Hver etape gemmes som sin egen fil. Med en filvælger (Chrome/Edge)
  // spørges der om placering pr. fil; ellers hentes de som downloads.
  async function saveSplit() {
    const parts = splitStages();
    const errors = el("split-errors");
    errors.hidden = true;
    function fail(msg) {
      errors.textContent = msg;
      errors.hidden = false;
    }
    const inputs = Array.from(document.querySelectorAll("[data-split-part]"));
    if (inputs.length !== parts.length) {
      fail(t("Etaperne er ændret. Luk dialogen og prøv igen."));
      return;
    }
    const titles = inputs.map((inp) => inp.value.trim());
    const noTitle = titles.findIndex((t) => t.length < 1);
    if (noTitle !== -1) {
      fail(t("Skriv en titel til etape {n}.", { n: noTitle + 1 }));
      return;
    }
    const fewPoints = parts.findIndex((part) => part.length < 2);
    if (fewPoints !== -1) {
      fail(t("Etape {n} har kun ét punkt. En etape skal have mindst to.", { n: fewPoints + 1 }));
      return;
    }

    const btn = el("btn-split-confirm");
    btn.disabled = true;
    const wpts = waypointsByStage(parts);
    let saved = 0;
    try {
      for (let j = 0; j < parts.length; j++) {
        setStatus(t("Gemmer etape {a} af {b} …", { a: j + 1, b: parts.length }));
        const result = await GpxFile.saveAs(partGpx(parts[j], titles[j], wpts[j], true), titles[j]);
        if (!result) break; // fortrudt: stop her
        saved++;
        // Browsere tillader ikke mange downloads på én gang uden en lille pause.
        if (result.how === "download") await new Promise((r) => setTimeout(r, 400));
      }
    } catch (e) {
      fail(t("Etape {n} kunne ikke gemmes: {fejl}", { n: saved + 1, fejl: e.message || e }));
      btn.disabled = false;
      setStatus(saved ? t("{a} af {b} etaper er gemt", { a: saved, b: parts.length }) : t("Etaperne blev ikke gemt"));
      return;
    }
    btn.disabled = false;
    if (saved === parts.length) el("split-dialog").close();
    setStatus(saved === parts.length
      ? t("De {n} etaper er gemt som hver sin fil", { n: parts.length })
      : t("{a} af {b} etaper er gemt", { a: saved, b: parts.length }));
  }

  // ---------- Popup-indhold ----------
  function findPoint(id) {
    for (const seg of state.segments) {
      const p = seg.find((pt) => pt.id === id);
      if (p) return p;
    }
    return null;
  }

  function escapeHtml(str) {
    return String(str ?? "").replace(/[&<>"']/g, (c) => ({
      "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
    }[c]));
  }

  function trackpointPopupHtml(id) {
    // Første/sidste punkt i en etape: opdelingen til naboetapen kan fjernes.
    const edges = stageEdgesOfPoint(id);
    const mergeBtn = (k, label) => k < 0 ? "" :
      `<button data-action="merge-stage" data-stage="${k}">🔗 ${escapeHtml(label)}</button>`;
    return `
      <div class="gpx-popup">
        <div class="popup-buttons">
          <button class="primary" data-action="insert-wpt" data-id="${id}">➕ ${escapeHtml(t("Indsæt waypoint"))}</button>
          ${mergeBtn(edges.prev, t("Saml med forrige etape"))}
          ${mergeBtn(edges.next, t("Saml med næste etape"))}
          <button class="danger" data-action="delete-pt" data-id="${id}">🗑 ${escapeHtml(t("Slet punkt"))}</button>
        </div>
      </div>`;
  }

  // Kan linket vises som miniature? Kun billeder på nettet (http/https)
  // eller indlejrede data-URL'er; relative stier peger på filer, editoren
  // ikke har adgang til.
  function isImageHref(href, type) {
    const h = String(href || "").trim();
    if (/^data:image\//i.test(h)) return true;
    if (!/^https?:\/\//i.test(h)) return false;
    return /^image\//i.test(type || "") || /\.(?:jpe?g|png|gif|webp|avif)(?:[?#].*)?$/i.test(h);
  }

  function bindTrackpointPopupEvents(id) {
    const popupEl = document.querySelector(`.gpx-popup button[data-action="insert-wpt"][data-id="${id}"]`)?.closest(".leaflet-popup-content");
    if (!popupEl) return;

    popupEl.querySelector('[data-action="insert-wpt"]').addEventListener("click", () => {
      map.closePopup();
      openInsertWaypointDialog(id);
    });
    popupEl.querySelector('[data-action="delete-pt"]').addEventListener("click", () => deleteTrackpoint(id));
    popupEl.querySelectorAll('[data-action="merge-stage"]').forEach((btn) => {
      btn.addEventListener("click", () => mergeStageWithNext(parseInt(btn.getAttribute("data-stage"), 10)));
    });
  }

  // Hvor skal et NYT waypoint sættes? Enten på et eksisterende trackpoint
  // (ctx.pointId) eller på et frit valgt sted (ctx.lat/ctx.lon — waypoint-tilstand).
  function newWaypointPosition(ctx) {
    if (!ctx) return null;
    if (ctx.pointId !== undefined && ctx.pointId !== null) {
      const p = findPoint(ctx.pointId);
      return p ? { lat: p.lat, lon: p.lon } : null;
    }
    if (typeof ctx.lat === "number" && typeof ctx.lon === "number") {
      return { lat: ctx.lat, lon: ctx.lon };
    }
    return null;
  }

  // Waypoint-tilstand: klik på kortet åbner dialogen til et nyt waypoint
  // på det klikkede sted.
  function openFreeWaypointPopup(latlng) {
    openInsertWaypointDialog(null, { lat: latlng.lat, lon: latlng.lng });
  }

  // ---------- Redigeringshandlinger ----------
  // Opretter et nyt waypoint-node i selve GPX-dokumentet på de angivne
  // koordinater — bruges både til "indsæt her" (samme sted som et
  // eksisterende trackpoint) og til fritstående waypoints uden for
  // ruten (se waypointPlacementMode). Kalder bevidst IKKE render()
  // eller åbner popup'en selv — det er op til den, der kalder.
  function createWaypointAt(lat, lon) {
    pushHistory();
    const newWpt = { id: nextId(), lat: lat, lon: lon, name: t("Nyt waypoint"), desc: "", links: [] };

    newWpt.node = state.xml.createElementNS(state.ns, "wpt");
    newWpt.node.setAttribute("lat", newWpt.lat);
    newWpt.node.setAttribute("lon", newWpt.lon);
    setNodeText(newWpt.node, "name", newWpt.name, state.ns);

    const trkNode = Array.from(state.xml.documentElement.children)
      .find((c) => c.localName === "rte" || c.localName === "trk");
    if (trkNode) {
      state.xml.documentElement.insertBefore(newWpt.node, trkNode);
    } else {
      state.xml.documentElement.appendChild(newWpt.node);
    }

    state.waypoints.push(newWpt);
    markDirty();
    return newWpt;
  }

  function deleteTrackpoint(pointId) {
    pushHistory();
    for (const seg of state.segments) {
      const idx = seg.findIndex((pt) => pt.id === pointId);
      if (idx !== -1) {
        seg[idx].node.remove();
        seg.splice(idx, 1);
        break;
      }
    }
    state.segments = state.segments.filter((seg) => seg.length > 0);
    markDirty();
    map.closePopup();
    render();
    setStatus(t("Trackpoint slettet"));
  }

  function midpointOf(p1, p2) {
    return {
      lat: (p1.lat + p2.lat) / 2,
      lon: (p1.lon + p2.lon) / 2,
      ele: interpolateEle(p1.ele, p2.ele, 0.5),
      time: interpolateTime(p1.time, p2.time, 0.5)
    };
  }

  function extrapolateFrom(from, to) {
    return { lat: to.lat + (to.lat - from.lat), lon: to.lon + (to.lon - from.lon), ele: to.ele, time: null };
  }

  function nearbyOffset(p) {
    return { lat: p.lat + 0.0001, lon: p.lon + 0.0001, ele: p.ele, time: null };
  }

  function insertAdjacentTrackpoint(pointId, where) {
    pushHistory();
    for (const seg of state.segments) {
      const idx = seg.findIndex((pt) => pt.id === pointId);
      if (idx === -1) continue;

      let coords;
      if (where === "after") {
        if (idx < seg.length - 1) coords = midpointOf(seg[idx], seg[idx + 1]);
        else if (idx > 0) coords = extrapolateFrom(seg[idx - 1], seg[idx]);
        else coords = nearbyOffset(seg[idx]);
      } else {
        if (idx > 0) coords = midpointOf(seg[idx - 1], seg[idx]);
        else if (idx < seg.length - 1) coords = extrapolateFrom(seg[idx + 1], seg[idx]);
        else coords = nearbyOffset(seg[idx]);
      }

      const newPoint = { id: nextId(), ...coords };
      newPoint.node = createPointNode(seg, coords.lat, coords.lon, coords.ele, coords.time);

      let insertIdx = where === "after" ? idx + 1 : idx;
      insertPointNode(seg, newPoint.node, insertIdx);

      seg.splice(insertIdx, 0, newPoint);

      markDirty();
      map.closePopup();
      render();
      setStatus(t("Trackpoint indsat"));
      return;
    }
  }

  function editWaypoint(id, name, desc) {
    const w = state.waypoints.find((x) => x.id === id);
    if (w) {
      pushHistory();
      w.name = name;
      w.desc = desc;
      setNodeText(w.node, "name", name, state.ns);
      setNodeText(w.node, "desc", desc, state.ns);
    }
    markDirty();
    map.closePopup();
    render();
    setStatus(t("Waypoint opdateret"));
  }

  function closestPointOnSegment(p, a, b) {
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const lengthSq = dx * dx + dy * dy;
    let t = lengthSq === 0 ? 0 : ((p.x - a.x) * dx + (p.y - a.y) * dy) / lengthSq;
    t = Math.max(0, Math.min(1, t));
    return { point: L.point(a.x + t * dx, a.y + t * dy), t };
  }

  function interpolateEle(e1, e2, t) {
    const n1 = parseFloat(e1);
    const n2 = parseFloat(e2);
    if (Number.isNaN(n1) || Number.isNaN(n2)) return null;
    return (n1 + (n2 - n1) * t).toFixed(2);
  }

  function interpolateTime(t1, t2, t) {
    if (!t1 || !t2) return null;
    const d1 = Date.parse(t1);
    const d2 = Date.parse(t2);
    if (Number.isNaN(d1) || Number.isNaN(d2)) return null;
    return new Date(d1 + (d2 - d1) * t).toISOString();
  }

  function insertTrackpointOnSegment(seg, clickLayerPoint) {
    if (!state || seg.length < 2) return;

    let best = null;
    for (let i = 0; i < seg.length - 1; i++) {
      const a = map.latLngToLayerPoint([seg[i].lat, seg[i].lon]);
      const b = map.latLngToLayerPoint([seg[i + 1].lat, seg[i + 1].lon]);
      const { point, t } = closestPointOnSegment(clickLayerPoint, a, b);
      const dist = clickLayerPoint.distanceTo(point);
      if (!best || dist < best.dist) best = { index: i, point, t, dist };
    }
    if (!best) return;

    pushHistory();
    const latlng = map.layerPointToLatLng(best.point);
    const p1 = seg[best.index];
    const p2 = seg[best.index + 1];

    const newPoint = {
      id: nextId(),
      lat: latlng.lat,
      lon: latlng.lng,
      ele: interpolateEle(p1.ele, p2.ele, best.t),
      time: interpolateTime(p1.time, p2.time, best.t)
    };

    newPoint.node = createPointNode(seg, newPoint.lat, newPoint.lon, newPoint.ele, newPoint.time);
    insertPointNode(seg, newPoint.node, best.index + 1);

    seg.splice(best.index + 1, 0, newPoint);

    markDirty();
    render();
    setStatus(t("Nyt trackpoint indsat på ruten"));
  }

  function deleteWaypoint(id) {
    const wIndex = state.waypoints.findIndex((w) => w.id === id);
    if (wIndex !== -1) {
      pushHistory();
      state.waypoints[wIndex].node.remove();
      state.waypoints.splice(wIndex, 1);
    }
    markDirty();
    map.closePopup();
    render();
    setStatus(t("Waypoint slettet"));
  }

  // ---------- Waypoint-tekst-dialog (navn/beskrivelse) ----------
  // Bruges både til at INDSÆTTE et nyt waypoint på et trackpoint
  // ({ mode: "new", pointId }) og til at REDIGERE et allerede
  // eksisterende, rent tekst-baseret waypoint (orange prik)
  // ({ mode: "edit", waypointId }) — se marker.on("click", ...) i render().
  let insertWaypointContext = null;

  function openInsertWaypointDialog(pointId, position) {
    insertWaypointContext = {
      mode: "new",
      pointId: pointId,
      lat: position ? position.lat : null,
      lon: position ? position.lon : null
    };
    el("btn-links-insert-waypoint").hidden = true;
    el("insert-waypoint-dialog-title").textContent = t("Indsæt waypoint");
    el("insert-waypoint-name").value = t("Nyt waypoint");
    el("insert-waypoint-desc").value = "";
    const errEl = el("insert-waypoint-errors");
    if (errEl) errEl.hidden = true;
    const deleteBtn = el("btn-delete-insert-waypoint");
    if (deleteBtn) deleteBtn.hidden = true;
    el("insert-waypoint-dialog").showModal();
    el("insert-waypoint-name").focus();
    el("insert-waypoint-name").select();
  }

  function openEditWaypointTextDialog(waypointId) {
    const w = state.waypoints.find((x) => x.id === waypointId);
    if (!w) return;
    insertWaypointContext = { mode: "edit", waypointId };
    // Links kan ikke tilføjes, så knappen vises kun, når der er nogen.
    el("btn-links-insert-waypoint").hidden = !(w.links && w.links.length);
    el("insert-waypoint-dialog-title").textContent = t("Rediger waypoint");
    el("insert-waypoint-name").value = w.name || "";
    el("insert-waypoint-desc").value = w.desc || "";
    const errEl = el("insert-waypoint-errors");
    if (errEl) errEl.hidden = true;
    const deleteBtn = el("btn-delete-insert-waypoint");
    if (deleteBtn) deleteBtn.hidden = false;
    el("insert-waypoint-dialog").showModal();
    el("insert-waypoint-name").focus();
    el("insert-waypoint-name").select();
  }

  function saveInsertWaypointDialog() {
    const name = el("insert-waypoint-name").value.trim();
    const desc = el("insert-waypoint-desc").value.trim();
    const errEl = el("insert-waypoint-errors");

    if (!name) {
      if (errEl) {
        errEl.textContent = t("Waypointet skal have et navn.");
        errEl.hidden = false;
      }
      return;
    }

    if (insertWaypointContext && insertWaypointContext.mode === "edit") {
      editWaypoint(insertWaypointContext.waypointId, name, desc);
      el("insert-waypoint-dialog").close();
      insertWaypointContext = null;
      return;
    }

    const p = newWaypointPosition(insertWaypointContext);
    if (!p) {
      el("insert-waypoint-dialog").close();
      return;
    }

    const newWpt = createWaypointAt(p.lat, p.lon);
    newWpt.name = name;
    newWpt.desc = desc;
    setNodeText(newWpt.node, "name", name, state.ns);
    setNodeText(newWpt.node, "desc", desc, state.ns);

    map.closePopup(); // luk evt. stadig-åben trackpoint-popup — waypointet er nu sat op i selve dialogen
    render();
    el("insert-waypoint-dialog").close();
    setStatus(t("Waypoint indsat"));
    insertWaypointContext = null;
  }

  function deleteWaypointFromTextDialog() {
    if (!insertWaypointContext || insertWaypointContext.mode !== "edit") return;
    deleteWaypoint(insertWaypointContext.waypointId);
    el("insert-waypoint-dialog").close();
    insertWaypointContext = null;
  }

  // ---------- Links-dialog (waypointets <link>-felter) ----------
  // editImagesContext: { mode: "existing", waypointId }. Kun links, der
  // allerede står i filen (fx billeder fra MitSpor eller Locus), kan få
  // tekst, byttes om og fjernes. Nye links/billeder kan ikke indsættes.
  let editImagesContext = null;
  let editImagesRows = []; // { key, href, text, type }
  let editImagesSortable = null;

  // Kort tekst til et link, der ikke kan vises som billede: værtsnavn eller filnavn.
  function linkLabel(href) {
    const h = String(href || "");
    try {
      const u = new URL(h);
      if (/^https?:$/.test(u.protocol)) return u.hostname;
    } catch (e) {
      /* relativ sti */
    }
    return h.split(/[\\/]/).pop().slice(0, 30) || t("Link");
  }

  function renderEditImagesRows() {
    const list = el("edit-images-list");
    list.innerHTML = editImagesRows.map((row) => `
      <li class="image-row" data-key="${row.key}">
        <span class="image-row-handle" title="${escapeHtml(t("Træk for at ændre rækkefølge"))}">⠿</span>
        ${isImageHref(row.href, row.type)
          ? `<img class="image-row-thumb" src="${escapeHtml(row.href)}" alt="" title="${escapeHtml(row.href)}" referrerpolicy="no-referrer">`
          : `<span class="image-row-thumb image-row-foreign" title="${escapeHtml(row.href)}">${escapeHtml(linkLabel(row.href))}</span>`}
        <textarea class="image-row-comment" data-key="${row.key}" placeholder="${escapeHtml(t("Tekst til linket"))}">${escapeHtml(row.text)}</textarea>
        <button type="button" class="image-row-remove" data-key="${row.key}" title="${escapeHtml(t("Fjern link"))}">✕</button>
      </li>
    `).join("");

    // Et billede, der ikke kan hentes, vises som link-tekst i stedet.
    list.querySelectorAll("img.image-row-thumb").forEach((img) => {
      img.addEventListener("error", () => {
        const span = document.createElement("span");
        span.className = "image-row-thumb image-row-foreign";
        span.title = img.title;
        span.textContent = linkLabel(img.title);
        img.replaceWith(span);
      }, { once: true });
    });

    list.querySelectorAll(".image-row-comment").forEach((textarea) => {
      textarea.addEventListener("input", () => {
        const row = editImagesRows.find((r) => r.key === textarea.getAttribute("data-key"));
        if (row) row.text = textarea.value;
      });
    });
    list.querySelectorAll(".image-row-remove").forEach((btn) => {
      btn.addEventListener("click", () => {
        const key = btn.getAttribute("data-key");
        editImagesRows = editImagesRows.filter((r) => r.key !== key);
        renderEditImagesRows();
      });
    });

    if (editImagesSortable) {
      editImagesSortable.destroy();
      editImagesSortable = null;
    }
    if (typeof Sortable !== "undefined" && list.children.length) {
      editImagesSortable = Sortable.create(list, {
        handle: ".image-row-handle",
        animation: 150,
        ghostClass: "sortable-ghost",
        chosenClass: "sortable-chosen"
      });
    }
  }

  function openEditImagesDialogForExistingWaypoint(waypointId) {
    const w = state.waypoints.find((x) => x.id === waypointId);
    if (!w) return;
    editImagesContext = { mode: "existing", waypointId };
    editImagesRows = (w.links || []).map((lnk) => ({
      key: "existing-" + nextId(),
      href: lnk.href,
      text: lnk.text || "",
      type: lnk.type || ""
    }));
    el("edit-images-dialog-title").textContent = t("Links og billeder");
    el("edit-images-waypoint-name").value = w.name || "";
    el("edit-images-waypoint-desc").value = w.desc || "";
    const errEl = el("edit-images-errors");
    if (errEl) errEl.hidden = true;
    const deleteBtn = el("btn-delete-edit-images-waypoint");
    if (deleteBtn) deleteBtn.hidden = false;
    renderEditImagesRows();
    el("edit-images-dialog").showModal();
  }

  function deleteWaypointFromImagesDialog() {
    if (!editImagesContext || editImagesContext.mode !== "existing") return;
    deleteWaypoint(editImagesContext.waypointId);
    el("edit-images-dialog").close();
    editImagesContext = null;
    editImagesRows = [];
  }

  function saveEditImagesDialog() {
    const list = el("edit-images-list");
    const orderedKeys = Array.from(list.children).map((li) => li.getAttribute("data-key"));
    const orderedRows = orderedKeys
      .map((key) => editImagesRows.find((r) => r.key === key))
      .filter(Boolean);

    const name = el("edit-images-waypoint-name").value.trim() || t("Nyt waypoint");
    const desc = el("edit-images-waypoint-desc").value.trim();
    let targetWpt = null;

    targetWpt = state.waypoints.find((w) => w.id === editImagesContext.waypointId);
    if (!targetWpt) {
      el("edit-images-dialog").close();
      return;
    }
    pushHistory();
    // Fjern alle eksisterende <link>-noder — de genskabes forneden i den (evt. nye) rækkefølge.
    (targetWpt.links || []).forEach((lnk) => lnk.node.remove());

    targetWpt.name = name;
    setNodeText(targetWpt.node, "name", name, state.ns);
    targetWpt.desc = desc;
    setNodeText(targetWpt.node, "desc", desc, state.ns);

    targetWpt.links = [];
    orderedRows.forEach((row) => {
      const linkInfo = createLinkNode(targetWpt.node, row.href, row.text, row.type);
      targetWpt.links.push(linkInfo);
    });

    markDirty();
    map.closePopup(); // luk evt. stadig-åben trackpoint-/waypoint-popup — alt redigeres nu i selve dialogen
    render();
    el("edit-images-dialog").close();
    setStatus(t("Waypointet er opdateret"));

    editImagesContext = null;
    editImagesRows = [];
  }

  // ---------- Metadata (filens egen <metadata>) ----------
  // GPX 1.1: <metadata><name>/<desc> som første element i <gpx>.
  // GPX 1.0 har ingen <metadata>; dér står <name>/<desc> direkte i <gpx>.
  function isGpx10() {
    return /\/GPX\/1\/0$/.test(state.ns);
  }

  function metadataNode(create) {
    const root = state.xml.documentElement;
    if (isGpx10()) return root;
    let meta = Array.from(root.children).find((c) => c.localName === "metadata");
    if (!meta && create) {
      meta = state.xml.createElementNS(state.ns, "metadata");
      root.insertBefore(meta, root.firstElementChild);
    }
    return meta || null;
  }

  function childText(parent, tag) {
    const c = parent && Array.from(parent.children).find((x) => x.localName === tag);
    return c ? c.textContent.trim() : "";
  }

  // Sætter (eller fjerner) et direkte barn <tag>. <name> står først og
  // <desc> lige efter <name>, som skemaet kræver i både <metadata>, <trk>
  // og <rte>.
  function setChildText(parent, tag, text) {
    let c = Array.from(parent.children).find((x) => x.localName === tag);
    if (!text) {
      if (c) c.remove();
      return;
    }
    if (!c) {
      c = state.xml.createElementNS(state.ns, tag);
      const name = Array.from(parent.children).find((x) => x.localName === "name");
      const before = tag === "name" ? parent.firstElementChild : (name ? name.nextElementSibling : parent.firstElementChild);
      parent.insertBefore(c, before || null);
    }
    c.textContent = text;
  }

  function firstTrackNode() {
    return Array.from(state.xml.documentElement.children).find((c) => c.localName === "trk" || c.localName === "rte") || null;
  }

  // Filens titel: <metadata><name>, ellers det første spors/rutes navn.
  function docTitle() {
    if (!state) return "";
    return childText(metadataNode(false), "name") || childText(firstTrackNode(), "name");
  }

  function docDescription() {
    if (!state) return "";
    return childText(metadataNode(false), "desc") || childText(firstTrackNode(), "desc");
  }

  function openMetaDialog() {
    if (!state) return;
    el("edit-meta-errors").hidden = true;
    el("meta-title").value = docTitle();
    el("meta-description").value = docDescription();
    el("edit-meta-dialog").showModal();
    el("meta-title").focus();
  }

  // Metadata er en almindelig ændring, man kan fortryde og skal gemme.
  function applyMeta(title, description) {
    pushHistory();
    const meta = metadataNode(true);
    setChildText(meta, "name", title);
    setChildText(meta, "desc", description);
    const trk = firstTrackNode();
    if (trk && title) setChildText(trk, "name", title);
    markDirty();
    updateTitleLabel();
    setStatus(t("Metadata er ændret. Tryk Gem for at gemme filen"));
  }

  // Øverst vises filnavnet og, hvis den er en anden, filens titel.
  function updateTitleLabel() {
    const title = docTitle();
    const name = currentFilename || "";
    if (!name) {
      setRouteTitleLabel(title);
      return;
    }
    const plain = name.replace(/\.gpx$/i, "");
    setRouteTitleLabel(title && title !== plain ? `${name} (${title})` : name);
  }

  // ---------- Ny fil ----------
  function createEmptyGPXDocument() {
    const ns = "http://www.topografix.com/GPX/1/1";
    const doc = document.implementation.createDocument(ns, "gpx", null);
    const gpx = doc.documentElement;
    gpx.setAttribute("version", "1.1");
    gpx.setAttribute("creator", "GPX-editor (rpix.dk/gpxed)");
    return { xml: doc, ns: ns };
  }

  function startNewRoute() {
    const baseObj = createEmptyGPXDocument();
    const newState = { xml: baseObj.xml, ns: baseObj.ns, segments: [], waypoints: [] };

    fileHandle = null;
    everSaved = false;
    storeTabHandle(null);
    loadState(newState, null);
    render._hasFitBounds = true;
    updateTitleLabel();
    setStatus(t("Klik på kortet for at placere første punkt, eller åbn en GPX-fil fra enheden."));
  }

  function loadState(newState, filename) {
    state = newState;
    selection = { a: null, b: null };
    resetSplit();
    currentFilename = filename;

    historyStack = [];
    redoStack = [];
    updateUndoRedoButtons();

    render._hasFitBounds = false;
    markAllSaved();
    render();
    setStatus("");
  }

  function countPoints() {
    return state.segments.reduce((sum, seg) => sum + seg.length, 0);
  }

  // ---------- Indlæsning fra enheden ----------
  // file: { name, text, handle } fra GpxFile. Fejl i filen meldes i
  // statuslinjen, og den åbne fil beholdes.
  async function loadFile(file) {
    if (!file) return;
    let parsed;
    try {
      parsed = parseGPX(file.text);
      if (!/^gpx$/i.test(parsed.xml.documentElement.localName)) throw new Error(t("Filen er ikke en GPX-fil."));
    } catch (e) {
      setStatus(t("Kunne ikke åbne {name}: {fejl}", { name: file.name, fejl: t(e.message) }));
      return;
    }
    fileHandle = file.handle || null;
    everSaved = true;
    storeTabHandle(fileHandle && !fileHandle.native ? fileHandle : null);
    const thinned = await askThin(file.text, file.name);
    if (thinned) {
      // Udtyndingen er en almindelig, ugemt ændring: originalen ligger i
      // fortryd-historikken.
      loadState(parseGPX(thinned.content), file.name);
      historyStack = [{ xmlStr: file.text, filename: file.name }];
      updateUndoRedoButtons();
      markDirty();
      setStatus(t("Udtyndet ({grad}): {a} af {b} punkter fjernet. Tryk Gem for at beholde det", { grad: thinned.label, a: fmtNum(thinned.removed, 0), b: fmtNum(thinned.before, 0) }));
    } else {
      loadState(parsed, file.name);
      const n = countPoints();
      setStatus(t("{name} er åbnet: {n} punkter og {w} waypoints", { name: file.name, n: fmtNum(n, 0), w: fmtNum(state.waypoints.length, 0) }));
    }
    updateTitleLabel();
    saveSession();
  }

  // Spørger først, hvis der er ugemte ændringer.
  function confirmDiscard() {
    return !isAnyDirty() || window.confirm(t("Du har ugemte ændringer. De går tabt, hvis du fortsætter. Vil du fortsætte?"));
  }

  async function openFromDevice() {
    if (!confirmDiscard()) return;
    try {
      const file = await GpxFile.open();
      if (file) await loadFile(file);
    } catch (e) {
      setStatus(t("Filen kunne ikke åbnes: {fejl}", { fejl: e.message || e }));
    }
  }

  // ---------- Udtynding ved mange punkter ----------
  // Editoren tegner et trækbart håndtag pr. punkt, så meget tætte filer
  // (fx ét punkt i sekundet fra et ur) gør den langsom, især på telefoner.
  // Spørg derfor, før ruten tegnes. "Fortsæt uden" huskes pr. rute i
  // browseren (pr. filnavn); lukkes dialogen med krydset, spørges der igen næste gang.
  // Svarer med { content, label, removed, before } eller null.
  function askThin(content, routeId) {
    const G = window.GpxTools;
    const skipKey = "gpxed-udtynd-nej-" + routeId;
    let gpx;
    try {
      if (localStorage.getItem(skipKey)) return Promise.resolve(null);
    } catch (e) {
      /* lagring utilgængelig: spørg bare */
    }
    try {
      gpx = G.parse(content);
    } catch (e) {
      return Promise.resolve(null); // parseGPX() melder selv fejlen bagefter
    }
    const before = G.pointCount(gpx);
    if (before <= THIN_SUGGEST_POINTS) return Promise.resolve(null);

    const dialog = el("thin-dialog");
    const buttons = Array.from(dialog.querySelectorAll("[data-thin-tolerance]"));
    const plans = {};
    buttons.forEach((b) => {
      const tolerance = parseInt(b.getAttribute("data-thin-tolerance"), 10);
      const label = b.getAttribute("data-label") || b.textContent.trim();
      b.setAttribute("data-label", label);
      plans[tolerance] = G.thinPlan(gpx, tolerance);
      const left = before - plans[tolerance].total;
      b.textContent = t("{grad}: {n} punkter tilbage", { grad: label, n: fmtNum(left, 0) });
      b.disabled = plans[tolerance].total === 0;
    });
    el("thin-dialog-heading").textContent = t("Mange punkter");
    el("thin-dialog-skip").hidden = false;
    el("thin-dialog-text").textContent =
      t("Filen har {n} punkter. Det kan gøre editoren langsom, især på mobiltelefoner. Vil du udtynde den først?", { n: fmtNum(before, 0) });

    return new Promise((resolve) => {
      function done(result) {
        buttons.forEach((b) => { b.onclick = null; });
        el("thin-dialog-skip").onclick = null;
        el("thin-dialog-close").onclick = null;
        dialog.onclose = null;
        if (dialog.open) dialog.close();
        resolve(result);
      }
      buttons.forEach((b) => {
        b.onclick = () => {
          const tolerance = parseInt(b.getAttribute("data-thin-tolerance"), 10);
          G.applyThin(gpx, plans[tolerance]);
          done({
            content: G.serialize(gpx),
            label: b.getAttribute("data-label"),
            removed: plans[tolerance].total,
            before: before
          });
        };
      });
      el("thin-dialog-skip").onclick = () => {
        try {
          localStorage.setItem(skipKey, "1");
        } catch (e) {
          /* ikke kritisk */
        }
        done(null);
      };
      el("thin-dialog-close").onclick = () => done(null);
      dialog.onclose = () => done(null); // Esc
      dialog.showModal();
    });
  }

  // ---------- Værktøjer i menuen (Slet datafelter, Rediger højdedata, Udtynd punkter) ----------
  // Værktøjerne fra assets/gpx-tools.js arbejder på deres egen udgave af
  // filen. Den laves ud fra editorens nuværende rute, og resultatet lægges
  // tilbage som en almindelig ændring, man kan fortryde og skal gemme.
  function toolGpx() {
    return window.GpxTools.parse(serializeGPX(state));
  }

  function applyToolGpx(gpx, message) {
    pushHistory();
    restoreStateFromXml(window.GpxTools.serialize(gpx), currentFilename, false);
    render._hasFitBounds = true;
    render();
    markDirty();
    setStatus(message);
  }

  function fieldLabel(field) {
    return window.gpxFieldLabel ? t(window.gpxFieldLabel(field)) : field;
  }

  // ---- Slet datafelter ----
  function renderStripList() {
    const G = window.GpxTools;
    const list = el("strip-list");
    list.innerHTML = "";
    const detected = G.detectFields(toolGpx());
    if (detected.length === 0) {
      const li = document.createElement("li");
      li.className = "thin-hint";
      li.textContent = t("Filen indeholder ingen datafelter ud over positionerne.");
      list.appendChild(li);
    }
    detected.forEach((field) => {
      const li = document.createElement("li");
      li.className = "data-field-row";
      const name = document.createElement("span");
      name.className = "data-field-note";
      name.textContent = fieldLabel(field);
      const del = document.createElement("button");
      del.type = "button";
      del.className = "btn-small btn-danger";
      del.textContent = t("Slet");
      del.setAttribute("aria-label", t("Slet {felt}", { felt: fieldLabel(field) }));
      del.addEventListener("click", () => stripField(field));
      li.appendChild(name);
      li.appendChild(del);
      list.appendChild(li);
    });
  }

  function stripField(field) {
    const G = window.GpxTools;
    const label = fieldLabel(field);
    const gpx = toolGpx();

    const msg = t("Fjern alle \"{felt}\"-værdier fra filen?", { felt: label }) + "\n\n" + t("Du kan fortryde, og ændringen gemmes først, når du trykker Gem.");
    if (!window.confirm(msg)) return;

    const removed = G.stripField(gpx, field);
    applyToolGpx(gpx, t("Fjernede {n} \"{felt}\"-værdi(er). Tryk Gem for at beholde det", { n: fmtNum(removed, 0), felt: label }));
    renderStripList();
  }

  function openStripDialog() {
    if (!state) return;
    renderStripList();
    el("strip-dialog").showModal();
  }

  // ---- Rediger højdedata ----
  let eleBusy = false;

  function meters(v) {
    return fmtNum(Math.round(v), 0) + " m";
  }

  // Samme beregning som serveren (gpx_compute_stats): summen af alle
  // stigninger og fald mellem nabopunkter, inden for hvert segment.
  function eleStats(gpx) {
    const r = { total: 0, withEle: 0, min: null, max: null, gain: 0, loss: 0 };
    gpx.segments.forEach((seg) => {
      let prev = null;
      seg.forEach((p) => {
        r.total++;
        const ele = p.ele === null || p.ele === "" ? null : parseFloat(p.ele);
        if (ele !== null && !isNaN(ele)) {
          r.withEle++;
          r.min = r.min === null ? ele : Math.min(r.min, ele);
          r.max = r.max === null ? ele : Math.max(r.max, ele);
          if (prev !== null) {
            if (ele > prev) r.gain += ele - prev;
            else r.loss += prev - ele;
          }
          prev = ele;
        } else {
          prev = null;
        }
      });
    });
    return r;
  }

  function setEleStatus(text) {
    el("ele-status").textContent = text || "";
    el("ele-status").hidden = !text;
  }

  function renderEleDialog() {
    const gpx = toolGpx();
    const s = eleStats(gpx);
    const rows = [[t("Punkter med højde"), t("{a} af {b}", { a: fmtNum(s.withEle, 0), b: fmtNum(s.total, 0) })]];
    if (s.withEle > 0) {
      rows.push([t("Laveste punkt"), meters(s.min)]);
      rows.push([t("Højeste punkt"), meters(s.max)]);
      rows.push([t("Stigning i alt"), meters(s.gain)]);
      rows.push([t("Fald i alt"), meters(s.loss)]);
    }
    const stats = el("ele-stats");
    stats.innerHTML = "";
    rows.forEach((row) => {
      const dt = document.createElement("dt");
      dt.textContent = row[0];
      const dd = document.createElement("dd");
      dd.textContent = row[1];
      stats.appendChild(dt);
      stats.appendChild(dd);
    });
    el("ele-fetch").disabled = eleBusy || !elevationUrl();
    el("ele-fetch").title = elevationUrl() ? "" : t("Højdeopslag er ikke sat op (elevationUrl i config.js)");
    el("ele-delete").hidden = s.withEle === 0;
    el("ele-delete").disabled = eleBusy;
  }

  function openEleDialog() {
    if (!state) return;
    el("ele-errors").hidden = true;
    if (!eleBusy) setEleStatus("");
    renderEleDialog();
    el("ele-dialog").showModal();
  }

  function elevationUrl() {
    const cfg = window.GPXED_CONFIG || {};
    return cfg.elevationUrl || null;
  }

  function fetchEle() {
    const G = window.GpxTools;
    const gpx = toolGpx();
    const points = G.pointCount(gpx);
    if (points === 0) {
      setEleStatus(t("Ruten har ingen punkter at hente højdedata til."));
      return;
    }
    const hasEle = eleStats(gpx).withEle > 0;
    const ok = window.confirm(
      t("Hent højdedata fra internettet til alle {n} punkter?", { n: fmtNum(points, 0) }) +
      (hasEle ? " " + t("Det overskriver den højdedata, ruten har nu.") : "") +
      " " + t("Du kan fortryde, og ændringen gemmes først, når du trykker Gem.")
    );
    if (!ok) return;

    // Ruten må ikke ændres, mens højderne hentes: dialogen kan ikke lukkes
    // undervejs, og resultatet lægges oven på den rute, der blev sendt af sted.
    eleBusy = true;
    el("ele-errors").hidden = true;
    renderEleDialog();
    G.fetchElevation(gpx, {
      proxyUrl: elevationUrl(),
      fetch: (window.GPXED_CONFIG || {}).elevationFetch,
      onProgress: (done, total) => setEleStatus(t("Henter højdedata … ({a}/{b})", { a: done, b: total }))
    })
      .then((result) => {
        eleBusy = false;
        const msg = t("Højdedata hentet for {a} af {b} punkter. Tryk Gem for at beholde det", { a: fmtNum(result.updated, 0), b: fmtNum(result.total, 0) });
        applyToolGpx(gpx, msg);
        setEleStatus(msg);
        renderEleDialog();
      })
      .catch((e) => {
        eleBusy = false;
        setEleStatus("");
        el("ele-errors").textContent = t("Fejl ved hentning af højdedata: {fejl}", { fejl: t(e.message) });
        el("ele-errors").hidden = false;
        renderEleDialog();
      });
  }

  function deleteEle() {
    if (!window.confirm(t("Fjern al højdedata fra ruten?") + " " + t("Du kan fortryde, og ændringen gemmes først, når du trykker Gem."))) return;
    const gpx = toolGpx();
    const removed = window.GpxTools.stripField(gpx, "ele");
    const msg = t("Fjernede {n} højdeværdi(er). Tryk Gem for at beholde det", { n: fmtNum(removed, 0) });
    applyToolGpx(gpx, msg);
    setEleStatus(msg);
    renderEleDialog();
  }

  // ---- Udtynd punkter ----
  // Samme dialog som spørgsmålet ved mange punkter (askThin), men uden
  // "Fortsæt uden at udtynde".
  function openThinTool() {
    if (!state) return;
    const G = window.GpxTools;
    const gpx = toolGpx();
    const before = G.pointCount(gpx);
    const dialog = el("thin-dialog");
    const buttons = Array.from(dialog.querySelectorAll("[data-thin-tolerance]"));
    const plans = {};
    buttons.forEach((b) => {
      const tolerance = parseInt(b.getAttribute("data-thin-tolerance"), 10);
      const label = b.getAttribute("data-label") || b.textContent.trim();
      b.setAttribute("data-label", label);
      plans[tolerance] = G.thinPlan(gpx, tolerance);
      const left = before - plans[tolerance].total;
      b.textContent = t("{grad}: {n} punkter tilbage", { grad: label, n: fmtNum(left, 0) });
      b.disabled = plans[tolerance].total === 0;
      b.onclick = () => {
        G.applyThin(gpx, plans[tolerance]);
        dialog.close();
        applyToolGpx(gpx, t("Udtyndet ({grad}): {a} af {b} punkter fjernet. Tryk Gem for at beholde det", { grad: label, a: fmtNum(plans[tolerance].total, 0), b: fmtNum(before, 0) }));
      };
    });
    el("thin-dialog-heading").textContent = t("Udtynd punkter");
    el("thin-dialog-text").textContent = buttons.every((b) => b.disabled)
      ? t("Ruten har {n} punkter. Der er ingen punkter, der kan fjernes.", { n: fmtNum(before, 0) })
      : t("Ruten har {n} punkter. Hvor kraftigt skal den udtyndes?", { n: fmtNum(before, 0) });
    el("thin-dialog-skip").hidden = true;
    el("thin-dialog-close").onclick = () => dialog.close();
    dialog.onclose = () => {
      buttons.forEach((b) => { b.onclick = null; });
      el("thin-dialog-close").onclick = null;
      dialog.onclose = null;
    };
    dialog.showModal();
  }

  // ---------- Gem på enheden ----------
  // asNew: spørg altid om navn og placering ("Gem som …").
  async function saveToDevice(asNew) {
    if (!state) return false;
    if (countPoints() === 0 && state.waypoints.length === 0) {
      setStatus(t("Der er intet at gemme endnu. Klik på kortet for at tegne en rute."));
      return false;
    }
    const content = serializeGPX(state);
    const name = currentFilename || GpxFile.safeName(docTitle() || t("rute"));
    try {
      const result = asNew ? await GpxFile.saveAs(content, name) : await GpxFile.save(content, name, fileHandle);
      if (!result) return false; // fortrudt
      if (result.handle) fileHandle = result.handle;
      currentFilename = result.name;
      everSaved = true;
      markAllSaved();
      if (result.handle && !result.handle.native) storeTabHandle(result.handle);
      saveSession();
      updateTitleLabel();
      setStatus(result.message || {
        overwrite: t("Gemt i {name}", { name: result.name }),
        saved: t("Gemt som {name}", { name: result.name }),
        download: t("{name} er hentet til enheden (se Overførsler)", { name: result.name })
      }[result.how]);
      return true;
    } catch (e) {
      console.error("Fejl ved gem:", e);
      setStatus(t("Filen kunne ikke gemmes: {fejl}", { fejl: e.message || e }));
      return false;
    }
  }

  async function shareFile() {
    if (!state) return;
    const name = currentFilename || GpxFile.safeName(docTitle() || t("rute"));
    try {
      if (await GpxFile.share(serializeGPX(state), name)) setStatus(t("Filen er delt"));
    } catch (e) {
      setStatus(t("Filen kunne ikke deles: {fejl}", { fejl: e.message || e }));
    }
  }

  // ---------- Event bindings ----------
  function bindUI() {
    // ---- Tilstandsvælgeren (Rute / Waypoint / Markering) ----
    // Knappen viser altid, hvad et klik på kortet gør lige nu.
    const btnEditMode = el("btn-edit-mode");
    const editModeList = el("edit-mode-list");
    function setEditModeListOpen(open) {
      editModeList.hidden = !open;
      btnEditMode.setAttribute("aria-expanded", open ? "true" : "false");
    }
    function updateEditModeButton() {
      const m = EDIT_MODES.find((x) => x.key === editMode);
      btnEditMode.innerHTML = `${m.icon} <span class="btn-text">${escapeHtml(t(m.label))}</span>`;
      btnEditMode.classList.toggle("mode-active", editMode !== "route");
      editModeList.querySelectorAll("[data-edit-mode]").forEach((item) => {
        item.setAttribute("aria-checked", item.getAttribute("data-edit-mode") === editMode ? "true" : "false");
      });
    }
    updateEditModeButton();

    // Skift af sprog (i18n.js): det, app.js selv har skrevet, skrives igen.
    window.addEventListener("gpxed:sprog", () => {
      editModeList.querySelectorAll("[data-edit-mode]").forEach((item) => {
        item.innerHTML = editModeItemHtml(EDIT_MODES.find((m) => m.key === item.getAttribute("data-edit-mode")));
      });
      btnEditMode.title = t("Vælg, hvad et klik på kortet gør");
      updateEditModeButton();
      if (!(window.GPXED_CONFIG || {}).tileAttribution && tileLayer) {
        map.attributionControl.removeAttribution(tileLayer.options.attribution);
        tileLayer.options.attribution = osmAttribution();
        map.attributionControl.addAttribution(tileLayer.options.attribution);
      }
      document.querySelectorAll("[data-thin-tolerance]").forEach((b) => b.removeAttribute("data-label"));
      map.closePopup();
      updateTitleLabel();
      updateSaveButtonState();
      if (state) {
        render._hasFitBounds = true;
        render();
      }
      setStatus("");
    });

    btnEditMode.addEventListener("click", () => {
      suppressNextMapClick = true;
      setEditModeListOpen(editModeList.hidden);
    });
    document.addEventListener("click", (e) => {
      if (!editModeList.hidden && !btnEditMode.parentNode.contains(e.target)) setEditModeListOpen(false);
    });
    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape" && !editModeList.hidden) setEditModeListOpen(false);
    });
    editModeList.querySelectorAll("[data-edit-mode]").forEach((item) => {
      item.addEventListener("click", () => {
        suppressNextMapClick = true;
        setEditModeListOpen(false);
        const mode = item.getAttribute("data-edit-mode");
        if (mode === editMode) return;
        editMode = mode;
        selection = { a: null, b: null };
        map.closePopup();
        updateEditModeButton();
        map.getContainer().classList.toggle("waypoint-mode-cursor", editMode === "waypoint");
        render._hasFitBounds = true;
        render();
        setStatus({
          route: t("Rute-tilstand: klik på kortet tegner ruten."),
          waypoint: t("Waypoint-tilstand: klik et vilkårligt sted på kortet for at sætte et waypoint (behøver ikke ligge på ruten)."),
          select: selectionHint(),
          split: splitHint()
        }[editMode]);
        updateUndoRedoButtons();
      });
    });

    // ---- Opdeling ----
    el("btn-split-save").addEventListener("click", openSplitDialog);
    el("btn-split-segments").addEventListener("click", splitAtSegments);
    el("btn-split-clear").addEventListener("click", () => changeSplitCuts(() => { splitCuts = new Map(); }));
    const splitDialog = el("split-dialog");
    el("split-close").addEventListener("click", () => splitDialog.close());
    el("btn-split-confirm").addEventListener("click", saveSplit);

    // ---- Markering ----
    el("btn-selection-stats").addEventListener("click", openSelectionStats);
    el("btn-selection-save").addEventListener("click", openSaveSelectionDialog);
    el("btn-selection-delete").addEventListener("click", deleteSelection);
    el("btn-selection-clear").addEventListener("click", () => {
      selection = { a: null, b: null };
      render._hasFitBounds = true;
      render();
      setStatus(selectionHint());
    });
    const pointInfoDialog = el("point-info-dialog");
    el("point-info-close").addEventListener("click", () => pointInfoDialog.close());
    pointInfoDialog.addEventListener("click", (e) => {
      if (e.target === pointInfoDialog) pointInfoDialog.close();
    });
    const statsDialog = el("selection-stats-dialog");
    el("selection-stats-close").addEventListener("click", () => statsDialog.close());
    statsDialog.addEventListener("click", (e) => {
      if (e.target === statsDialog) statsDialog.close();
    });
    const saveSelDialog = el("save-selection-dialog");
    el("save-selection-close").addEventListener("click", () => saveSelDialog.close());
    saveSelDialog.addEventListener("click", (e) => {
      if (e.target === saveSelDialog) saveSelDialog.close();
    });
    el("btn-save-selection").addEventListener("click", saveSelectionAsRoute);
    // ---- Fil ----
    el("btn-save-server").addEventListener("click", () => saveToDevice(false));
    el("btn-open").addEventListener("click", openFromDevice);
    el("btn-new").addEventListener("click", () => {
      if (!confirmDiscard()) return;
      startNewRoute();
    });
    bindDropZone();

    // ---- Indsæt waypoint-dialog ----
    const insertWaypointDialog = el("insert-waypoint-dialog");
    if (insertWaypointDialog) {
      el("insert-waypoint-dialog-close").addEventListener("click", () => insertWaypointDialog.close());
      el("btn-save-insert-waypoint").addEventListener("click", saveInsertWaypointDialog);
      const deleteInsertWaypointBtn = el("btn-delete-insert-waypoint");
      if (deleteInsertWaypointBtn) deleteInsertWaypointBtn.addEventListener("click", deleteWaypointFromTextDialog);
      // Fra tekst-dialogen til links-dialogen for samme waypoint.
      el("btn-links-insert-waypoint").addEventListener("click", () => {
        if (!insertWaypointContext || insertWaypointContext.mode !== "edit") return;
        const id = insertWaypointContext.waypointId;
        insertWaypointDialog.close();
        insertWaypointContext = null;
        openEditImagesDialogForExistingWaypoint(id);
      });
      insertWaypointDialog.addEventListener("click", (e) => {
        if (e.target === insertWaypointDialog) insertWaypointDialog.close();
      });
    }

    // ---- Links-dialog (rediger et waypoints eksisterende links) ----
    const editImagesDialog = el("edit-images-dialog");
    if (editImagesDialog) {
      el("edit-images-dialog-close").addEventListener("click", () => editImagesDialog.close());
      el("btn-save-edit-images").addEventListener("click", saveEditImagesDialog);
      const deleteImagesWaypointBtn = el("btn-delete-edit-images-waypoint");
      if (deleteImagesWaypointBtn) deleteImagesWaypointBtn.addEventListener("click", deleteWaypointFromImagesDialog);
      editImagesDialog.addEventListener("click", (e) => {
        if (e.target === editImagesDialog) editImagesDialog.close();
      });
    }

    // ---- Metadata-dialog ----
    const editMetaDialog = el("edit-meta-dialog");
    el("edit-meta-dialog-close").addEventListener("click", () => editMetaDialog.close());
    el("btn-save-meta-dialog").addEventListener("click", () => {
      applyMeta(el("meta-title").value.trim(), el("meta-description").value.trim());
      editMetaDialog.close();
    });
    editMetaDialog.addEventListener("click", (e) => {
      if (e.target === editMetaDialog) editMetaDialog.close();
    });

    // ---- Hjælp-dialog ----
    const helpDialog = el("help-dialog");
    const btnCloseHelp = el("btn-close-help");

    // ---- Menuen (☰) ----
    const btnMenu = el("btn-menu");
    const menu = el("editor-menu");
    function setMenuOpen(open) {
      menu.hidden = !open;
      btnMenu.setAttribute("aria-expanded", open ? "true" : "false");
      if (open) {
        menu.querySelector('[data-menu="share"]').hidden = !GpxFile.canShare();
        menu.querySelectorAll('[data-menu="strip"], [data-menu="ele"], [data-menu="thin"]').forEach((b) => {
          b.disabled = !state || countPoints() === 0;
        });
        menu.querySelector('[data-menu="mergeall"]').hidden = !state || fileStageTops().length < 2;
      }
    }
    btnMenu.addEventListener("click", (e) => {
      e.stopPropagation();
      setMenuOpen(menu.hidden);
    });
    document.addEventListener("click", (e) => {
      if (!menu.hidden && !menu.contains(e.target)) setMenuOpen(false);
    });
    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape" && !menu.hidden) {
        setMenuOpen(false);
        btnMenu.focus();
      }
    });
    const menuActions = {
      saveas: () => saveToDevice(true),
      share: shareFile,
      meta: openMetaDialog,
      strip: openStripDialog,
      ele: openEleDialog,
      thin: openThinTool,
      mergeall: mergeAllStages,
      help: () => helpDialog.showModal(),
      about: () => aboutDialog.showModal()
    };
    const aboutDialog = el("about-dialog");
    el("about-dialog-close").addEventListener("click", () => aboutDialog.close());
    aboutDialog.addEventListener("click", (e) => {
      if (e.target === aboutDialog) aboutDialog.close();
    });
    menu.querySelectorAll("[data-menu]").forEach((item) => {
      item.addEventListener("click", () => {
        setMenuOpen(false);
        menuActions[item.getAttribute("data-menu")]();
      });
    });

    // ---- Værktøjsdialoger ----
    const stripDialog = el("strip-dialog");
    el("strip-dialog-close").addEventListener("click", () => stripDialog.close());
    stripDialog.addEventListener("click", (e) => {
      if (e.target === stripDialog) stripDialog.close();
    });
    const eleDialog = el("ele-dialog");
    el("ele-dialog-close").addEventListener("click", () => {
      if (!eleBusy) eleDialog.close();
    });
    eleDialog.addEventListener("click", (e) => {
      if (e.target === eleDialog && !eleBusy) eleDialog.close();
    });
    eleDialog.addEventListener("cancel", (e) => {
      if (eleBusy) e.preventDefault(); // Esc, mens højderne hentes
    });
    el("ele-fetch").addEventListener("click", fetchEle);
    el("ele-delete").addEventListener("click", deleteEle);

    const btnUndo = el("btn-undo");
    const btnRedo = el("btn-redo");
    if (btnUndo) btnUndo.addEventListener("click", performUndo);
    if (btnRedo) btnRedo.addEventListener("click", performRedo);

    if (btnCloseHelp && helpDialog) {
      btnCloseHelp.addEventListener("click", () => helpDialog.close());
    }
    if (helpDialog) {
      helpDialog.addEventListener("click", (e) => {
        if (e.target === helpDialog) {
          helpDialog.close();
        }
      });
    }

    window.addEventListener("keydown", (e) => {
      // Ctrl+S og Ctrl+O virker også, mens man skriver i et felt.
      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey) {
        const k = e.key.toLowerCase();
        if (k === "s") {
          e.preventDefault();
          saveToDevice(false);
          return;
        }
        if (k === "o") {
          e.preventDefault();
          openFromDevice();
          return;
        }
      }
      if (["INPUT", "TEXTAREA"].includes(document.activeElement.tagName)) return;

      if (e.ctrlKey || e.metaKey) {
        if (e.key.toLowerCase() === "z") {
          e.preventDefault();
          if (e.shiftKey) performRedo();
          else performUndo();
        } else if (e.key.toLowerCase() === "y") {
          e.preventDefault();
          performRedo();
        }
      }
    });

    // Telefoner kan lukke en side i baggrunden uden varsel (og i appen
    // kommer der ingen beforeunload), så kladden gemmes med det samme, når
    // siden skjules.
    // Fanens session gemmes også her (og ved pagehide, som kommer ved
    // Opdater og ved tilbage/frem).
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "hidden") {
        saveDraft();
        saveSession();
      }
    });
    window.addEventListener("pagehide", saveSession);

    window.addEventListener("beforeunload", (e) => {
      if (isAnyDirty()) {
        e.preventDefault();
        e.returnValue = "";
      }
    });
  }

  // ---------- Træk en fil ind på siden ----------
  function bindDropZone() {
    const overlay = el("drop-overlay");
    let depth = 0;
    const hasFiles = (e) => e.dataTransfer && Array.from(e.dataTransfer.types || []).includes("Files");
    window.addEventListener("dragenter", (e) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      depth++;
      overlay.hidden = false;
    });
    window.addEventListener("dragover", (e) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = "copy";
    });
    window.addEventListener("dragleave", (e) => {
      if (!hasFiles(e)) return;
      depth = Math.max(0, depth - 1);
      if (depth === 0) overlay.hidden = true;
    });
    window.addEventListener("drop", async (e) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      depth = 0;
      overlay.hidden = true;
      const item = e.dataTransfer.items && e.dataTransfer.items[0];
      const file = e.dataTransfer.files && e.dataTransfer.files[0];
      if (!file) return;
      if (!confirmDiscard()) return;
      // I Chrome/Edge kan en sluppet fil give et handle, så Gem kan skrive
      // direkte i den.
      let handle = null;
      try {
        if (item && item.getAsFileSystemHandle) {
          const h = await item.getAsFileSystemHandle();
          if (h && h.kind === "file") handle = h;
        }
      } catch (err) {
        handle = null;
      }
      const loaded = await GpxFile.readFile(file);
      loaded.handle = handle;
      await loadFile(loaded);
    });
  }

  // ---------- Start ----------
  document.addEventListener("DOMContentLoaded", async () => {
    initMap();
    bindUI();
    startNewRoute();

    // Opdater / tilbage-frem: fanens fil åbnes igen (med evt. ugemte
    // ændringer), og der spørges ikke om kladden.
    if (await restoreSession()) return;

    // En kladde fra sidst (siden blev lukket med ugemte ændringer).
    const draft = readDraft();
    if (draft) {
      const when = new Date(draft.time).toLocaleString(loc(), { dateStyle: "short", timeStyle: "short" });
      const msg = draft.name
        ? t("Du har ugemte ændringer i \"{name}\" fra {tid}. Vil du gendanne dem?", { name: draft.name, tid: when })
        : t("Du har ugemte ændringer i en ny rute fra {tid}. Vil du gendanne dem?", { tid: when });
      if (window.confirm(msg + "\n\n" + t("Vælger du Annuller, slettes kladden."))) {
        try {
          loadState(parseGPX(draft.xml), draft.name || null);
          everSaved = false;
          markDirty();
          updateTitleLabel();
          setStatus(t("Kladden er gendannet. Tryk Gem for at gemme den som fil"));
        } catch (e) {
          clearDraft();
          setStatus(t("Kladden kunne ikke læses og er slettet."));
        }
      } else {
        clearDraft();
      }
    }
  });
})();
