/* ------------------------------------------------------------------
   GpxFile — åbn og gem GPX-filer på brugerens egen enhed.

   Al adgang til filer går gennem dette modul, så app.js ikke skal vide,
   om den kører i en browser eller i appen (Capacitor). Appen kan senere
   få sin egen udgave af open()/save()/saveAs() med native plugins.

   Browseren:
   - Chrome/Edge på computer har File System Access API: filen kan åbnes
     og gemmes direkte oven i sig selv (handle).
   - Andre browsere (Firefox, Safari, mobil): filen åbnes med en almindelig
     filvælger og gemmes som en download. Hvor det er muligt, kan filen
     også deles (navigator.share), fx til "Arkiver i Filer" på iOS.

   open()                   -> { name, text, handle } eller null (fortrudt)
   readFile(file)           -> { name, text, handle: null }
   save(text, name, handle) -> { name, handle, how } how: "overwrite" | "saved" | "download"
   saveAs(text, name)       -> som save(), men spørger altid om placering
   canShare()               -> true, hvis filen kan deles
   share(text, name)        -> Promise
------------------------------------------------------------------- */
window.GpxFile = (function () {
  "use strict";

  const MIME = "application/gpx+xml";
  const PICKER_TYPES = [{ description: "GPX", accept: { [MIME]: [".gpx"] } }];
  const isIOS = /iPad|iPhone|iPod/.test(navigator.userAgent) ||
    (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
  const hasOpenPicker = typeof window.showOpenFilePicker === "function" && window.isSecureContext;
  const hasSavePicker = typeof window.showSaveFilePicker === "function" && window.isSecureContext;

  function isAbort(e) {
    return e && (e.name === "AbortError" || e.name === "NotAllowedError");
  }

  // Filnavnet, der foreslås ved gem: altid med .gpx og uden tegn, som
  // filsystemer ikke vil have.
  function safeName(name) {
    let n = String(name || "rute").replace(/[\\/:*?"<>|\u0000-\u001f]+/g, " ").trim() || "rute";
    if (!/\.gpx$/i.test(n)) n += ".gpx";
    return n;
  }

  function readFile(file) {
    return file.text().then((text) => ({ name: file.name, text, handle: null }));
  }

  function openWithInput() {
    return new Promise((resolve) => {
      const input = document.createElement("input");
      input.type = "file";
      // iOS gråner .gpx-filer ud, hvis accept er sat, fordi systemet ikke
      // kender filtypen. Dér vises alle filer.
      if (!isIOS) input.accept = ".gpx," + MIME;
      input.style.display = "none";
      document.body.appendChild(input);
      let settled = false;
      const finish = (v) => {
        if (settled) return;
        settled = true;
        input.remove();
        resolve(v);
      };
      input.addEventListener("change", () => {
        const file = input.files && input.files[0];
        if (!file) return finish(null);
        readFile(file).then(finish, () => finish(null));
      });
      input.addEventListener("cancel", () => finish(null));
      input.click();
    });
  }

  async function open() {
    if (hasOpenPicker) {
      try {
        const [handle] = await window.showOpenFilePicker({ types: PICKER_TYPES, multiple: false });
        const file = await handle.getFile();
        return { name: file.name, text: await file.text(), handle };
      } catch (e) {
        if (isAbort(e)) return null;
        throw e;
      }
    }
    return openWithInput();
  }

  async function writeHandle(handle, text) {
    if (handle.queryPermission) {
      let perm = await handle.queryPermission({ mode: "readwrite" });
      if (perm !== "granted") perm = await handle.requestPermission({ mode: "readwrite" });
      if (perm !== "granted") throw new Error(window.I18N ? I18N.t("Editoren fik ikke lov til at skrive i filen.") : "Editoren fik ikke lov til at skrive i filen.");
    }
    const writable = await handle.createWritable();
    await writable.write(new Blob([text], { type: MIME }));
    await writable.close();
  }

  function download(text, name) {
    const blob = new Blob([text], { type: MIME });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = name;
    a.style.display = "none";
    document.body.appendChild(a);
    a.click();
    setTimeout(() => {
      a.remove();
      URL.revokeObjectURL(url);
    }, 1000);
  }

  // Returnerer null, hvis brugeren fortrød.
  async function saveAs(text, name) {
    const suggested = safeName(name);
    if (hasSavePicker) {
      try {
        const handle = await window.showSaveFilePicker({ suggestedName: suggested, types: PICKER_TYPES });
        await writeHandle(handle, text);
        return { name: handle.name, handle, how: "saved" };
      } catch (e) {
        if (isAbort(e)) return null;
        throw e;
      }
    }
    download(text, suggested);
    return { name: suggested, handle: null, how: "download" };
  }

  async function save(text, name, handle) {
    if (handle && handle.createWritable) {
      try {
        await writeHandle(handle, text);
        return { name: handle.name, handle, how: "overwrite" };
      } catch (e) {
        if (isAbort(e)) return null;
        throw e;
      }
    }
    return saveAs(text, name);
  }

  function shareFile(text, name) {
    return new File([text], safeName(name), { type: MIME });
  }

  function canShare() {
    try {
      return !!(navigator.canShare && navigator.canShare({ files: [shareFile("<gpx/>", "test.gpx")] }));
    } catch (e) {
      return false;
    }
  }

  async function share(text, name) {
    try {
      await navigator.share({ files: [shareFile(text, name)], title: safeName(name) });
      return true;
    } catch (e) {
      if (isAbort(e)) return false;
      throw e;
    }
  }

  return { open, readFile, save, saveAs, canShare, share, safeName, canOverwrite: hasOpenPicker };
})();
