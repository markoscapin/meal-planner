// Reads the structured recipe most recipe sites embed for search engines
// (schema.org Recipe in JSON-LD), plus the page's main image.

const ENTITIES = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", "#39": "'" };
export function decodeEntities(s) {
  return String(s ?? "")
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(parseInt(d, 10)))
    .replace(/&([a-z]+|#39);/gi, (m, n) => ENTITIES[n.toLowerCase()] ?? m);
}
const clean = (s) => decodeEntities(String(s ?? "").replace(/<[^>]*>/g, " ")).replace(/\s+/g, " ").trim();

// "PT1H20M" -> 80
export function isoMinutes(v) {
  const m = /^P(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/i.exec(String(v || "").trim());
  if (!m) return null;
  const mins = (+m[1] || 0) * 1440 + (+m[2] || 0) * 60 + (+m[3] || 0) + Math.round((+m[4] || 0) / 60);
  return mins > 0 ? mins : null;
}

function firstInt(v) {
  const list = Array.isArray(v) ? v : [v];
  for (const x of list) {
    const m = /(\d+)/.exec(String(x ?? ""));
    if (m) return parseInt(m[1], 10);
  }
  return null;
}

function imageUrl(img, base) {
  if (!img) return null;
  if (Array.isArray(img)) { for (const i of img) { const u = imageUrl(i, base); if (u) return u; } return null; }
  const raw = typeof img === "string" ? img : img.url || img.contentUrl || img["@id"];
  if (!raw) return null;
  try { const u = new URL(decodeEntities(raw), base); return /^https?:$/.test(u.protocol) ? u.href : null; } catch { return null; }
}

function steps(instr) {
  const out = [];
  const walk = (x) => {
    if (!x) return;
    if (typeof x === "string") {
      // Some sites put all steps in one string separated by newlines.
      for (const line of decodeEntities(x).split(/\r?\n|<br\s*\/?>/i)) { const t = clean(line); if (t) out.push(t); }
      return;
    }
    if (Array.isArray(x)) return x.forEach(walk);
    if (x.itemListElement) return walk(x.itemListElement);
    if (x.text) return walk(x.text);
    if (x.name) return walk(x.name);
  };
  walk(instr);
  return out;
}

const isRecipe = (n) => n && typeof n === "object" && [].concat(n["@type"] || []).some((t) => String(t).toLowerCase() === "recipe");

function findRecipe(node, depth = 0) {
  if (!node || typeof node !== "object" || depth > 8) return null;
  if (Array.isArray(node)) { for (const n of node) { const r = findRecipe(n, depth + 1); if (r) return r; } return null; }
  if (isRecipe(node)) return node;
  for (const k of ["@graph", "mainEntity", "mainEntityOfPage", "itemListElement", "item"]) {
    if (node[k]) { const r = findRecipe(node[k], depth + 1); if (r) return r; }
  }
  return null;
}

export function metaImage(html, base) {
  const rx = /<meta\s+[^>]*>/gi;
  let m;
  while ((m = rx.exec(html))) {
    const tag = m[0];
    const prop = (/(?:property|name)=["']([^"']+)["']/i.exec(tag) || [])[1];
    if (prop && /^(og:image(:secure_url)?|twitter:image(:src)?)$/i.test(prop)) {
      const content = (/content=["']([^"']+)["']/i.exec(tag) || [])[1];
      const u = imageUrl(content, base);
      if (u) return u;
    }
  }
  return null;
}

export function pageText(html) {
  return decodeEntities(
    html.replace(/<(script|style|noscript|svg|nav|footer|header)[\s\S]*?<\/\1>/gi, " ").replace(/<br\s*\/?>|<\/(p|li|h\d|div|tr)>/gi, "\n").replace(/<[^>]+>/g, " "),
  ).replace(/[ \t]+/g, " ").replace(/\n\s*\n+/g, "\n").trim();
}

/** Returns {name, time, servings, ingredients, steps, image} or null when the page has no structured recipe. */
export function parseRecipe(html, baseUrl) {
  const blocks = [...html.matchAll(/<script[^>]+type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)].map((m) => m[1]);
  for (const raw of blocks) {
    let data;
    const txt = raw.replace(/^\s*<!\[CDATA\[|\]\]>\s*$/g, "").trim();
    try { data = JSON.parse(txt); } catch {
      try { data = JSON.parse(txt.replace(/[\u0000-\u001f]+/g, " ")); } catch { continue; }
    }
    const r = findRecipe(data);
    if (!r) continue;
    const ingredients = [].concat(r.recipeIngredient || r.ingredients || []).map(clean).filter(Boolean);
    const name = clean(r.name || r.headline);
    if (!name || !ingredients.length) continue;
    const time = isoMinutes(r.totalTime) || ((isoMinutes(r.prepTime) || 0) + (isoMinutes(r.cookTime) || 0)) || null;
    return {
      name: name.slice(0, 200),
      time,
      servings: firstInt(r.recipeYield),
      ingredients: ingredients.slice(0, 150),
      steps: steps(r.recipeInstructions).slice(0, 100),
      image: imageUrl(r.image || r.thumbnailUrl, baseUrl) || metaImage(html, baseUrl),
    };
  }
  return null;
}
