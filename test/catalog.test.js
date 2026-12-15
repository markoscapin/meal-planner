// Language packs (public/catalog/<lang>/): strings, shopping items, example recipes, and an up-to-date index.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";

const DIR = new URL("../public/catalog/", import.meta.url);
const CATS = ["veg", "fruit", "herbs", "dairy", "meat", "fish", "bakery", "grains", "legumes", "canned", "oils", "sauces", "spices", "baking", "sweets", "nuts", "frozen", "drinks", "household", "care"];
const langs = readdirSync(DIR, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name).sort();
const files = langs.map((l) => `${l}/items.txt`);
const strings = (l) => JSON.parse(readFileSync(new URL(`${l}/strings.json`, DIR), "utf8"));
const holes = (v) => [...new Set(JSON.stringify(v).match(/\{\d(\|lower)?\}/g) || [])].map((x) => x.replace("|lower", "")).sort().join();
const parse = (f) => readFileSync(new URL(f, DIR), "utf8").split("\n").map((l, i) => ({ l, n: i + 1 })).filter(({ l }) => l.trim() && !l.startsWith("#"))
  .map(({ l, n }) => { const [id, cat, names, extra] = l.split("|"); return { id, cat, names: (names || "").split(";").map((x) => x.trim()), extra, n }; });

test("each catalog line has an id, a known category and a name", () => {
  assert.ok(files.length >= 3);
  for (const f of files) {
    const rows = parse(f);
    assert.ok(rows.length > 500, `${f}: only ${rows.length} items`);
    const ids = new Set(), shown = new Map();
    for (const r of rows) {
      assert.match(r.id, /^[a-z0-9-]+$/, `${f}:${r.n} bad id`);
      assert.equal(r.extra, undefined, `${f}:${r.n} too many columns`);
      assert.ok(CATS.includes(r.cat), `${f}:${r.n} unknown category ${r.cat}`);
      assert.ok(r.names[0], `${f}:${r.n} missing name`);
      assert.ok(!ids.has(r.id), `${f}:${r.n} duplicate id ${r.id}`); ids.add(r.id);
      const k = r.names[0].toLowerCase();
      assert.ok(!shown.has(k), `${f}: "${r.names[0]}" shown twice (lines ${shown.get(k)} and ${r.n})`); shown.set(k, r.n);
    }
  }
});

test("every language has the same items, in the same categories", () => {
  const [first, ...rest] = files.map((f) => ({ f, map: new Map(parse(f).map((r) => [r.id, r.cat])) }));
  for (const o of rest) {
    for (const [id, cat] of first.map) { assert.ok(o.map.has(id), `${o.f} is missing ${id}`); assert.equal(o.map.get(id), cat, `${o.f}: ${id} category differs`); }
    for (const id of o.map.keys()) assert.ok(first.map.has(id), `${o.f} has extra item ${id}`);
  }
});

test("every pack translates the English strings, with the same placeholders", () => {
  const en = strings("en");
  for (const l of langs) {
    const s = strings(l);
    for (const k of ["name", "locale", "prompt"]) assert.ok(s._meta && s._meta[k], `${l}: _meta.${k} missing`);
    assert.doesNotThrow(() => new Intl.PluralRules(s._meta.locale), `${l}: bad locale`);
    for (const k of Object.keys(s)) {
      if (k === "_meta") continue;
      assert.ok(k in en, `${l}: "${k}" is not an English key`);
      const v = s[k];
      if (v && typeof v === "object" && !Array.isArray(v)) assert.ok(typeof v.other === "string", `${l}: "${k}" plural needs "other"`);
      assert.equal(holes(v), holes(en[k]), `${l}: "${k}" placeholders differ from English`);
    }
    if (l !== "en") {
      const missing = Object.keys(en).filter((k) => k !== "_meta" && !(k in s) && k !== "translate_extra");
      assert.deepEqual(missing, [], `${l} is missing strings`);
    }
  }
});

test("example recipes use the same ids in every pack", () => {
  const ids = (l) => JSON.parse(readFileSync(new URL(`${l}/examples.json`, DIR), "utf8")).recipes.map((r) => r.id).sort().join();
  for (const l of langs) assert.equal(ids(l), ids("en"), `${l}/examples.json ids differ`);
});

test("index.json matches the catalog files (run `npm run catalog` after editing one)", () => {
  const index = JSON.parse(readFileSync(new URL("index.json", DIR), "utf8"));
  assert.deepEqual(index.catalogs.map((c) => c.lang).sort(), langs);
  for (const c of index.catalogs) {
    for (const f of Object.values(c.files)) assert.equal(f.sha256, createHash("sha256").update(readFileSync(new URL(f.file, DIR))).digest("hex"), `${f.file} changed: run npm run catalog`);
    assert.ok(Number.isInteger(c.version) && c.version >= 1);
  }
  execFileSync(process.execPath, [new URL("../scripts/build-catalog.mjs", import.meta.url).pathname, "--check"]);
});

test("every error and field the server sends has a string in the English pack", () => {
  const en = strings("en"), used = new Set();
  const walk = (dir) => readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(new URL(e.name + "/", dir)) : e.name.endsWith(".js") ? [new URL(e.name, dir)] : []));
  for (const f of walk(new URL("../src/", import.meta.url))) {
    const src = readFileSync(f, "utf8");
    for (const m of src.matchAll(/HttpError\(\s*\d+,\s*"[a-z_]+",\s*"([a-z_]+)"/g)) used.add(m[1]);
    for (const m of src.matchAll(/field: "([a-z_]+)"/g)) used.add(m[1]);
    assert.doesNotMatch(src, /HttpError\(\s*\d+,\s*"[a-z_]+",\s*[`'"][A-Z]/, `${f.pathname}: error text must be a pack key, not a sentence`);
  }
  assert.ok(used.size > 40);
  for (const k of used) assert.equal(typeof en[k], "string", `"${k}" is missing from en/strings.json`);
});
