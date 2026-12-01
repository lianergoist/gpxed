/* ------------------------------------------------------------------
   GPXed — a GPX editor that works on local files

   Works directly on a GPX file on the user's own device: the file is
   opened, edited and saved again through GpxFile (file.js). Nothing is
   sent to a server (except map tiles and, if the user asks for it, the
   coordinates for elevation lookups).

   Based on the GPX editor from MitSpor. Differences:
   - No login, no platform: Save writes the file on the device.
   - "Edit metadata" edits the file's own <metadata> (name/description).
   - Selections and stages are saved as new files instead of new routes.
   - Images and new links cannot be inserted. Existing waypoint <link>s
     are kept when the file is saved, and can be viewed, reordered and removed.
   - Unsaved changes are kept continuously as a draft in localStorage and
     can be restored if the page is closed by accident.
   - New, hand-drawn points do NOT get a timestamp.
   - If a file has more than THIN_SUGGEST_POINTS points, the user is asked
     about thinning before it is drawn (see askThin()).
------------------------------------------------------------------- */

(function () {
  "use strict";

  // ---------- Global state ----------
  let map, trackLayer, wptLayer;
  let wptMarkers = {};
  let state = null;
  let historyStack = [];
  let redoStack = [];
  const MAX_HISTORY = 50;
  let geometryDirty = false; // changes to geometry/waypoints since the last save
  // What a click on the map does: "route" draws the route, "waypoint" places a
  // waypoint anywhere, "select" selects a stretch (see the mode picker
  // btn-edit-mode and the selection further down).
  let editMode = "route";
  let suppressNextMapClick = false; // see map.on("click") and the mode picker
  // The selection: id of the first and last point (b is null until the second
  // point is chosen). Point ids change on undo, so it is reset there.
  let selection = { a: null, b: null };
  // Split mode: the split points (point id -> "at" = the point ends one
  // stage and starts the next, "before" = a new stage starts at the point,
  // used for the file's own tracks). Has its own undo history, which
  // Undo/Redo use in split mode. Reset when the point ids change
  // (undo of another change, loading).
  let splitCuts = new Map();
  let splitUndo = [];
  let splitRedo = [];
  let currentFilename = null; // the file's name (for Save and the title at the top)
  let fileHandle = null; // File System Access handle, when the file can be saved over itself
  let everSaved = false; // the file exists on the device (opened from there or saved at least once)
  const DRAFT_KEY = "gpxed-draft";
  const OLD_DRAFT_KEY = "gpxed-kladde"; // before 2026-12; still read
  const SESSION_KEY = "gpxed-session";
  const THIN_SUGGEST_POINTS = 2000;

  function setRouteTitleLabel(title) {
    const label = el("route-title-label");
    if (!label) return;
    label.textContent = title || t("New route (not saved yet)");
    label.title = title || "";
    document.title = (title ? title + " – " : "") + "GPXed";
  }
  let idCounter = 1;

  const el = (id) => document.getElementById(id);
  // Translation (i18n.js): the English text is the key.
  const t = (text, params) => window.I18N.t(text, params);
  const loc = () => window.I18N.locale();
  const fmtNum = (n, decimals) => Number(n).toLocaleString(loc(), { minimumFractionDigits: decimals, maximumFractionDigits: decimals });

  function nextId() {
    return "p" + (idCounter++);
  }

  // The message is shown in the line below the toolbar, together with the
  // route's number of points and length.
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
      statsText = "· " + t("{n} points", { n: fmtNum(countPoints(), 0) }) + " · " + formatKm(totalMeters);
    }
    el("route-stats").textContent = statsText;
    el("status").textContent = msg || "";
  }

  // ---------- History ----------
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
      undoSplitCut(splitUndo, splitRedo, "Undone");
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
      // Nothing more to undo — we are back at the starting point, so the
      // Save button should be green again, not red.
      markAllSaved();
    } else {
      markDirty();
    }

    setStatus(t("Last action undone"));
  }

  function performRedo() {
    if (editMode === "split") {
      undoSplitCut(splitRedo, splitUndo, "Redone");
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
    setStatus(t("Action redone"));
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

  // ---------- Map init ----------
  let tileLayer = null;

  // OSM attribution (required) and a link to report map errors (recommended).
  function osmAttribution() {
    const osm = '<a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a>';
    return "&copy; " + t("{osm} contributors", { osm }) +
      ' · <a href="https://www.openstreetmap.org/fixthemap" target="_blank" rel="noopener">' + escapeHtml(t("Map error?")) + "</a>";
  }

  function initMap() {
    map = L.map("map").setView([55.8559, 9.8773], 13);
    // The line above the map gets taller when a message wraps onto several
    // lines, and the map thus shorter — so Leaflet needs to be told.
    if (window.ResizeObserver) {
      new ResizeObserver(() => map.invalidateSize({ pan: false })).observe(el("map"));
    }
    // Tiles are cached locally according to OSM's rules (see tilecache.js).
    const cfg = window.GPXED_CONFIG || {};
    const tileOptions = {
      maxZoom: cfg.tileMaxZoom || 19,
      attribution: cfg.tileAttribution || osmAttribution()
    };
    if (cfg.tileReferrerPolicy) tileOptions.referrerPolicy = cfg.tileReferrerPolicy;
    const tileUrl = cfg.tileUrl || "https://tile.openstreetmap.org/{z}/{x}/{y}.png";
    tileLayer = (L.tileLayer.cached ? L.tileLayer.cached(tileUrl, tileOptions) : L.tileLayer(tileUrl, tileOptions)).addTo(map);

    // The mode picker sits on the map itself (by the zoom buttons), not in
    // the toolbar — it should be visible right where you click while
    // working with the map. The button shows the current mode and opens a
    // list of the modes.
    const EditModeControl = L.Control.extend({
      options: { position: "topleft" },
      onAdd: function () {
        const wrap = L.DomUtil.create("div", "edit-mode-control");
        const btn = L.DomUtil.create("button", "waypoint-mode-map-btn", wrap);
        btn.type = "button";
        btn.id = "btn-edit-mode";
        btn.title = t("Choose what a click on the map does");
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

    // A click on the map adds a new track point at the end of the route —
    // UNLESS waypoint mode is on, where a click instead places a
    // free-standing waypoint at the clicked spot, independent of the
    // route's geometry (see btn-waypoint-mode).
    // IMPORTANT: new, hand-drawn track points do NOT get a timestamp —
    // it would give a misleading/impossible speed, since the time would
    // only reflect how fast you clicked around the map.
    map.on("click", (e) => {
      if (!state) return;

      // A click on the "Route/Waypoint mode" button (a Leaflet
      // control on top of the map) seems to reach the map's own
      // click handler, EVEN THOUGH disableClickPropagation() is set on
      // the button — hence this explicit, state-based safety net
      // instead: the button's own click handler sets
      // suppressNextMapClick, and here (only) the very first map
      // click afterwards is swallowed, however it got here.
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
        // The same small menu as on a track point (Insert waypoint),
        // just without "Delete point". The waypoint is created when the dialog is saved.
        openFreeWaypointPopup(e.latlng);
        setStatus(t("Give the waypoint a name. Click somewhere else to place more, or choose Route mode to continue drawing the route."));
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
        time: null // deliberately no timestamp on hand-drawn points
      };

      newPt.node = createPointNode(currentSegment, newPt.lat, newPt.lon, newPt.ele, newPt.time);
      insertPointNode(currentSegment, newPt.node, currentSegment.length);
      currentSegment.push(newPt);

      markDirty();
      render();
      setStatus(t("Track point added at the end of the route"));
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

  // The order of a <wpt>'s children in GPX 1.1. A new <name> or <desc>
  // must come before e.g. <link>, otherwise the file is not valid GPX.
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

  // A segment is either a <trkseg> with <trkpt> (track) or an <rte> with
  // <rtept> (route). New points get the same type as the segment, so the
  // file is saved in the format it was loaded in.
  function makeSegment(node, pointTag) {
    const seg = [];
    seg.node = node;
    seg.pointTag = pointTag;
    return seg;
  }

  // Segment for the first point when the route has no points (new route,
  // or all points deleted). An empty <trkseg> or <rte> that already exists
  // in the file is reused, so a route does not turn into a <trk>.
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

  // Inserts a point at position index in the segment. At the end of the
  // segment it goes right after the last point so far (not after e.g. <extensions>).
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
      console.error("GPX parser error:", err.textContent);
      throw new Error(t("Could not parse the GPX file. See the console (F12) for details."));
    }

    const ns = xml.documentElement.namespaceURI || "http://www.topografix.com/GPX/1/1";

    // Tracks (<trkseg>/<trkpt>) and routes (<rte>/<rtept>) are both read as
    // segments, in the order they appear in the file.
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

  // If there is a <bounds> in <metadata>, it is updated to the current
  // points and waypoints, so it does not show the route's old extent.
  // No <bounds> is added if the file did not have one.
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

  // XML declaration at the top and on its own line.
  function withXmlDeclaration(out) {
    if (!out.startsWith("<?xml")) return '<?xml version="1.0" encoding="UTF-8"?>\n' + out;
    return out.replace(/^(<\?xml[^>]*\?>)(?!\n)/, "$1\n");
  }

  function serializeGPX(st) {
    updateMetadataBounds(st);
    return withXmlDeclaration(new XMLSerializer().serializeToString(st.xml));
  }

  // All changes to the file are tracked here (metadata too).
  function markDirty() {
    geometryDirty = true;
    updateSaveButtonState();
    scheduleDraftSave();
  }

  // Draft: unsaved changes are kept continuously in the browser, so they can
  // be restored if the page is closed or the phone drops it from memory.
  // Only one draft; it is deleted when the file is saved.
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
      /* too large or storage unavailable: no draft */
    }
  }

  function clearDraft() {
    clearTimeout(draftTimer);
    try {
      localStorage.removeItem(DRAFT_KEY);
      localStorage.removeItem(OLD_DRAFT_KEY);
    } catch (e) {
      /* not critical */
    }
  }

  function readDraft() {
    try {
      const d = JSON.parse(localStorage.getItem(DRAFT_KEY) || localStorage.getItem(OLD_DRAFT_KEY) || "null");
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

  // ---------- Tab session ----------
  // The open file is remembered in the tab's sessionStorage (even without
  // changes), so it is still there after Reload and on back/forward in the
  // browser. When the tab is closed it is forgotten (unsaved changes are
  // still in the draft). The file's handle (Chrome/Edge) cannot go in
  // sessionStorage and is kept in IndexedDB under the tab's id, so Save can still write over the file.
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

  // Stores (or removes, handle = null) the tab's handle. Handles from tabs
  // not used for a week are cleaned up.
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
      /* not critical: Save then asks for a file name */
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

  // If there is nothing to remember (an empty, new route), the session is removed.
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
        // The app's handle is a plain object ({ native, path }).
        nativeHandle: fileHandle && fileHandle.native ? fileHandle : null,
        view: c ? { lat: c.lat, lng: c.lng, zoom: map.getZoom() } : null
      }));
    } catch (e) {
      /* too large or storage unavailable: the file has to be opened again */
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

  // Reopens the tab's file. Returns true if it succeeded.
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
      ? t("{name} reopened", { name: sess.name })
      : t("The route has been reopened"));
    return true;
  }

  function isAnyDirty() {
    return geometryDirty;
  }

  function updateSaveButtonState() {
    const btn = el("btn-save-server");
    btn.disabled = !state;
    btn.classList.toggle("save-dirty", geometryDirty);
    // Green ("saved") only makes sense for a file that exists on the device.
    btn.classList.toggle("save-clean", !geometryDirty && everSaved);
    btn.title = geometryDirty
      ? t("There are unsaved changes (Ctrl+S)")
      : (everSaved ? t("The file is saved") : t("The file has not been saved yet"));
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

    // Several stages (<trk>/<rte>) in the file: the dots get the stage's colour
    // (outside split mode), as in MitSpor's group view.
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
        // In split mode the stages are drawn in their own colours (further down).
        // Several stages in the file: each stage in its own colour.
        if (!splitting) {
          const color = segStage >= 0 ? stageColor(segStage) : "#2563eb";
          L.polyline(latlngs, { color, weight: 3, opacity: 0.8, pane: "trackPane" }).addTo(trackLayer);
        }
        // The selected stretch is drawn on top, in green (orange is waypoints).
        selectedRuns(seg, selected).forEach((run) => {
          L.polyline(run, { color: "#16a34a", weight: 6, opacity: 0.9, pane: "trackPane", interactive: false }).addTo(trackLayer);
        });
        L.polyline(latlngs, { weight: 16, opacity: 0, interactive: true, pane: "trackPane" })
          .addTo(trackLayer)
          .on("click", (e) => {
            L.DomEvent.stopPropagation(e);
            // In select and split mode a click on the line does not insert a point.
            if (selecting || splitting) {
              setStatus(selecting ? selectionHint() : splitHint());
              return;
            }
            insertTrackpointOnSegment(seg, e.layerPoint);
          });
      }

      seg.forEach((p) => {
        // In select and split mode the points cannot be dragged; a
        // tap selects or sets/removes a split point.
        const marker = L.marker([p.lat, p.lon], {
          icon: splitting && splitCuts.has(p.id) ? splitIcon : (selected.has(p.id) ? selectedIcon : pointIcon),
          draggable: !selecting && !splitting,
          pane: "trackMarkerPane"
        }).addTo(trackLayer);

        // Double-click shows info about the point. In select and split mode
        // the points are redrawn after every click, so there two clicks on
        // the same point are recognised in pointClick() instead.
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
          setStatus(t("Track point moved"));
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

      // A click on an existing waypoint opens the relevant dialog
      // directly — a purple dot (has links) opens the links dialog,
      // an orange dot (text only) opens the text dialog. No
      // intermediate Leaflet popup any more.
      const openWaypointDialog = () => {
        if (hasImage) {
          openEditImagesDialogForExistingWaypoint(w.id);
        } else {
          openEditWaypointTextDialog(w.id);
        }
      };
      marker.on("click", openWaypointDialog);

      // Waypoints can be dragged to a new position, just like track points —
      // whether they were placed on a track point or (in waypoint mode)
      // anywhere on the map. A small drag (below the threshold) counts
      // as a click: the waypoint jumps back and the dialog opens, because
      // Leaflet does not send a click once the marker has been dragged.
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
        setStatus(t("Waypoint moved"));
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

  // ---------- Selection ----------
  // The modes in the mode picker on the map.
  const EDIT_MODES = [
    // label and hint are translated when shown (editModeItemHtml()).
    { key: "route", icon: "🔵", label: "Route mode", hint: "Clicks draw the route" },
    { key: "waypoint", icon: "📍", label: "Waypoint mode", hint: "Clicks place a waypoint" },
    { key: "select", icon: "🟢", label: "Selection mode", hint: "Tap two points" },
    { key: "split", icon: "✂️", label: "Split mode", hint: "Split the route into stages" }
  ];

  function editModeItemHtml(m) {
    return `<span aria-hidden="true">${m.icon}</span> <span><strong>${escapeHtml(t(m.label))}</strong><small>${escapeHtml(t(m.hint))}</small></span>`;
  }

  // All points in file order, with the segment's index.
  function flatPoints() {
    const out = [];
    state.segments.forEach((seg, segIndex) => {
      seg.forEach((p) => out.push({ p, segIndex }));
    });
    return out;
  }

  // The selected points in order (also when the last point comes before
  // the first). Only the first point chosen = that single point.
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

  // Contiguous selected pieces of the segment (for the green line).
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
    if (!selection.a) return t("Selection mode: tap the first point of the section.");
    if (!selection.b) return t("Tap the last point of the section.");
    return t("The section is selected. Tap another point to start a new selection.");
  }

  function selectPoint(id) {
    if (!selection.a || selection.b) {
      selection = { a: id, b: null };
    } else if (id === selection.a) {
      selection = { a: null, b: null }; // same point again: undo the first tap
    } else {
      selection.b = id;
    }
    render._hasFitBounds = true;
    render();
    setStatus(selectionHint());
  }

  // Distance along the route (m) for the points in order. No distance is
  // counted between two segments, as in the line below the toolbar.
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
    el("selection-summary").textContent = t("{n} points", { n: fmtNum(pts.length, 0) }) + " · " + formatKm(cum[cum.length - 1]);
    el("btn-selection-save").disabled = pts.length < 2;
  }

  // "Delete" in the selection bar: removes the selected points from the route (e.g. a
  // car ride at the end, or a detour). One Undo step; nothing is saved until
  // Save is pressed. Waypoints are not touched. The route must keep at least 2 points.
  function deleteSelection() {
    const pts = editMode === "select" && selection.b ? selectedPoints() : [];
    if (pts.length === 0) return;
    if (countPoints() - pts.length < 2) {
      window.alert(t("The route must keep at least two points. Select a shorter section."));
      return;
    }
    const cum = selectionDistances(pts);
    const antal = fmtNum(pts.length, 0);
    if (!window.confirm(t("Delete the {n} selected points ({km})?", { n: antal, km: formatKm(cum[cum.length - 1]) }) + "\n\n" + t("You can undo with Undo, and nothing is saved until you press Save."))) return;

    pushHistory();
    const ids = new Set(pts.map((x) => x.p.id));
    state.segments.forEach((seg) => {
      for (let i = seg.length - 1; i >= 0; i--) {
        if (ids.has(seg[i].id)) {
          seg[i].node.remove();
          seg.splice(i, 1);
        }
      }
      // A track segment without points is removed from the file entirely.
      if (seg.length === 0 && seg.node && seg.node.localName === "trkseg") seg.node.remove();
    });
    state.segments = state.segments.filter((seg) => seg.length > 0);
    selection = { a: null, b: null };
    markDirty();
    render._hasFitBounds = true;
    render();
    updateSelectionBar();
    setStatus(t("{n} points deleted. Press Save to save the change.", { n: antal }));
  }

  // ---- Statistics for the selection ----
  // Same rules as MitSpor's route view: a piece is "moving" at
  // 0.5 m/s or more, and max speed is measured over at least 5 seconds.
  const MOVING_MIN_SPEED = 0.5;
  const SPEED_WINDOW_SECONDS = 5;

  function formatDuration(seconds) {
    seconds = Math.round(seconds);
    const h = Math.floor(seconds / 3600);
    const m = Math.floor((seconds % 3600) / 60);
    const sec = seconds % 60;
    return (h > 0 ? h + t("h") + " " : "") + m + "m " + sec + "s";
  }

  function formatSpeed(mps) {
    return fmtNum(mps * 3.6, 1) + " " + t("km/h");
  }

  // Number from a field in the point's <extensions> (e.g. heart rate), or null.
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
      [t("Points"), fmtNum(pts.length, 0)],
      [t("Distance"), formatKm(cum[cum.length - 1])]
    ];

    // Time and speed
    const times = pts.map((x) => {
      const t = x.p.time ? Date.parse(x.p.time) : NaN;
      return Number.isNaN(t) ? null : t / 1000;
    });
    const withTime = times.map((t, i) => (t === null ? -1 : i)).filter((i) => i >= 0);
    if (withTime.length >= 2) {
      const first = withTime[0], last = withTime[withTime.length - 1];
      const total = times[last] - times[first];
      const dist = cum[last] - cum[first];
      let movingTime = 0, movingDist = 0, maxSpeed = null, ws = 0; // ws: window start in withTime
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
        // Smoothed speed over at least SPEED_WINDOW_SECONDS backwards.
        while (ws < k - 1 && times[i] - times[withTime[ws + 1]] >= SPEED_WINDOW_SECONDS) ws++;
        const wdt = times[i] - times[withTime[ws]];
        if (wdt >= SPEED_WINDOW_SECONDS) {
          const w = (cum[i] - cum[withTime[ws]]) / wdt;
          if (maxSpeed === null || w > maxSpeed) maxSpeed = w;
        }
      }
      if (total > 0) {
        rows.push([t("Time"), formatDuration(total)]);
        rows.push([t("Moving time"), formatDuration(movingTime)]);
        rows.push([t("Average"), formatSpeed(dist / total)]);
        rows.push([t("Moving average"), movingTime > 0 ? formatSpeed(movingDist / movingTime) : "–"]);
        if (maxSpeed !== null) rows.push([t("Max speed"), formatSpeed(maxSpeed)]);
      }
    }

    // Elevation (as in "Edit elevation data": only between neighbouring points with elevation in the same segment)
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
      rows.push([t("Lowest point"), m(minEle)]);
      rows.push([t("Highest point"), m(maxEle)]);
      rows.push([t("Total ascent"), m(gain)]);
      rows.push([t("Total descent"), m(loss)]);
    }

    // Heart rate, cadence and power: average and maximum
    [
      ["Heart rate", ["hr", "heartrate"], "bpm"],
      ["Cadence", ["cad", "cadence"], "rpm"],
      ["Power", ["power"], "W"]
    ].forEach(([label, names, unit]) => {
      const vals = pts.map((x) => extensionNumber(x.p.node, names)).filter((v) => v !== null);
      if (!vals.length) return;
      const avg = vals.reduce((a, b) => a + b, 0) / vals.length;
      rows.push([t("{field}, avg.", { field: t(label) }), Math.round(avg) + " " + t(unit)]);
      rows.push([t("{field}, max.", { field: t(label) }), Math.round(Math.max(...vals)) + " " + t(unit)]);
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

  // ---------- Info about one point (double-click) ----------
  function pointTime(x) {
    const t = x.p.time ? Date.parse(x.p.time) : NaN;
    return Number.isNaN(t) ? null : t / 1000;
  }

  // The speed at point i: over at least SPEED_WINDOW_SECONDS backwards in the same
  // segment (like max speed in the selection statistics), otherwise forwards.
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
    const rows = [[t("Point"), t("{a} of {b}", { a: fmtNum(i + 1, 0), b: fmtNum(flat.length, 0) })]];
    const segCount = state.segments.filter((seg) => seg.length).length;
    if (segCount > 1) {
      const segNo = state.segments.slice(0, x.segIndex + 1).filter((seg) => seg.length).length;
      rows.push([t("Segment"), t("{a} of {b}", { a: segNo, b: segCount })]);
    }
    rows.push([t("Distance from start"), formatKm(cum[i])]);
    rows.push([t("Distance to end"), formatKm(cum[cum.length - 1] - cum[i])]);

    const ele = x.p.ele === null || x.p.ele === "" ? NaN : parseFloat(x.p.ele);
    if (!Number.isNaN(ele)) rows.push([t("Elevation"), fmtNum(Math.round(ele), 0) + " m"]);

    const tt = pointTime(x);
    if (tt !== null) {
      rows.push([t("Time of day"), new Date(tt * 1000).toLocaleString(loc(), { dateStyle: "short", timeStyle: "medium" })]);
      const first = flat.find((y) => pointTime(y) !== null);
      if (first && first !== x) rows.push([t("Time from start"), formatDuration(tt - pointTime(first))]);
      const speed = pointSpeed(flat, cum, i);
      if (speed !== null) rows.push([t("Speed"), formatSpeed(speed)]);
    }

    [
      ["Heart rate", ["hr", "heartrate"], "bpm"],
      ["Cadence", ["cad", "cadence"], "rpm"],
      ["Power", ["power"], "W"]
    ].forEach(([label, names, unit]) => {
      const v = extensionNumber(x.p.node, names);
      if (v !== null) rows.push([t(label), Math.round(v) + " " + t(unit)]);
    });

    rows.push([t("Coordinates"), `${x.p.lat.toFixed(6)}, ${x.p.lon.toFixed(6)}`]);
    return rows;
  }

  // Click on a point in select and split mode. If another click on the same
  // point comes within DOUBLE_CLICK_MS, it is a double-click: the first
  // click is undone and info about the point is shown. apply() performs the
  // click and returns a function that undoes it.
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

  // The title for new files: the file's <metadata><name>, otherwise the file name.
  function currentRouteTitle() {
    return docTitle() || (currentFilename || "").replace(/\.gpx$/i, "") || t("New route");
  }

  function openSaveSelectionDialog() {
    const pts = selectedPoints();
    if (pts.length < 2) return;
    el("save-selection-errors").hidden = true;
    el("btn-save-selection").disabled = false;
    el("save-selection-title").value = currentRouteTitle() + " " + t("(excerpt)");
    el("save-selection-text").textContent =
      t("{n} points will be saved in a new GPX file. The file you are editing is not changed.", { n: fmtNum(pts.length, 0) });
    el("save-selection-dialog").showModal();
  }

  // A new GPX file with the selected points. The file's other content
  // (namespaces, extensions on the points) is kept; waypoints, metadata and
  // other tracks are not included. Points from an <rte> become <trkpt>.
  function selectionGpx(pts, title) {
    return partGpx(pts, title, [], false);
  }

  // A new GPX file with the points pts (from flatPoints()) and waypoints wpts.
  // keepRte: points from an <rte> stay in an <rte> (otherwise <trkpt>).
  function partGpx(pts, title, wpts, keepRte) {
    const doc = state.xml.cloneNode(true);
    const root = doc.documentElement;
    const ns = state.ns;
    Array.from(root.children)
      .filter((c) => ["metadata", "wpt", "rte", "trk"].includes(c.localName))
      .forEach((c) => c.remove());
    // <extensions> at root level must be last in the file; the order is wpt, rte, trk.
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
      errors.textContent = t("Enter a title.");
      errors.hidden = false;
      return;
    }
    const btn = el("btn-save-selection");
    btn.disabled = true;
    try {
      const result = await GpxFile.saveAs(selectionGpx(pts, title), title);
      if (!result) {
        btn.disabled = false;
        return; // cancelled
      }
      el("save-selection-dialog").close();
      setStatus(result.message || t("The excerpt has been saved as \"{name}\"", { name: result.name }));
    } catch (e) {
      errors.textContent = t("The file could not be saved: {error}", { error: e.message || e });
      errors.hidden = false;
      btn.disabled = false;
    }
  }

  // ---------- Split mode ----------
  // The route is split into stages at split points. "Save the stages" saves each
  // stage as its own GPX file; the open file is not changed.
  // No green (the selection) and no orange/purple (waypoints).
  const STAGE_COLORS = ["#2563eb", "#dc2626", "#0891b2", "#db2777", "#1e293b", "#92400e", "#7c3aed", "#0f766e"];

  function stageColor(i) {
    return STAGE_COLORS[i % STAGE_COLORS.length];
  }

  // The file's stages: each <trk> and each <rte> with points is one stage.
  // If the file has at least two, a function segment -> stage index
  // (0, 1, ...) is returned; otherwise null (everything is drawn in the usual blue).
  function fileStageIndex() {
    const tops = fileStageTops();
    if (tops.length < 2) return null;
    return (seg) => tops.indexOf(segmentTop(seg));
  }

  // The segment's stage element: the <rte> itself, or the <trk> a <trkseg> is in.
  function segmentTop(seg) {
    if (!seg || !seg.node) return null;
    return seg.node.localName === "rte" ? seg.node : seg.node.parentNode;
  }

  // The file's stages (<trk>/<rte> with points) in file order.
  function fileStageTops() {
    const tops = [];
    state.segments.forEach((seg) => {
      if (!seg.length) return;
      const top = segmentTop(seg);
      if (top && !tops.includes(top)) tops.push(top);
    });
    return tops;
  }

  // Is the point first or last in a stage that can be merged with the stage
  // before/after? Returns { prev, next }: the stage index to merge with, or -1.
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

  // Merges stage k+1 into stage k in the XML: the points are appended to
  // stage k's last segment (one continuous line), any further segments
  // are moved along, and the empty element is removed. Stage k keeps its
  // name and description. A <trk> and an <rte> cannot be merged.
  // Returns true if the stages were merged.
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

    // If the split point is in both stages (as when the editor splits "at" a
    // point), it is only included once.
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

  // After a change to the XML's structure the segments are read again.
  function reparseAfterStructureChange() {
    const xmlStr = new XMLSerializer().serializeToString(state.xml);
    restoreStateFromXml(xmlStr, currentFilename, false);
    render._hasFitBounds = true;
  }

  // Remove the split between stage k and k+1.
  function mergeStageWithNext(k) {
    const tops = fileStageTops();
    if (k < 0 || k + 1 >= tops.length) return;
    if (tops[k].localName !== tops[k + 1].localName) {
      map.closePopup();
      setStatus(t("A track and a route cannot be merged into one stage."));
      return;
    }
    pushHistory();
    mergeStageNodes(tops[k], tops[k + 1]);
    reparseAfterStructureChange();
    markDirty();
    map.closePopup();
    render();
    setStatus(t("Stages {a} and {b} merged", { a: k + 1, b: k + 2 }));
  }

  // Remove all splits: each stage is merged with the previous one if they are
  // of the same kind (<trk>/<rte>).
  function mergeAllStages() {
    if (!state) return;
    const tops = fileStageTops();
    if (tops.length < 2) {
      setStatus(t("The file has only one stage."));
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
      setStatus(t("A track and a route cannot be merged into one stage."));
      return;
    }
    reparseAfterStructureChange();
    markDirty();
    render();
    setStatus(kept
      ? t("The stages have been merged. Tracks and routes are kept apart ({n} stages left).", { n: kept + 1 })
      : t("All stages merged into one"));
  }

  function resetSplit() {
    splitCuts = new Map();
    splitUndo = [];
    splitRedo = [];
    updateUndoRedoButtons();
  }

  // The stages as lists of points from flatPoints(). At an "at" split point
  // the point is in both stages, unless it is the first or last point
  // in its segment (then there would be a segment with a single point).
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

  // The stage's points split per segment (for the lines on the map).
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
    if (!state || countPoints() < 2) return t("Split mode: the route has too few points to be split.");
    const n = splitStages().length;
    if (n <= 1) return t("Split mode: tap the points where a new stage should begin.");
    return t("The route is split into {n} stages. Tap a split point again to remove it.", { n });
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
      setStatus(t("The first and last points of the route cannot be split points."));
      return;
    }
    changeSplitCuts(() => {
      if (splitCuts.has(id)) splitCuts.delete(id);
      else splitCuts.set(id, "at");
    });
  }

  // Split at the file's own tracks/segments: a new stage at each segment.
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
    el("split-summary").textContent = n <= 1 ? t("No split points") : t("{n} stages", { n });
    el("btn-split-save").disabled = n <= 1;
    el("btn-split-clear").disabled = splitCuts.size === 0;
    el("btn-split-segments").hidden = state.segments.filter((seg) => seg.length).length <= 1;
  }

  // Each waypoint goes into the stage whose track is closest.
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
        t("Stage {n}", { n: j + 1 }) + " · " + formatKm(stageDistance(part)) + " · " + t("{n} points", { n: fmtNum(part.length, 0) })
      ));
      const input = document.createElement("input");
      input.type = "text";
      input.maxLength = 200;
      input.value = `${title} – ${t("stage {n}", { n: j + 1 })}`;
      input.setAttribute("data-split-part", String(j));
      label.appendChild(head);
      label.appendChild(input);
      li.appendChild(label);
      list.appendChild(li);
    });
    el("split-dialog").showModal();
  }

  // Each stage is saved as its own file. With a file picker (Chrome/Edge)
  // the user is asked for a location per file; otherwise they are downloaded.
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
      fail(t("The stages have changed. Close the dialog and try again."));
      return;
    }
    const titles = inputs.map((inp) => inp.value.trim());
    const noTitle = titles.findIndex((t) => t.length < 1);
    if (noTitle !== -1) {
      fail(t("Enter a title for stage {n}.", { n: noTitle + 1 }));
      return;
    }
    const fewPoints = parts.findIndex((part) => part.length < 2);
    if (fewPoints !== -1) {
      fail(t("Stage {n} has only one point. A stage must have at least two.", { n: fewPoints + 1 }));
      return;
    }

    const btn = el("btn-split-confirm");
    btn.disabled = true;
    const wpts = waypointsByStage(parts);
    let saved = 0;
    try {
      for (let j = 0; j < parts.length; j++) {
        setStatus(t("Saving stage {a} of {b} …", { a: j + 1, b: parts.length }));
        const result = await GpxFile.saveAs(partGpx(parts[j], titles[j], wpts[j], true), titles[j]);
        if (!result) break; // cancelled: stop here
        saved++;
        // Browsers do not allow many downloads at once without a short pause.
        if (result.how === "download") await new Promise((r) => setTimeout(r, 400));
      }
    } catch (e) {
      fail(t("Stage {n} could not be saved: {error}", { n: saved + 1, error: e.message || e }));
      btn.disabled = false;
      setStatus(saved ? t("{a} of {b} stages saved", { a: saved, b: parts.length }) : t("The stages were not saved"));
      return;
    }
    btn.disabled = false;
    if (saved === parts.length) el("split-dialog").close();
    setStatus(saved === parts.length
      ? t("The {n} stages have been saved as separate files", { n: parts.length })
      : t("{a} of {b} stages saved", { a: saved, b: parts.length }));
  }

  // ---------- Popup content ----------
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
    // First/last point of a stage: the split to the neighbouring stage can be removed.
    const edges = stageEdgesOfPoint(id);
    const mergeBtn = (k, label) => k < 0 ? "" :
      `<button data-action="merge-stage" data-stage="${k}">🔗 ${escapeHtml(label)}</button>`;
    return `
      <div class="gpx-popup">
        <div class="popup-buttons">
          <button class="primary" data-action="insert-wpt" data-id="${id}">➕ ${escapeHtml(t("Insert waypoint"))}</button>
          ${mergeBtn(edges.prev, t("Merge with previous stage"))}
          ${mergeBtn(edges.next, t("Merge with next stage"))}
          <button class="danger" data-action="delete-pt" data-id="${id}">🗑 ${escapeHtml(t("Delete point"))}</button>
        </div>
      </div>`;
  }

  // Can the link be shown as a thumbnail? Only images on the web (http/https)
  // or embedded data URLs; relative paths point to files the editor
  // has no access to.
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

  // Where should a NEW waypoint go? Either on an existing track point
  // (ctx.pointId) or at a freely chosen spot (ctx.lat/ctx.lon — waypoint mode).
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

  // Waypoint mode: a click on the map opens the dialog for a new waypoint
  // at the clicked spot.
  function openFreeWaypointPopup(latlng) {
    openInsertWaypointDialog(null, { lat: latlng.lat, lon: latlng.lng });
  }

  // ---------- Editing actions ----------
  // Creates a new waypoint node in the GPX document itself at the given
  // coordinates — used both for "insert here" (same spot as an
  // existing track point) and for free-standing waypoints off the
  // route (see waypoint mode). Deliberately does NOT call render()
  // or open the popup itself — that is up to the caller.
  function createWaypointAt(lat, lon) {
    pushHistory();
    const newWpt = { id: nextId(), lat: lat, lon: lon, name: t("New waypoint"), desc: "", links: [] };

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
    setStatus(t("Track point deleted"));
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
      setStatus(t("Track point inserted"));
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
    setStatus(t("Waypoint updated"));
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
    setStatus(t("New track point inserted on the route"));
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
    setStatus(t("Waypoint deleted"));
  }

  // ---------- Waypoint text dialog (name/description) ----------
  // Used both to INSERT a new waypoint on a track point
  // ({ mode: "new", pointId }) and to EDIT an existing,
  // text-only waypoint (orange dot)
  // ({ mode: "edit", waypointId }) — see marker.on("click", ...) in render().
  let insertWaypointContext = null;

  function openInsertWaypointDialog(pointId, position) {
    insertWaypointContext = {
      mode: "new",
      pointId: pointId,
      lat: position ? position.lat : null,
      lon: position ? position.lon : null
    };
    el("btn-links-insert-waypoint").hidden = true;
    el("insert-waypoint-dialog-title").textContent = t("Insert waypoint");
    el("insert-waypoint-name").value = t("New waypoint");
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
    // Links cannot be added, so the button is only shown when there are some.
    el("btn-links-insert-waypoint").hidden = !(w.links && w.links.length);
    el("insert-waypoint-dialog-title").textContent = t("Edit waypoint");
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
        errEl.textContent = t("The waypoint must have a name.");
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

    map.closePopup(); // close any still-open track point popup — the waypoint is now set up in the dialog itself
    render();
    el("insert-waypoint-dialog").close();
    setStatus(t("Waypoint inserted"));
    insertWaypointContext = null;
  }

  function deleteWaypointFromTextDialog() {
    if (!insertWaypointContext || insertWaypointContext.mode !== "edit") return;
    deleteWaypoint(insertWaypointContext.waypointId);
    el("insert-waypoint-dialog").close();
    insertWaypointContext = null;
  }

  // ---------- Links dialog (the waypoint's <link> fields) ----------
  // editImagesContext: { mode: "existing", waypointId }. Only links that
  // are already in the file (e.g. images from MitSpor or Locus) can get
  // text, be reordered and removed. New links/images cannot be inserted.
  let editImagesContext = null;
  let editImagesRows = []; // { key, href, text, type }
  let editImagesSortable = null;

  // Short text for a link that cannot be shown as an image: host name or file name.
  function linkLabel(href) {
    const h = String(href || "");
    try {
      const u = new URL(h);
      if (/^https?:$/.test(u.protocol)) return u.hostname;
    } catch (e) {
      /* relative path */
    }
    return h.split(/[\\/]/).pop().slice(0, 30) || t("Link");
  }

  function renderEditImagesRows() {
    const list = el("edit-images-list");
    list.innerHTML = editImagesRows.map((row) => `
      <li class="image-row" data-key="${row.key}">
        <span class="image-row-handle" title="${escapeHtml(t("Drag to change the order"))}">⠿</span>
        ${isImageHref(row.href, row.type)
          ? `<img class="image-row-thumb" src="${escapeHtml(row.href)}" alt="" title="${escapeHtml(row.href)}" referrerpolicy="no-referrer">`
          : `<span class="image-row-thumb image-row-foreign" title="${escapeHtml(row.href)}">${escapeHtml(linkLabel(row.href))}</span>`}
        <textarea class="image-row-comment" data-key="${row.key}" placeholder="${escapeHtml(t("Link text"))}">${escapeHtml(row.text)}</textarea>
        <button type="button" class="image-row-remove" data-key="${row.key}" title="${escapeHtml(t("Remove link"))}">✕</button>
      </li>
    `).join("");

    // An image that cannot be loaded is shown as link text instead.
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
    el("edit-images-dialog-title").textContent = t("Links and images");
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

    const name = el("edit-images-waypoint-name").value.trim() || t("New waypoint");
    const desc = el("edit-images-waypoint-desc").value.trim();
    let targetWpt = null;

    targetWpt = state.waypoints.find((w) => w.id === editImagesContext.waypointId);
    if (!targetWpt) {
      el("edit-images-dialog").close();
      return;
    }
    pushHistory();
    // Remove all existing <link> nodes — they are recreated below in the (possibly new) order.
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
    map.closePopup(); // close any still-open track point/waypoint popup — everything is now edited in the dialog itself
    render();
    el("edit-images-dialog").close();
    setStatus(t("The waypoint has been updated"));

    editImagesContext = null;
    editImagesRows = [];
  }

  // ---------- Metadata (the file's own <metadata>) ----------
  // GPX 1.1: <metadata><name>/<desc> as the first element in <gpx>.
  // GPX 1.0 has no <metadata>; there <name>/<desc> are directly in <gpx>.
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

  // Sets (or removes) a direct child <tag>. <name> comes first and
  // <desc> right after <name>, as the schema requires in <metadata>, <trk>
  // and <rte>.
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

  // The file's title: <metadata><name>, otherwise the first track's/route's name.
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

  // Metadata is an ordinary change that can be undone and must be saved.
  function applyMeta(title, description) {
    pushHistory();
    const meta = metadataNode(true);
    setChildText(meta, "name", title);
    setChildText(meta, "desc", description);
    const trk = firstTrackNode();
    if (trk && title) setChildText(trk, "name", title);
    markDirty();
    updateTitleLabel();
    setStatus(t("Metadata changed. Press Save to save the file"));
  }

  // At the top the file name is shown and, if different, the file's title.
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

  // ---------- New file ----------
  function createEmptyGPXDocument() {
    const ns = "http://www.topografix.com/GPX/1/1";
    const doc = document.implementation.createDocument(ns, "gpx", null);
    const gpx = doc.documentElement;
    gpx.setAttribute("version", "1.1");
    gpx.setAttribute("creator", "GPXed (https://gpxed.rpix.dk)");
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
    setStatus(t("Click the map to place the first point, or open a GPX file from your device."));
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

  // ---------- Loading from the device ----------
  // file: { name, text, handle } from GpxFile. Errors in the file are reported in
  // the status line, and the open file is kept.
  async function loadFile(file) {
    if (!file) return;
    let parsed;
    try {
      parsed = parseGPX(file.text);
      if (!/^gpx$/i.test(parsed.xml.documentElement.localName)) throw new Error(t("The file is not a GPX file."));
    } catch (e) {
      setStatus(t("Could not open {name}: {error}", { name: file.name, error: t(e.message) }));
      return;
    }
    fileHandle = file.handle || null;
    everSaved = true;
    storeTabHandle(fileHandle && !fileHandle.native ? fileHandle : null);
    const thinned = await askThin(file.text, file.name);
    if (thinned) {
      // The thinning is an ordinary, unsaved change: the original is in
      // the undo history.
      loadState(parseGPX(thinned.content), file.name);
      historyStack = [{ xmlStr: file.text, filename: file.name }];
      updateUndoRedoButtons();
      markDirty();
      setStatus(t("Thinned out ({level}): {a} of {b} points removed. Press Save to keep it", { level: thinned.label, a: fmtNum(thinned.removed, 0), b: fmtNum(thinned.before, 0) }));
    } else {
      loadState(parsed, file.name);
      const n = countPoints();
      setStatus(t("{name} opened: {n} points and {w} waypoints", { name: file.name, n: fmtNum(n, 0), w: fmtNum(state.waypoints.length, 0) }));
    }
    updateTitleLabel();
    saveSession();
  }

  // Asks first if there are unsaved changes.
  function confirmDiscard() {
    return !isAnyDirty() || window.confirm(t("You have unsaved changes. They will be lost if you continue. Do you want to continue?"));
  }

  async function openFromDevice() {
    if (!confirmDiscard()) return;
    try {
      const file = await GpxFile.open();
      if (file) await loadFile(file);
    } catch (e) {
      setStatus(t("The file could not be opened: {error}", { error: e.message || e }));
    }
  }

  // ---------- Thinning when there are many points ----------
  // The editor draws a draggable handle per point, so very dense files
  // (e.g. one point per second from a watch) make it slow, especially on phones.
  // So ask before the route is drawn. "Continue without" is remembered per route in
  // the browser (per file name); if the dialog is closed with the cross, it asks again next time.
  // Resolves with { content, label, removed, before } or null.
  function askThin(content, routeId) {
    const G = window.GpxTools;
    const skipKey = "gpxed-thin-skip-" + routeId;
    let gpx;
    try {
      if (localStorage.getItem(skipKey)) return Promise.resolve(null);
    } catch (e) {
      /* storage unavailable: just ask */
    }
    try {
      gpx = G.parse(content);
    } catch (e) {
      return Promise.resolve(null); // parseGPX() reports the error itself afterwards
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
      b.textContent = t("{level}: {n} points left", { level: label, n: fmtNum(left, 0) });
      b.disabled = plans[tolerance].total === 0;
    });
    el("thin-dialog-heading").textContent = t("Many points");
    el("thin-dialog-skip").hidden = false;
    el("thin-dialog-text").textContent =
      t("The file has {n} points. This can make the editor slow, especially on mobile phones. Do you want to thin it out first?", { n: fmtNum(before, 0) });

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
          /* not critical */
        }
        done(null);
      };
      el("thin-dialog-close").onclick = () => done(null);
      dialog.onclose = () => done(null); // Esc
      dialog.showModal();
    });
  }

  // ---------- Tools in the menu (Delete data fields, Edit elevation data, Thin out points) ----------
  // The tools from assets/gpx-tools.js work on their own copy of the
  // file. It is made from the editor's current route, and the result is put
  // back as an ordinary change that can be undone and must be saved.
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

  // ---- Delete data fields ----
  function renderStripList() {
    const G = window.GpxTools;
    const list = el("strip-list");
    list.innerHTML = "";
    const detected = G.detectFields(toolGpx());
    if (detected.length === 0) {
      const li = document.createElement("li");
      li.className = "thin-hint";
      li.textContent = t("The file contains no data fields apart from the positions.");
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
      del.textContent = t("Delete");
      del.setAttribute("aria-label", t("Delete {field}", { field: fieldLabel(field) }));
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

    const msg = t("Remove all \"{field}\" values from the file?", { field: label }) + "\n\n" + t("You can undo, and the change is only saved when you press Save.");
    if (!window.confirm(msg)) return;

    const removed = G.stripField(gpx, field);
    applyToolGpx(gpx, t("Removed {n} \"{field}\" value(s). Press Save to keep it", { n: fmtNum(removed, 0), field: label }));
    renderStripList();
  }

  function openStripDialog() {
    if (!state) return;
    renderStripList();
    el("strip-dialog").showModal();
  }

  // ---- Edit elevation data ----
  let eleBusy = false;

  function meters(v) {
    return fmtNum(Math.round(v), 0) + " m";
  }

  // Same calculation as MitSpor's server (gpx_compute_stats): the sum of all
  // climbs and descents between neighbouring points, within each segment.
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
    const rows = [[t("Points with elevation"), t("{a} of {b}", { a: fmtNum(s.withEle, 0), b: fmtNum(s.total, 0) })]];
    if (s.withEle > 0) {
      rows.push([t("Lowest point"), meters(s.min)]);
      rows.push([t("Highest point"), meters(s.max)]);
      rows.push([t("Total ascent"), meters(s.gain)]);
      rows.push([t("Total descent"), meters(s.loss)]);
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
    el("ele-fetch").title = elevationUrl() ? "" : t("Elevation lookup is not configured (elevationUrl in config.js)");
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
      setEleStatus(t("The route has no points to fetch elevation data for."));
      return;
    }
    const hasEle = eleStats(gpx).withEle > 0;
    const ok = window.confirm(
      t("Fetch elevation data from the internet for all {n} points?", { n: fmtNum(points, 0) }) +
      (hasEle ? " " + t("This overwrites the route's current elevation data.") : "") +
      " " + t("You can undo, and the change is only saved when you press Save.")
    );
    if (!ok) return;

    // The route must not change while the elevations are fetched: the dialog cannot be
    // closed meanwhile, and the result is put on top of the route that was sent off.
    eleBusy = true;
    el("ele-errors").hidden = true;
    renderEleDialog();
    G.fetchElevation(gpx, {
      proxyUrl: elevationUrl(),
      fetch: (window.GPXED_CONFIG || {}).elevationFetch,
      onProgress: (done, total) => setEleStatus(t("Fetching elevation data … ({a}/{b})", { a: done, b: total }))
    })
      .then((result) => {
        eleBusy = false;
        const msg = t("Elevation data fetched for {a} of {b} points. Press Save to keep it", { a: fmtNum(result.updated, 0), b: fmtNum(result.total, 0) });
        applyToolGpx(gpx, msg);
        setEleStatus(msg);
        renderEleDialog();
      })
      .catch((e) => {
        eleBusy = false;
        setEleStatus("");
        el("ele-errors").textContent = t("Error fetching elevation data: {error}", { error: t(e.message) });
        el("ele-errors").hidden = false;
        renderEleDialog();
      });
  }

  function deleteEle() {
    if (!window.confirm(t("Remove all elevation data from the route?") + " " + t("You can undo, and the change is only saved when you press Save."))) return;
    const gpx = toolGpx();
    const removed = window.GpxTools.stripField(gpx, "ele");
    const msg = t("Removed {n} elevation value(s). Press Save to keep it", { n: fmtNum(removed, 0) });
    applyToolGpx(gpx, msg);
    setEleStatus(msg);
    renderEleDialog();
  }

  // ---- Thin out points ----
  // The same dialog as the question about many points (askThin), but without
  // "Continue without thinning".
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
      b.textContent = t("{level}: {n} points left", { level: label, n: fmtNum(left, 0) });
      b.disabled = plans[tolerance].total === 0;
      b.onclick = () => {
        G.applyThin(gpx, plans[tolerance]);
        dialog.close();
        applyToolGpx(gpx, t("Thinned out ({level}): {a} of {b} points removed. Press Save to keep it", { level: label, a: fmtNum(plans[tolerance].total, 0), b: fmtNum(before, 0) }));
      };
    });
    el("thin-dialog-heading").textContent = t("Thin out points");
    el("thin-dialog-text").textContent = buttons.every((b) => b.disabled)
      ? t("The route has {n} points. There are no points that can be removed.", { n: fmtNum(before, 0) })
      : t("The route has {n} points. How strongly should it be thinned out?", { n: fmtNum(before, 0) });
    el("thin-dialog-skip").hidden = true;
    el("thin-dialog-close").onclick = () => dialog.close();
    dialog.onclose = () => {
      buttons.forEach((b) => { b.onclick = null; });
      el("thin-dialog-close").onclick = null;
      dialog.onclose = null;
    };
    dialog.showModal();
  }

  // ---------- Save on the device ----------
  // asNew: always ask for name and location ("Save as …").
  async function saveToDevice(asNew) {
    if (!state) return false;
    if (countPoints() === 0 && state.waypoints.length === 0) {
      setStatus(t("There is nothing to save yet. Click the map to draw a route."));
      return false;
    }
    const content = serializeGPX(state);
    const name = currentFilename || GpxFile.safeName(docTitle() || t("route"));
    try {
      const result = asNew ? await GpxFile.saveAs(content, name) : await GpxFile.save(content, name, fileHandle);
      if (!result) return false; // cancelled
      if (result.handle) fileHandle = result.handle;
      currentFilename = result.name;
      everSaved = true;
      markAllSaved();
      if (result.handle && !result.handle.native) storeTabHandle(result.handle);
      saveSession();
      updateTitleLabel();
      setStatus(result.message || {
        overwrite: t("Saved to {name}", { name: result.name }),
        saved: t("Saved as {name}", { name: result.name }),
        download: t("{name} has been downloaded to your device (see Downloads)", { name: result.name })
      }[result.how]);
      return true;
    } catch (e) {
      console.error("Error while saving:", e);
      setStatus(t("The file could not be saved: {error}", { error: e.message || e }));
      return false;
    }
  }

  async function shareFile() {
    if (!state) return;
    const name = currentFilename || GpxFile.safeName(docTitle() || t("route"));
    try {
      if (await GpxFile.share(serializeGPX(state), name)) setStatus(t("The file has been shared"));
    } catch (e) {
      setStatus(t("The file could not be shared: {error}", { error: e.message || e }));
    }
  }

  // ---------- Event bindings ----------
  function bindUI() {
    // ---- Mode picker (Route / Waypoint / Select) ----
    // The button always shows what a click on the map does right now.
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

    // Language change (i18n.js): what app.js has written itself is written again.
    window.addEventListener("gpxed:lang", () => {
      editModeList.querySelectorAll("[data-edit-mode]").forEach((item) => {
        item.innerHTML = editModeItemHtml(EDIT_MODES.find((m) => m.key === item.getAttribute("data-edit-mode")));
      });
      btnEditMode.title = t("Choose what a click on the map does");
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
          route: t("Route mode: clicking the map draws the route."),
          waypoint: t("Waypoint mode: click anywhere on the map to place a waypoint (it does not have to be on the route)."),
          select: selectionHint(),
          split: splitHint()
        }[editMode]);
        updateUndoRedoButtons();
      });
    });

    // ---- Splitting ----
    el("btn-split-save").addEventListener("click", openSplitDialog);
    el("btn-split-segments").addEventListener("click", splitAtSegments);
    el("btn-split-clear").addEventListener("click", () => changeSplitCuts(() => { splitCuts = new Map(); }));
    const splitDialog = el("split-dialog");
    el("split-close").addEventListener("click", () => splitDialog.close());
    el("btn-split-confirm").addEventListener("click", saveSplit);

    // ---- Selection ----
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
    // ---- File ----
    el("btn-save-server").addEventListener("click", () => saveToDevice(false));
    el("btn-open").addEventListener("click", openFromDevice);
    el("btn-new").addEventListener("click", () => {
      if (!confirmDiscard()) return;
      startNewRoute();
    });
    bindDropZone();

    // ---- Insert waypoint dialog ----
    const insertWaypointDialog = el("insert-waypoint-dialog");
    if (insertWaypointDialog) {
      el("insert-waypoint-dialog-close").addEventListener("click", () => insertWaypointDialog.close());
      el("btn-save-insert-waypoint").addEventListener("click", saveInsertWaypointDialog);
      const deleteInsertWaypointBtn = el("btn-delete-insert-waypoint");
      if (deleteInsertWaypointBtn) deleteInsertWaypointBtn.addEventListener("click", deleteWaypointFromTextDialog);
      // From the text dialog to the links dialog for the same waypoint.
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

    // ---- Links dialog (edit a waypoint's existing links) ----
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

    // ---- Metadata dialog ----
    const editMetaDialog = el("edit-meta-dialog");
    el("edit-meta-dialog-close").addEventListener("click", () => editMetaDialog.close());
    el("btn-save-meta-dialog").addEventListener("click", () => {
      applyMeta(el("meta-title").value.trim(), el("meta-description").value.trim());
      editMetaDialog.close();
    });
    editMetaDialog.addEventListener("click", (e) => {
      if (e.target === editMetaDialog) editMetaDialog.close();
    });

    // ---- Help dialog ----
    const helpDialog = el("help-dialog");
    const btnCloseHelp = el("btn-close-help");

    // ---- The menu (☰) ----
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

    // ---- Tool dialogs ----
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
      if (eleBusy) e.preventDefault(); // Esc while the elevations are being fetched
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
      // Ctrl+S and Ctrl+O also work while typing in a field.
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

    // Phones can close a page in the background without warning (and in the app
    // there is no beforeunload), so the draft is saved right away when
    // the page is hidden.
    // The tab's session is saved here too (and on pagehide, which comes on
    // Reload and on back/forward).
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

  // ---------- Drag a file onto the page ----------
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
      // In Chrome/Edge a dropped file can give a handle, so Save can write
      // directly to it.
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

    // Reload / back-forward: the tab's file is reopened (with any unsaved
    // changes), and the user is not asked about the draft.
    if (await restoreSession()) return;

    // A draft from last time (the page was closed with unsaved changes).
    const draft = readDraft();
    if (draft) {
      const when = new Date(draft.time).toLocaleString(loc(), { dateStyle: "short", timeStyle: "short" });
      const msg = draft.name
        ? t("You have unsaved changes in \"{name}\" from {time}. Do you want to restore them?", { name: draft.name, time: when })
        : t("You have unsaved changes in a new route from {time}. Do you want to restore them?", { time: when });
      if (window.confirm(msg + "\n\n" + t("If you choose Cancel, the draft will be deleted."))) {
        try {
          loadState(parseGPX(draft.xml), draft.name || null);
          everSaved = false;
          markDirty();
          updateTitleLabel();
          setStatus(t("The draft has been restored. Press Save to save it as a file"));
        } catch (e) {
          clearDraft();
          setStatus(t("The draft could not be read and has been deleted."));
        }
      } else {
        clearDraft();
      }
    }
  });
})();
