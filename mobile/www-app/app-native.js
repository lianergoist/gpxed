/* ------------------------------------------------------------------
   Appens tilpasninger af selve siden.

   - Android-tilbageknappen lukker først en åben dialog eller menu. Er
     der intet at lukke, lukkes appen (efter en advarsel om ugemte
     ændringer).
   - Hjælpens punkter om Åbn og Gem beskriver appen i stedet for browseren
     (li med data-help="open" og data-help="save" i hjælpen, på alle sprog).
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
      if (dirty && !window.confirm(window.I18N.t("Du har ugemte ændringer. Vil du lukke appen alligevel?") + "\n\n" + window.I18N.t("Ændringerne gemmes som kladde og kan gendannes, næste gang du åbner appen."))) return;
      App.exitApp();
    });
  }

  const t = (text, params) => window.I18N.t(text, params);

  // Hjælpens punkter om Åbn og Gem beskriver appen i stedet for browseren.
  // Kører efter hver oversættelse af siden (start og skift af sprog).
  function fixHelp() {
    const where = window.Capacitor.getPlatform() === "ios"
      ? t("Filer › På min iPhone › GPX-editor")
      : t("Dokumenter/GPX-editor");
    const open = document.querySelector('#help-dialog [data-help="open"]');
    const save = document.querySelector('#help-dialog [data-help="save"]');
    if (open) open.innerHTML = `<strong>${t("Åbn")}:</strong> ${t("vælg en GPX-fil på telefonen eller i en skytjeneste.")}`;
    if (save) save.innerHTML = `<strong>${t("Gem")}:</strong> ${t("gemmer filen i {sted}. Første gang en åbnet fil gemmes, lægges den dér med samme navn; derefter gemmes der oven i den. Vil du have filen et andet sted hen, så brug Del filen …", { sted: where })}`;
  }
  document.addEventListener("DOMContentLoaded", () => setTimeout(fixHelp, 0));
  window.addEventListener("gpxed:sprog", fixHelp);
})();
