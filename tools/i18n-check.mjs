// Checks the translations: finds all texts the editor and the app
// translate (t("..."), data-i18n in index.html etc.), and reports if a
// dictionary in web/i18n/ is missing a text, has an extra text, or if
// the placeholders ({n}, {name} …) do not match.
//
//   node tools/i18n-check.mjs
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const keys = new Set();
const js = ["web/app.js", "web/file.js", "mobile/www-app/file-app.js", "mobile/www-app/app-native.js"];
for (const f of js) {
  const s = readFileSync(`${root}/${f}`, "utf8");
  for (const m of s.matchAll(/\bt\("((?:[^"\\]|\\.)*)"/g)) keys.add(JSON.parse(`"${m[1]}"`));
  for (const m of s.matchAll(/I18N\.t\("((?:[^"\\]|\\.)*)"/g)) keys.add(JSON.parse(`"${m[1]}"`));
}
// Fixed texts that are translated when shown
const app = readFileSync(`${root}/web/app.js`, "utf8");
for (const m of app.matchAll(/(?:label|hint): "([^"]+)"/g)) keys.add(m[1]);
for (const m of app.matchAll(/\["(Heart rate|Cadence|Power)", \[[^\]]*\], "([^"]+)"\]/g)) { keys.add(m[1]); keys.add(m[2]); }
for (const m of app.matchAll(/undoSplitCut\([^,]+, [^,]+, "([^"]+)"\)/g)) keys.add(m[1]);
const labels = readFileSync(`${root}/web/assets/gpx-field-labels.js`, "utf8");
const block = labels.slice(labels.indexOf("GPX_FIELD_LABELS"), labels.indexOf("};"));
for (const m of block.matchAll(/: "([^"]+)"/g)) keys.add(m[1]);
const tools = readFileSync(`${root}/web/assets/gpx-tools.js`, "utf8");
for (const m of tools.matchAll(/new Error\("([^"]+)"\)/g)) keys.add(m[1]);
// HTML
const html = readFileSync(`${root}/web/index.html`, "utf8");
const decode = (x) => x.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&amp;/g, "&").replace(/\s+/g, " ").trim();
for (const m of html.matchAll(/<(\w+)[^>]*\sdata-i18n(?:\s[^>]*)?>([^<]*)<\/\1>/g)) keys.add(decode(m[2]));
for (const m of html.matchAll(/<[^>]*data-i18n-attr="([^"]+)"[^>]*>/g)) {
  for (const a of m[1].split(",")) { const v = m[0].match(new RegExp(`\\s${a}="([^"]*)"`)); if (v) keys.add(decode(v[1])); }
}
keys.add(decode(html.match(/<meta name="description" content="([^"]+)"/)[1]));
keys.add("GPX Editor");
keys.add("@help"); keys.add("@about");
keys.delete("");


const keysArr = [...keys].sort();
const dicts = {};
globalThis.I18N = { add: (c, d) => (dicts[c] = d) };
for (const l of ["da", "de", "fr", "es"]) (0, eval)(readFileSync(`${root}/web/i18n/${l}.js`, "utf8"));
const ph = (s) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort().join(",");
let bad = 0;
for (const [l, d] of Object.entries(dicts)) {
  const missing = keysArr.filter((k) => !(k in d));
  const extra = Object.keys(d).filter((k) => !keysArr.includes(k));
  const phErr = Object.keys(d).filter((k) => !k.startsWith("@") && ph(k) !== ph(d[k]));
  const helpOk = ["open", "save"].every((h) => (d["@help"] || "").includes(`data-help="${h}"`));
  console.log(`${l}: ${Object.keys(d).length} translations, missing ${missing.length}, extra ${extra.length}, placeholder errors ${phErr.length}, help data-help ${helpOk ? "ok" : "MISSING"}`);
  for (const k of missing) console.log("  missing:", k);
  for (const k of extra) console.log("  extra:", k);
  for (const k of phErr) console.log("  placeholder:", k, "->", d[k]);
  bad += missing.length + phErr.length + (helpOk ? 0 : 1);
}
process.exit(bad ? 1 : 0);
