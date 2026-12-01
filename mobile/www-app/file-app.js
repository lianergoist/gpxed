/* ------------------------------------------------------------------
   GpxFile in the app. Replaces web/file.js' functions with native versions,
   but has the same API, so app.js is unchanged.

   - Open: the system file picker (@capawesome/capacitor-file-picker).
   - Save: the file is written to the app's folder under Documents:
       Android: Documents/GPX-editor/<name>.gpx (the phone's shared folder)
       iOS:     Files › On My iPhone › GPX-editor › <name>.gpx
     The chosen file cannot be saved over itself (the file picker only gives
     a copy), so the first Save of an opened file creates a file with the same name
     in the app's folder. After that it is saved over that one.
   - Share: the file is put in the app's cache and sent to the share sheet
     (@capacitor/share), e.g. to Drive, mail or another GPX app.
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
  const where = () => (isIOS ? t("Files › On My iPhone › GPX-editor") : t("Documents/GPX-editor"));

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

  // Android 8-10 require permission for the shared Documents folder.
  async function ensurePermission() {
    if (isIOS) return;
    try {
      let p = await Filesystem.checkPermissions();
      if (p.publicStorage !== "granted") p = await Filesystem.requestPermissions();
      if (p.publicStorage !== "granted") throw new Error(t("The app was not allowed to save to Documents."));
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
      // E.g. a file a previous installation of the app created (Android).
      throw new Error(t("Could not write {name}. Try \"Save as …\" with a different name.", { name }) + ` (${e.message || e})`);
    }
    return { name, handle: { native: true, path }, how: "saved", message: t("Saved to {place}", { place: `${where()}/${name}` }) };
  }

  async function saveAs(text, name) {
    let n = web.safeName(name);
    for (;;) {
      const answer = window.prompt(t("Save to {place} as:", { place: where() }), n);
      if (answer === null) return null;
      n = web.safeName(answer);
      if (!(await exists(FOLDER + n)) || window.confirm(t("{name} already exists. Do you want to replace it?", { name: n }))) break;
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
      // An opened file with the same name as one already in the folder.
      return window.confirm(t("{name} already exists in {place}. Do you want to replace it?", { name: n, place: where() }) + "\n\n" + t("Choose Cancel to save under a different name."))
        ? write(text, n)
        : saveAs(text, n);
    }
    return write(text, n);
  }

  async function share(text, name) {
    if (!Share) throw new Error(t("Sharing is not available."));
    const n = web.safeName(name);
    const { uri } = await Filesystem.writeFile({ path: "del/" + n, data: text, directory: "CACHE", encoding: "utf8", recursive: true });
    try {
      await Share.share({ title: n, files: [uri], dialogTitle: t("Share GPX file") });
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
