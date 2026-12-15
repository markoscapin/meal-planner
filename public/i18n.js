// Language packs. Every piece of text in the app comes from a pack in public/catalog/<lang>/:
// strings.json (UI text) and items.txt (shopping catalog), listed with a version in public/catalog/index.json.
// Packs are downloaded once and kept on the device, so the app opens and works offline. At start-up the app checks
// the index and quietly updates any installed pack that has a newer version. English is always kept installed,
// so a string missing from a pack falls back to English.
//
// String format: "{0}" is the first argument, "{0|lower}" lowercases it. A plural string is an object picked by
// Intl.PluralRules: { "one": "{0} serving", "other": "{0} servings", "zero": "…" }, counting argument "$n" (default 0).

const PACK_KEY = (l) => "pp_pack_" + l;
const BASE_LANG = "en";
let packIndex = null;          // public/catalog/index.json, once fetched
let packs = {};                // installed packs: lang -> { version, sha256, name, locale, prompt, strings, items, installedAt }
let lang = BASE_LANG, STR = {}, BASE = {};
let LANG_NAMES = {}, LOCALE = {}, LANG_PROMPT = {};

const lsGet = (k) => { try { return localStorage.getItem(k); } catch (e) { return null; } };
const lsSet = (k, v) => { try { if (v == null) localStorage.removeItem(k); else localStorage.setItem(k, v); return true; } catch (e) { return false; } };

function readPacks() {
  packs = {};
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i) || "", m = /^pp_pack_([a-z]{2,3}(?:-[A-Za-z]{2,4})?)$/.exec(k);
      if (m) try { const p = JSON.parse(localStorage.getItem(k)); if (p && p.strings) packs[m[1]] = p; } catch (e) { /* broken entry: ignore */ }
      if (/^pp_cat_/.test(k)) { localStorage.removeItem(k); i--; } // shopping-only catalogs from an earlier version
    }
  } catch (e) { /* storage blocked */ }
  langTables();
}
// Names and locales of every language we know of: published (index) or installed.
function langTables() {
  const all = {};
  for (const [l, p] of Object.entries(packs)) all[l] = p;
  for (const c of (packIndex && packIndex.catalogs) || []) all[c.lang] = c;
  LANG_NAMES = {}; LOCALE = {}; LANG_PROMPT = {};
  for (const [l, c] of Object.entries(all)) { LANG_NAMES[l] = c.name; LOCALE[l] = c.locale; LANG_PROMPT[l] = c.prompt; }
}
function applyLang(l) {
  lang = packs[l] ? l : packs[BASE_LANG] ? BASE_LANG : Object.keys(packs)[0] || BASE_LANG;
  STR = (packs[lang] && packs[lang].strings) || {};
  BASE = (packs[BASE_LANG] && packs[BASE_LANG].strings) || {};
  for (const k in fmtCache) delete fmtCache[k];
  document.documentElement.lang = lang;
}
// The language to open in: the one picked last on this device, else the browser's, else English.
function wantedLang() {
  const saved = lsGet("pp_lang"); if (saved) return saved;
  const known = new Set([...Object.keys(packs), ...((packIndex && packIndex.catalogs) || []).map((c) => c.lang)]);
  for (const n of navigator.languages || [navigator.language || ""]) { if (known.has(n)) return n; if (known.has(n.slice(0, 2))) return n.slice(0, 2); }
  return BASE_LANG;
}

