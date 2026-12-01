/* ------------------------------------------------------------------
   I18N — languages in the GPX editor (English, Danish, German, French, Spanish).

   The English text is itself the key ("gettext" style): t("Track point moved")
   looks it up in the dictionary for the chosen language (i18n/<code>.js) and
   falls back to the English text if the translation is missing. Placeholders
   are written {name}: t("{n} points", { n: 12 }).

   HTML is translated with attributes (the English text is in the HTML):
     data-i18n              the element's text
     data-i18n-attr="title,aria-label,placeholder"   the listed attributes
     data-i18n-html="@key"   the element's whole HTML (help, about) from the dictionary

   The language is chosen like this (first match):
     1. ?lang=xx in the address (stored as the choice)
     2. the user's previous choice (localStorage "gpxed-lang")
     3. the browser's/phone's preferred languages (navigator.languages)
     4. English
   On a change, the event "gpxed:lang" is dispatched on window.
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
  const STORE_KEY = "gpxed-lang";
  const OLD_STORE_KEY = "gpxed-sprog"; // before 2026-12; still read
  const dicts = { en: {} };

  function stored() {
    try {
      return localStorage.getItem(STORE_KEY) || localStorage.getItem(OLD_STORE_KEY);
    } catch (e) {
      return null;
    }
  }

  function remember(code) {
    try {
      localStorage.setItem(STORE_KEY, code);
    } catch (e) {
      /* not critical */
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
      // Norwegian and Swedish speakers usually read Danish better than English.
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

  // Elements with data-i18n*: the English originals are stored the first time, so
  // the page can be translated again when the language changes.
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
      el.innerHTML = (lang !== "en" && d && d[key]) || el.dataset.i18nOrig;
    });
    document.title = t("GPX Editor");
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
    window.dispatchEvent(new CustomEvent("gpxed:lang", { detail: { lang: code } }));
  }

  // The language picker in the toolbar: a button with the language code, with an
  // invisible <select> on top, so the phone's own list is used.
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

  // Translated before app.js' DOMContentLoaded handler (i18n.js is loaded first).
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
