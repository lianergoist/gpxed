/* ------------------------------------------------------------------
   I18N — sprog i GPX-editoren (dansk, engelsk, tysk, fransk, spansk).

   Den danske tekst er selv nøglen ("gettext"-stil): t("Trackpoint flyttet")
   slår op i ordbogen for det valgte sprog (i18n/<kode>.js) og falder
   tilbage til den danske tekst, hvis oversættelsen mangler. Pladsholdere
   skrives {navn}: t("{n} punkter", { n: 12 }).

   HTML oversættes med attributter (den danske tekst står i HTML'en):
     data-i18n              elementets tekst
     data-i18n-attr="title,aria-label,placeholder"   de nævnte attributter
     data-i18n-html="@nøgle"   hele elementets HTML (hjælp, om) fra ordbogen

   Sproget vælges sådan (første, der findes):
     1. ?lang=xx i adressen (gemmes som valg)
     2. brugerens tidligere valg (localStorage "gpxed-sprog")
     3. browserens/telefonens foretrukne sprog (navigator.languages)
     4. engelsk
   Ved skift sendes hændelsen "gpxed:sprog" på window.
------------------------------------------------------------------- */
window.I18N = (function () {
  "use strict";

  const LANGS = {
    da: { name: "Dansk", locale: "da-DK" },
    en: { name: "English", locale: "en-GB" },
    de: { name: "Deutsch", locale: "de-DE" },
    fr: { name: "Français", locale: "fr-FR" },
    es: { name: "Español", locale: "es-ES" }
  };
  const FALLBACK = "en";
  const STORE_KEY = "gpxed-sprog";
  const dicts = { da: {} };

  function stored() {
    try {
      return localStorage.getItem(STORE_KEY);
    } catch (e) {
      return null;
    }
  }

  function remember(code) {
    try {
      localStorage.setItem(STORE_KEY, code);
    } catch (e) {
      /* ikke kritisk */
    }
  }

  function detect() {
    const param = new URLSearchParams(location.search).get("lang");
    if (param && LANGS[param.toLowerCase()]) {
      remember(param.toLowerCase());
      return param.toLowerCase();
    }
    const saved = stored();
    if (saved && LANGS[saved]) return saved;
    const prefs = navigator.languages && navigator.languages.length ? navigator.languages : [navigator.language || ""];
    for (const p of prefs) {
      const code = String(p).toLowerCase().split("-")[0];
      // Norsk og svensk læser oftest dansk bedre end engelsk.
      if (code === "nb" || code === "nn" || code === "no" || code === "sv") return "da";
      if (LANGS[code]) return code;
    }
    return FALLBACK;
  }

  let lang = detect();
  document.documentElement.lang = lang;

  function format(text, params) {
    if (!params) return text;
    return text.replace(/\{(\w+)\}/g, (m, k) => (k in params ? String(params[k]) : m));
  }

  function t(text, params) {
    const d = dicts[lang];
    const s = (d && d[text]) || text;
    return format(s, params);
  }

  // Elementer med data-i18n*: de danske originaler gemmes første gang, så
  // siden kan oversættes igen ved skift af sprog.
  function apply(root) {
    root = root || document;
    root.querySelectorAll("[data-i18n]").forEach((el) => {
      if (!el.dataset.i18n) el.dataset.i18n = el.textContent.trim();
      el.textContent = t(el.dataset.i18n);
    });
    root.querySelectorAll("[data-i18n-attr]").forEach((el) => {
      el.dataset.i18nAttr.split(",").map((a) => a.trim()).filter(Boolean).forEach((attr) => {
        const key = "i18nOrig" + attr.replace(/(^|-)(\w)/g, (m, d, c) => c.toUpperCase());
        if (!(key in el.dataset)) el.dataset[key] = el.getAttribute(attr) || "";
        if (el.dataset[key]) el.setAttribute(attr, t(el.dataset[key]));
      });
    });
    root.querySelectorAll("[data-i18n-html]").forEach((el) => {
      const key = el.dataset.i18nHtml;
      if (!("i18nOrig" in el.dataset)) el.dataset.i18nOrig = el.innerHTML;
      const d = dicts[lang];
      el.innerHTML = (lang !== "da" && d && d[key]) || el.dataset.i18nOrig;
    });
    document.title = t("GPX-editor");
    const desc = document.querySelector('meta[name="description"]');
    if (desc) {
      if (!desc.dataset.i18nOrig) desc.dataset.i18nOrig = desc.content;
      desc.content = t(desc.dataset.i18nOrig);
    }
  }

  function setLang(code) {
    if (!LANGS[code] || code === lang) return;
    lang = code;
    remember(code);
    document.documentElement.lang = code;
    apply();
    syncSelect();
    window.dispatchEvent(new CustomEvent("gpxed:sprog", { detail: { lang: code } }));
  }

  // Sprogvælgeren i værktøjslinjen: en knap med sprogkoden, med en
  // usynlig <select> ovenpå, så telefonens egen liste bruges.
  function syncSelect() {
    const sel = document.getElementById("lang-select");
    if (!sel) return;
    sel.value = lang;
    const code = document.getElementById("lang-code");
    if (code) code.textContent = lang.toUpperCase();
  }

  function bindSelect() {
    const sel = document.getElementById("lang-select");
    if (!sel) return;
    sel.innerHTML = "";
    Object.keys(LANGS).forEach((code) => {
      const opt = document.createElement("option");
      opt.value = code;
      opt.textContent = LANGS[code].name;
      opt.lang = code;
      sel.appendChild(opt);
    });
    sel.addEventListener("change", () => setLang(sel.value));
    syncSelect();
  }

  // Oversættes før app.js' DOMContentLoaded-håndtering (i18n.js indlæses først).
  document.addEventListener("DOMContentLoaded", () => {
    apply();
    bindSelect();
  });

  return {
    t,
    apply,
    setLang,
    lang: () => lang,
    locale: () => LANGS[lang].locale,
    languages: () => Object.keys(LANGS),
    add: (code, dict) => { dicts[code] = Object.assign(dicts[code] || {}, dict); },
    dict: (code) => dicts[code]
  };
})();
