/* ------------------------------------------------------------------
   The app's adjustments to the page itself.

   - The Android back button first closes an open dialog or menu. If
     there is nothing to close, the app is closed (after a warning about
     unsaved changes).
   - The help's items about Open and Save describe the app instead of the browser
     (li with data-help="open" and data-help="save" in the help, in all languages).
------------------------------------------------------------------- */
(function () {
  "use strict";
  if (!window.Capacitor || !window.Capacitor.isNativePlatform()) return;
  const App = window.capacitorApp && window.capacitorApp.App;
  document.documentElement.classList.add("native-app");

  if (App) {
    App.addListener("backButton", () => {
      const dialog = document.querySelector("dialog[open]");
      if (dialog) {
        dialog.close();
        return;
      }
      const menu = document.getElementById("editor-menu");
      if (menu && !menu.hidden) {
        document.getElementById("btn-menu").click();
        return;
      }
      if (document.querySelector(".leaflet-popup")) {
        document.querySelector(".leaflet-popup-close-button")?.click();
        return;
      }
      const dirty = document.getElementById("btn-save-server").classList.contains("save-dirty");
      if (dirty && !window.confirm(window.I18N.t("You have unsaved changes. Do you want to close the app anyway?") + "\n\n" + window.I18N.t("The changes are kept as a draft and can be restored the next time you open the app."))) return;
      App.exitApp();
    });
  }

  const t = (text, params) => window.I18N.t(text, params);

  // The help's items about Open and Save describe the app instead of the browser.
  // Runs after every translation of the page (start and language change).
  function fixHelp() {
    const where = window.Capacitor.getPlatform() === "ios"
      ? t("Files › On My iPhone › GPX-editor")
      : t("Documents/GPX-editor");
    const open = document.querySelector('#help-dialog [data-help="open"]');
    const save = document.querySelector('#help-dialog [data-help="save"]');
    if (open) open.innerHTML = `<strong>${t("Open")}:</strong> ${t("choose a GPX file on your phone or in a cloud service.")}`;
    if (save) save.innerHTML = `<strong>${t("Save")}:</strong> ${t("saves the file in {place}. The first time an opened file is saved, it is placed there with the same name; after that it is saved over it. To put the file somewhere else, use Share file …", { place: where })}`;
  }
  document.addEventListener("DOMContentLoaded", () => setTimeout(fixHelp, 0));
  window.addEventListener("gpxed:lang", fixHelp);
})();
