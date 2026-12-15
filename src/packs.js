// Language packs (public/catalog/<lang>/): UI strings, shopping items and example recipes for one language,
// listed with versions in public/catalog/index.json. The server reads them from disk and re-reads them when the
// index changes, so publishing a new pack needs no code change or restart.
import { readFileSync, statSync } from "node:fs";

const DIR = new URL("../public/catalog/", import.meta.url);
let cache = { mtime: 0, index: { catalogs: [] }, examples: new Map() };

function load() {
  let mtime = 0;
  try { mtime = statSync(new URL("index.json", DIR)).mtimeMs; } catch { return cache; }
  if (mtime !== cache.mtime) {
    let index = { catalogs: [] };
    try { index = JSON.parse(readFileSync(new URL("index.json", DIR), "utf8")); } catch { /* keep empty */ }
    cache = { mtime, index, examples: new Map() };
  }
  return cache;
}

const pack = (lang) => load().index.catalogs.find((c) => c.lang === lang);
export const packLangs = () => load().index.catalogs.map((c) => c.lang);
export const isLang = (lang) => typeof lang === "string" && !!pack(lang);
// English name of the language, for instructions to Claude ("Write the note in Italian").
export const promptLanguage = (lang) => (pack(lang) || pack("en") || {}).prompt || "English";

// { plan: { meal: exampleId }, recipes: [...] } for a language, falling back to English unless told not to.
export function examplesFor(lang, { fallback = true } = {}) {
  const c = load();
  for (const l of fallback ? [lang, "en"] : [lang]) {
    if (!pack(l)) continue;
    if (!c.examples.has(l)) {
      try { c.examples.set(l, JSON.parse(readFileSync(new URL(`${l}/examples.json`, DIR), "utf8"))); } catch { c.examples.set(l, null); }
    }
    if (c.examples.get(l)) return c.examples.get(l);
  }
  return { plan: {}, recipes: [] };
}

// A pack string with its {0}… filled in ("@key" params are looked up too), for server-side text such as the English
// message of an error. Falls back to English, then to the key itself.
const strCache = new Map();
function packStrings(lang) {
  const c = load();
  const k = lang + "@" + c.mtime;
  if (!strCache.has(k)) {
    let s = null;
    try { s = pack(lang) ? JSON.parse(readFileSync(new URL(`${lang}/strings.json`, DIR), "utf8")) : null; } catch { s = null; }
    strCache.set(k, s);
  }
  return strCache.get(k);
}
export function packText(lang, key, params = []) {
  const look = (k) => { for (const l of [lang, "en"]) { const s = packStrings(l); if (s && typeof s[k] === "string") return s[k]; } return null; };
  const v = look(key);
  if (v == null) return key;
  return v.replace(/\{(\d)(\|lower)?\}/g, (_, i, f) => {
    let x = params[i] === undefined ? "" : String(params[i]);
    if (x.startsWith("@")) x = look(x.slice(1)) ?? x.slice(1);
    return f ? x.toLowerCase() : x;
  }).replace(/\{ai\}/g, "AI"); // the client shows the account's AI name instead
}
