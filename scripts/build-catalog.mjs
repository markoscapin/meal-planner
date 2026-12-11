// Rebuilds public/catalog/index.json from the language packs in public/catalog/<lang>/.
// A pack holds strings.json (UI text, with _meta: name, locale, prompt), items.txt (shopping catalog) and
// examples.json (recipes for new accounts). A pack's version goes up by one whenever any of its files change,
// so devices that installed it fetch the new one at their next start.
//   npm run catalog            rebuild the index
//   npm run catalog -- --check exit 1 if the index is out of date (used by the tests)
import { readFileSync, writeFileSync, readdirSync, existsSync, statSync } from "node:fs";
import { createHash } from "node:crypto";

const DIR = new URL("../public/catalog/", import.meta.url);
const FILES = ["strings.json", "items.txt", "examples.json"];
const indexUrl = new URL("index.json", DIR);
const old = existsSync(indexUrl) ? JSON.parse(readFileSync(indexUrl, "utf8")) : { catalogs: [] };
const prev = Object.fromEntries((old.catalogs || []).map((c) => [c.lang, c]));
const sha = (buf) => createHash("sha256").update(buf).digest("hex");

const catalogs = readdirSync(DIR).filter((d) => /^[a-z]{2,3}(-[A-Za-z]{2,4})?$/.test(d) && statSync(new URL(d, DIR)).isDirectory()).sort().map((lang) => {
  const files = {};
  for (const f of FILES) {
    const url = new URL(`${lang}/${f}`, DIR);
    if (!existsSync(url)) { if (f === "examples.json") continue; throw new Error(`${lang}/${f} is missing`); }
    const buf = readFileSync(url);
    files[f.split(".")[0]] = { file: `${lang}/${f}`, bytes: buf.length, sha256: sha(buf) };
  }
  const strings = JSON.parse(readFileSync(new URL(`${lang}/strings.json`, DIR), "utf8"));
  const meta = strings._meta || {};
  if (!meta.name || !meta.locale || !meta.prompt) throw new Error(`${lang}/strings.json needs _meta.name, _meta.locale and _meta.prompt`);
  const items = readFileSync(new URL(`${lang}/items.txt`, DIR), "utf8").split("\n").filter((l) => l.trim() && !l.startsWith("#")).length;
  const sum = sha(Object.values(files).map((f) => f.sha256).join(""));
  const p = prev[lang];
  const version = !p ? 1 : p.sha256 === sum ? p.version : p.version + 1;
  return { lang, name: meta.name, locale: meta.locale, prompt: meta.prompt, version, strings: Object.keys(strings).length - 1, items, sha256: sum, files };
});
const next = { format: 2, catalogs };
const changed = JSON.stringify(next) !== JSON.stringify(old);
if (process.argv.includes("--check")) {
  if (changed) { console.error("public/catalog/index.json is out of date: run `npm run catalog`."); process.exit(1); }
} else {
  writeFileSync(indexUrl, JSON.stringify(next, null, 2) + "\n");
  for (const c of catalogs) console.log(`${c.lang}  v${c.version}  ${c.strings} strings, ${c.items} items`);
}