async function sha256Hex(text) {
  if (!(window.crypto && crypto.subtle)) return null; // not available over plain http: skip the check
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}
async function fetchPackIndex() {
  try { const r = await fetch("/catalog/index.json", { cache: "no-cache" }); if (r.ok) { packIndex = await r.json(); langTables(); } } catch (e) { /* offline: keep what's installed */ }
  return packIndex;
}
const packEntry = (l) => packIndex && packIndex.catalogs.find((c) => c.lang === l);
const packBytes = (c) => (c.files.strings.bytes || 0) + (c.files.items.bytes || 0);
async function installPack(l) {
  const entry = packEntry(l);
  if (!entry) throw { code: "pack_missing" };
  const get = async (f) => {
    const r = await fetch("/catalog/" + f.file, { cache: "no-cache" });
    if (!r.ok) throw { code: "network" };
    const text = await r.text(), sum = await sha256Hex(text);
    if (sum && sum !== f.sha256) throw { code: "pack_corrupt" };
    return text;
  };
  const [strings, items] = await Promise.all([get(entry.files.strings), get(entry.files.items)]);
  const p = { version: entry.version, sha256: entry.sha256, name: entry.name, locale: entry.locale, prompt: entry.prompt, items, strings: JSON.parse(strings), installedAt: Date.now() };
  delete p.strings._meta;
  if (!lsSet(PACK_KEY(l), JSON.stringify(p))) throw { code: "storage_full" };
  packs[l] = p; langTables();
  if (l === lang || l === BASE_LANG) applyLang(lang);
  return p;
}
function removePack(l) {
  if (l === BASE_LANG || l === lang) return false;
  lsSet(PACK_KEY(l), null); delete packs[l]; langTables(); return true;
}
async function ensurePack(l) {
  if (packs[l]) return packs[l];
  if (!packIndex) await fetchPackIndex();
  return installPack(l);
}
// Before the first render: the wanted language and English must be on the device. Returns false if the app has no
// text to show at all (first start while offline).
async function initPacks() {
  readPacks();
  let want = wantedLang();
  if (!packs[want] || !packs[BASE_LANG]) {
    await fetchPackIndex();
    want = wantedLang();
    for (const l of new Set([BASE_LANG, want])) if (!packs[l] && packEntry(l)) { try { await installPack(l); } catch (e) { /* try the next start */ } }
  }
  applyLang(want);
  return Object.keys(packs).length > 0;
}
// After start-up: fetch the index and update installed packs that have a newer version. Resolves to the updated langs.
async function updatePacks() {
  if (!await fetchPackIndex()) return [];
  const done = [];
  for (const l of Object.keys(packs)) {
    const e = packEntry(l);
    if (e && e.version > packs[l].version) { try { await installPack(l); done.push(l); } catch (err) { /* try again next start */ } }
  }
  return done;
}

// {ai} in a string is the name of the AI the account uses (Claude, OpenAI, Grok), set by the app.
let AI_NAME = "Claude";
function setAiName(n) { AI_NAME = n || "AI"; }
function t(k, ...a) {
  let v = STR[k] !== undefined ? STR[k] : BASE[k];
  if (v === undefined) return k;
  if (Array.isArray(v)) return v;
  if (v && typeof v === "object") {
    const n = Number(a[v.$n || 0]);
    v = n === 0 && v.zero !== undefined ? v.zero : (v[pluralRule().select(n)] !== undefined ? v[pluralRule().select(n)] : v.other);
  }
  return String(v).replace(/\{(\d)(\|lower)?\}/g, (_, i, f) => { const x = a[i] === undefined ? "" : String(a[i]); return f ? x.toLocaleLowerCase(LOCALE[lang]) : x; }).replace(/\{ai\}/g, AI_NAME);
}
const pluralCache = {};
const pluralRule = () => (pluralCache[lang] = pluralCache[lang] || new Intl.PluralRules(LOCALE[lang] || lang));
const fmtCache = {};
function fmt(d, o) { const k = lang + JSON.stringify(o); return (fmtCache[k] = fmtCache[k] || new Intl.DateTimeFormat(LOCALE[lang] || lang, o)).format(d); }
const wdShort = (d) => fmt(d, { weekday: "short" }), wdLong = (d) => fmt(d, { weekday: "long" }), md = (d) => fmt(d, { month: "short", day: "numeric" }), wdDay = (d) => fmt(d, { weekday: "short", day: "numeric" });
const mealName = (m) => t("meal_" + m);
