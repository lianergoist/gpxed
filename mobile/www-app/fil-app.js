/* ------------------------------------------------------------------
   GpxFile i appen. Erstatter web/fil.js' funktioner med native udgaver,
   men har samme API, så app.js er uændret.

   - Åbn: systemets filvælger (@capawesome/capacitor-file-picker).
   - Gem: filen skrives i appens mappe under Dokumenter:
       Android: Dokumenter/GPX-editor/<navn>.gpx (telefonens fælles mappe)
       iOS:     Filer › På min iPhone › GPX-editor › <navn>.gpx
     Den valgte fil kan ikke gemmes oven i sig selv (filvælgeren giver kun
     en kopi), så første Gem af en åbnet fil laver en fil med samme navn
     i appens mappe. Derefter gemmes der oven i den.
   - Del: filen lægges i appens cache og sendes til delemenuen
     (@capacitor/share), fx til Drev, mail eller en anden GPX-app.
------------------------------------------------------------------- */
(function () {
  "use strict";
  const web = window.GpxFile;
  const FilePicker = window.capacitorFilePicker && window.capacitorFilePicker.FilePicker;
  const Filesystem = window.capacitorFilesystemPluginCapacitor && window.capacitorFilesystemPluginCapacitor.Filesystem;
  const Share = window.capacitorShare && window.capacitorShare.Share;
  if (!window.Capacitor || !window.Capacitor.isNativePlatform() || !FilePicker || !Filesystem) return;

  const isIOS = window.Capacitor.getPlatform() === "ios";
  const DIR = "DOCUMENTS";
  const FOLDER = isIOS ? "" : "GPX-editor/";
  const t = (text, params) => window.I18N.t(text, params);
  const where = () => (isIOS ? t("Filer › På min iPhone › GPX-editor") : t("Dokumenter/GPX-editor"));

  function isCancel(e) {
    return /cancel/i.test(String((e && (e.message || e.code)) || e));
  }

  function decodeBase64(b64) {
    const bin = atob(b64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return new TextDecoder("utf-8").decode(bytes);
  }

  async function open() {
    let result;
    try {
      result = await FilePicker.pickFiles({ limit: 1, readData: true });
    } catch (e) {
      if (isCancel(e)) return null;
      throw e;
    }
    const f = result.files && result.files[0];
    if (!f || !f.data) return null;
    return { name: f.name || "rute.gpx", text: decodeBase64(f.data), handle: null };
  }

  // Android 8-10 kræver tilladelse til den fælles Dokumenter-mappe.
  async function ensurePermission() {
    if (isIOS) return;
    try {
      let p = await Filesystem.checkPermissions();
      if (p.publicStorage !== "granted") p = await Filesystem.requestPermissions();
      if (p.publicStorage !== "granted") throw new Error(t("Appen fik ikke lov til at gemme i Dokumenter."));
    } catch (e) {
      if (/not implemented/i.test(e.message || "")) return;
      throw e;
    }
  }

  async function exists(path) {
    try {
      await Filesystem.stat({ path, directory: DIR });
      return true;
    } catch (e) {
      return false;
    }
  }

  async function write(text, name) {
    await ensurePermission();
    const path = FOLDER + name;
    try {
      await Filesystem.writeFile({ path, data: text, directory: DIR, encoding: "utf8", recursive: true });
    } catch (e) {
      // Fx en fil, en tidligere installation af appen lavede (Android).
      throw new Error(t("Kunne ikke skrive {name}. Prøv \"Gem som …\" med et andet navn.", { name }) + ` (${e.message || e})`);
    }
    return { name, handle: { native: true, path }, how: "saved", message: t("Gemt i {sted}", { sted: `${where()}/${name}` }) };
  }

  async function saveAs(text, name) {
    let n = web.safeName(name);
    for (;;) {
      const answer = window.prompt(t("Gem i {sted} som:", { sted: where() }), n);
      if (answer === null) return null;
      n = web.safeName(answer);
      if (!(await exists(FOLDER + n)) || window.confirm(t("{name} findes allerede. Vil du erstatte den?", { name: n }))) break;
    }
    return write(text, n);
  }

  async function save(text, name, handle) {
    if (handle && handle.native) {
      const r = await write(text, handle.path.slice(FOLDER.length));
      r.how = "overwrite";
      return r;
    }
    const n = web.safeName(name);
    if (await exists(FOLDER + n)) {
      // En åbnet fil med samme navn som en, der allerede ligger i mappen.
      return window.confirm(t("{name} findes allerede i {sted}. Vil du erstatte den?", { name: n, sted: where() }) + "\n\n" + t("Vælg Annuller for at gemme under et andet navn."))
        ? write(text, n)
        : saveAs(text, n);
    }
    return write(text, n);
  }

  async function share(text, name) {
    if (!Share) throw new Error(t("Deling er ikke tilgængelig."));
    const n = web.safeName(name);
    const { uri } = await Filesystem.writeFile({ path: "del/" + n, data: text, directory: "CACHE", encoding: "utf8", recursive: true });
    try {
      await Share.share({ title: n, files: [uri], dialogTitle: t("Del GPX-fil") });
      return true;
    } catch (e) {
      if (isCancel(e)) return false;
      throw e;
    }
  }

  window.GpxFile = Object.assign({}, web, {
    open,
    save,
    saveAs,
    share,
    canShare: () => !!Share,
    canOverwrite: false,
    readFile: web.readFile
  });
})();
