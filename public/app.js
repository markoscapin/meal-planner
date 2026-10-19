/* Pantry Planner front end. Plain JS, no build step. Talks to the JSON API in /api. */
(function () {
"use strict";
const MEALS = ["breakfast", "lunch", "dinner"];
const MAX_PHOTOS = 5;

/* ---------- helpers ---------- */
function pad(n) { return String(n).padStart(2, "0"); }
function key(d) { return d.getFullYear() + "-" + pad(d.getMonth() + 1) + "-" + pad(d.getDate()); }
function startOfWeek(d) { const x = new Date(d.getFullYear(), d.getMonth(), d.getDate()); x.setDate(x.getDate() - ((x.getDay() + 6) % 7)); return x; }
function addDays(d, n) { const x = new Date(d); x.setDate(x.getDate() + n); return x; }
function safeUrl(u) { try { const x = new URL(String(u || "")); return /^https?:$/.test(x.protocol) ? x.href : ""; } catch (e) { return ""; } }
function esc(s) { return String(s == null ? "" : s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c])); }
function metaLine(r) { return [r.time ? t("min", r.time) : "", r.servings ? t("servings", r.servings) : ""].filter(Boolean).join(" · "); }
const photoUrl = (id) => "/api/photos/" + encodeURIComponent(id);

/* ---------- API ---------- */
async function api(method, path, body, raw) {
  const opts = { method, credentials: "same-origin", headers: { "x-requested-with": "pantry-planner" } };
  if (raw) { opts.body = raw; opts.headers["content-type"] = raw.type || "image/jpeg"; }
  else if (body !== undefined) { opts.body = JSON.stringify(body); opts.headers["content-type"] = "application/json"; }
  let res;
  try { res = await fetch(path, opts); } catch (e) { throw { code: "network", status: 0 }; }
  let data = null;
  try { data = await res.json(); } catch (e) { /* empty */ }
  if (!res.ok) {
    const err = Object.assign({ status: res.status }, (data && data.error) || { code: "server_error" });
    if (res.status === 401 && err.code === "signed_out" && me) { me = null; renderAuth(); }
    throw err;
  }
  return data;
}
const ERR_KEYS = {
  network: "err_network", bad_credentials: "err_bad_credentials", email_taken: "err_email_taken", signup_closed: "err_signup_closed",
  weak_password: "err_weak_password", invalid_email: "err_invalid_email", ai_not_configured: "need_claude", ai_key_invalid: "err_ai_key_invalid",
  ai_rate_limited: "err_rate", rate_limited: "err_rate", ai_no_credit: "err_ai_no_credit", ai_model_unavailable: "err_ai_model",
  ai_bad_reply: "err_garbled", ai_truncated: "err_garbled", no_structured_recipe: "err_no_structured", no_recipe: "no_recipe_found",
  fetch_failed: "err_fetch_failed", bad_url: "err_bad_url", invalid_key_format: "err_invalid_key_format",
};
function errMsg(e) { const k = e && ERR_KEYS[e.code]; return k ? t(k) : (e && e.message) || t("err_generic"); }
const fail = (e) => toast(errMsg(e));

/* ---------- state ---------- */
const todayKey = key(new Date());
let me = null;
let state = { recipes: [], plan: {}, checked: {}, smart: {}, skipped: [] };
let ui = { tab: "week", weekStart: startOfWeek(new Date()), selected: todayKey, query: "", fridgePhotos: [] };
try { const tb = localStorage.getItem("pp_tab"); if (tb) ui.tab = tb; } catch (e) { /* ignore */ }
const aiReady = () => !!(me && me.ai && me.ai.ready);
const usingExamples = () => state.recipes.some((r) => r.example);
function recipeById(id) { return state.recipes.find((r) => r.id === id); }
function upsertRecipe(r) { const i = state.recipes.findIndex((x) => x.id === r.id); if (i >= 0) state.recipes[i] = r; else state.recipes.push(r); }
function dropFromPlan(id) { for (const k in state.plan) { for (const m in state.plan[k]) if (state.plan[k][m] === id) delete state.plan[k][m]; } }
async function loadState() { state = await api("GET", "/api/state"); }
function setLangLocal(l) { lang = l; try { localStorage.setItem("pp_lang", l); } catch (e) { /* ignore */ } }

/* ---------- recipe covers ---------- */
const KIND_RX = [
  ["pasta", /pasta|spaghetti|penne|lasagn|tagliatell|linguin|gnocchi|noodle|ramen|udon|soba|パスタ|スパゲッティ|ラーメン|うどん|そば|麺/i],
  ["soup", /soup|zupp|minestr|brodo|stew|chowder|スープ|汁|鍋|シチュー|ポタージュ/i],
  ["salad", /salad|insalat|サラダ/i],
  ["dessert", /cake|torta|tiramis|dolce|cookie|biscott|crostata|gelato|ice cream|pudding|panna cotta|brownie|muffin|ケーキ|プリン|クッキー|デザート|アイス|パフェ/i],
  ["bread", /bread|pane|pizza|focaccia|toast|sandwich|panin|bruschett|パン|ピザ|トースト|サンド/i],
  ["breakfast", /oat|avena|porridge|granola|smoothie|pancake|オーツ|スムージー|パンケーキ|グラノーラ/i],
  ["egg", /egg|uov|frittat|omelet|carbonara|卵|たまご|玉子|オムレツ/i],
  ["fish", /fish|pesce|salmon|salmone|tuna|tonno|shrimp|gamber|prawn|cod|merluzz|sushi|魚|鮭|サーモン|まぐろ|海老|えび|寿司|刺身/i],
  ["meat", /chicken|pollo|beef|manzo|pork|maiale|lamb|agnello|steak|meat|carne|polpett|burger|sausage|salsicc|鶏|牛|豚|肉|唐揚げ|からあげ|ハンバーグ|チキン/i],
  ["rice", /rice|riso|risott|paella|curry|丼|ごはん|ご飯|米|カレー|おにぎり|チャーハン/i],
  ["salad", /vegetable|verdur|veggie|野菜/i]];
const BOWL = '<path d="M3 12h18c0 4.4-4 8-9 8s-9-3.6-9-8z"/>';
const KIND_ICON = {
  pasta: BOWL + '<path d="M6.5 9c1.1-1.5 2.3 1.5 3.4 0s2.3 1.5 3.4 0 2.3 1.5 3.4 0"/><path d="M15 3l3 6M19 3l-2 6"/>',
  rice: BOWL + '<path d="M7.5 12c0-2.4 2-4.5 4.5-4.5s4.5 2.1 4.5 4.5"/><path d="M16 2.5l3 7M20 2.5l-2 7"/>',
  soup: BOWL + '<path d="M9 9c-1-1 1-2 0-3.5M12 9c-1-1 1-2 0-3.5M15 9c-1-1 1-2 0-3.5"/>',
  salad: '<path d="M5 19C5 10.5 11 4.5 20 4.5c0 8.5-6 14.5-15 14.5z"/><path d="M5 19l9-9"/>',
  fish: '<path d="M3 12c3-4.5 7.5-6 11-4l4-3v14l-4-3c-3.5 2-8 .5-11-4z"/><circle cx="8" cy="11.2" r=".9"/>',
  meat: '<path d="M14.5 3.5a6 6 0 0 1 0 12l-3.5 3.5-2.5-2.5 3.5-3.5a6 6 0 0 1 2.5-9.5z"/><path d="M8.5 16.5l-2.2 2.2a1.6 1.6 0 1 0 1.4 2.4"/>',
  egg: '<path d="M12 3c3.5 0 6 5.2 6 9.2a6 6 0 0 1-12 0C6 8.2 8.5 3 12 3z"/>',
  dessert: '<path d="M3 18.5h18v-6L3 8z"/><path d="M3 13l18 .8"/><path d="M8.5 7.5c0-1.3.8-2.4 2-3"/>',
  bread: '<path d="M5 11a4 4 0 0 1 1-8h12a4 4 0 0 1 1 8v9H5z"/><path d="M9 9l2 2M13 9l2 2"/>',
  breakfast: '<path d="M4 9h13v5a5 5 0 0 1-5 5H9a5 5 0 0 1-5-5z"/><path d="M17 10h1.5a2.5 2.5 0 0 1 0 5H17"/><path d="M8.5 6.5c0-1 1-1 1-2.2M12.5 6.5c0-1 1-1 1-2.2"/>',
  other: '<circle cx="12" cy="12.5" r="7.5"/><circle cx="12" cy="12.5" r="3.6"/>' };
function kindOf(r) { if (r.kind && KIND_ICON[r.kind]) return r.kind; const n = r.name || ""; for (const [k, rx] of KIND_RX) if (rx.test(n)) return k; const ing = (r.ingredients || []).join(" "); for (const [k, rx] of KIND_RX) if (rx.test(ing)) return k; return "other"; }
function hueOf(s) { let h = 0; for (let i = 0; i < s.length; i++) h = (h * 33 + s.charCodeAt(i)) >>> 0; return h % 360; }
function coverHTML(r, cls, srcOverride) {
  const src = srcOverride || (r.photo ? photoUrl(r.photo) : "");
  return `<div class="cover ${cls}" style="--h:${hueOf(r.name || "x")}" aria-hidden="true"><svg viewBox="0 0 24 24" stroke-linecap="round" stroke-linejoin="round">${KIND_ICON[kindOf(r)]}</svg>${src ? `<img src="${esc(src)}" alt="" loading="lazy">` : ""}</div>`;
}
document.addEventListener("error", (e) => { const el = e.target; if (el && el.tagName === "IMG" && el.parentElement && el.parentElement.classList.contains("cover")) el.remove(); }, true);

/* ---------- images ---------- */
function shrink(file, max) {
  max = max || 1600;
  return new Promise((res) => {
    const url = URL.createObjectURL(file), img = new Image();
    img.onload = () => {
      const s = Math.min(1, max / Math.max(img.naturalWidth, img.naturalHeight));
      const c = document.createElement("canvas"); c.width = Math.round(img.naturalWidth * s); c.height = Math.round(img.naturalHeight * s);
      c.getContext("2d").drawImage(img, 0, 0, c.width, c.height); URL.revokeObjectURL(url);
      c.toBlob((b) => res(b || file), "image/jpeg", 0.85);
    };
    img.onerror = () => { URL.revokeObjectURL(url); res(file); };
    img.src = url;
  });
}
function cropBlob(blob, box) {
  return new Promise((res) => {
    const url = URL.createObjectURL(blob), img = new Image();
    img.onload = () => {
      const W = img.naturalWidth, H = img.naturalHeight; let [x, y, w, h] = box.map(Number);
      x = Math.max(0, Math.min(1, x)); y = Math.max(0, Math.min(1, y)); w = Math.max(0, Math.min(1 - x, w)); h = Math.max(0, Math.min(1 - y, h));
      if (w < 0.08 || h < 0.05) { URL.revokeObjectURL(url); res(null); return; }
      const c = document.createElement("canvas"); c.width = Math.round(W * w); c.height = Math.round(H * h);
      c.getContext("2d").drawImage(img, W * x, H * y, W * w, H * h, 0, 0, c.width, c.height); URL.revokeObjectURL(url);
      c.toBlob((b) => res(b), "image/jpeg", 0.88);
    };
    img.onerror = () => { URL.revokeObjectURL(url); res(null); };
    img.src = url;
  });
}
function blobToPart(blob) {
  return new Promise((res, rej) => { const fr = new FileReader(); fr.onload = () => { const s = String(fr.result); res({ type: "image/jpeg", data: s.slice(s.indexOf(",") + 1) }); }; fr.onerror = rej; fr.readAsDataURL(blob); });
}
async function uploadPhoto(blob) { const small = await shrink(blob, 1400); return (await api("POST", "/api/photos", undefined, small)).id; }

/* ---------- shell ---------- */
const app = document.getElementById("app");
const root = document.getElementById("sheetRoot");
const nav = document.querySelector("nav.tabs");
const GEAR = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"/></svg>`;
function head(title, sub, right) {
  return `<header class="top"><div style="min-width:0"><h1>${esc(title)}</h1>${sub ? `<div class="sub">${sub}</div>` : ""}</div>
  <div class="hright">${right || ""}<button class="iconbtn langbtn" data-act="settings" aria-label="${esc(t("settings"))}">${GEAR}<span>${lang.toUpperCase()}</span></button></div></header>`;
}
function render() {
  document.documentElement.lang = lang;
  if (!me) return renderAuth();
  nav.hidden = false;
  nav.querySelectorAll("button").forEach((b) => { b.setAttribute("aria-current", b.dataset.tab === ui.tab ? "page" : "false"); b.querySelector("span").textContent = t("tab_" + b.dataset.tab); });
  if (ui.tab === "week") renderWeek(); else if (ui.tab === "recipes") renderRecipes(); else if (ui.tab === "ideas") renderIdeas(); else renderShop();
}
function exampleNotice() {
  if (!usingExamples()) return "";
  return `<div class="notice"><span>${esc(t("examples_notice"))}</span><button data-act="clear-examples">${esc(t("start_empty"))}</button></div>`;
}
function needClaude() {
  return `<div class="notice"><span>${esc(t("need_claude"))}</span><button data-act="settings">${esc(t("open_settings"))}</button></div>`;
}

/* ---------- auth screen ---------- */
let authMode = "signin", authOpts = null;
async function renderAuth() {
  nav.hidden = true; root.innerHTML = ""; document.documentElement.lang = lang;
  if (!authOpts) { try { authOpts = await api("GET", "/api/auth/options"); } catch (e) { authOpts = { signupOpen: false }; } if (authOpts.firstUser) authMode = "signup"; }
  const signup = authMode === "signup" && authOpts.signupOpen;
  app.innerHTML = `<div class="auth">
    <div class="authlang chips">${Object.keys(LANG_NAMES).map((l) => `<button class="chip" data-authlang="${l}" aria-pressed="${l === lang}">${LANG_NAMES[l]}</button>`).join("")}</div>
    <div class="authbrand">${coverHTML({ name: "Pantry Planner", kind: "pasta" }, "cv-mini")}<div><h1>Pantry Planner</h1><div class="sub">${esc(t("auth_tagline"))}</div></div></div>
    <form class="panel" id="authf" novalidate>
      ${authOpts.signupOpen ? `<div class="seg" role="group"><button type="button" aria-pressed="${!signup}" data-authmode="signin">${esc(t("signin"))}</button><button type="button" aria-pressed="${signup}" data-authmode="signup">${esc(t("signup"))}</button></div>` : ""}
      ${signup && authOpts.firstUser ? `<p>${esc(t("first_user"))}</p>` : ""}
      ${signup ? `<div class="field"><label for="a-name">${esc(t("your_name"))}</label><input id="a-name" autocomplete="name"></div>` : ""}
      <div class="field"><label for="a-email">${esc(t("email"))}</label><input id="a-email" type="email" autocomplete="email" inputmode="email" required></div>
      <div class="field"><label for="a-pw">${esc(t("password"))}</label><input id="a-pw" type="password" autocomplete="${signup ? "new-password" : "current-password"}" required>${signup ? `<span class="hint">${esc(t("pw_hint"))}</span>` : ""}</div>
      <span class="danger" id="a-err" hidden></span>
      <button class="primary" type="submit" id="a-go">${esc(signup ? t("signup") : t("signin"))}</button>
      ${!authOpts.signupOpen ? `<p class="hint" style="margin:0">${esc(t("signup_closed_note"))}</p>` : ""}
    </form></div>`;
  document.getElementById("authf").addEventListener("submit", async (e) => {
    e.preventDefault();
    const btn = document.getElementById("a-go"), err = document.getElementById("a-err");
    btn.disabled = true; err.hidden = true;
    const body = { email: document.getElementById("a-email").value.trim(), password: document.getElementById("a-pw").value };
    try {
      let r;
      if (signup) { body.name = document.getElementById("a-name").value.trim(); body.lang = lang; r = await api("POST", "/api/auth/register", body); }
      else r = await api("POST", "/api/auth/login", body);
      me = r.user; setLangLocal(me.lang); authOpts = null; await loadState(); render();
    } catch (ex) { err.textContent = errMsg(ex); err.hidden = false; btn.disabled = false; }
  });
}

/* ---------- views ---------- */
function renderWeek() {
  const ws = ui.weekStart, we = addDays(ws, 6);
  let days = "";
  for (let i = 0; i < 7; i++) {
    const d = addDays(ws, i), k = key(d), p = state.plan[k] || {};
    const n = MEALS.filter((m) => p[m] && recipeById(p[m])).length;
    days += `<button class="day${k === todayKey ? " today" : ""}${k === ui.selected ? " sel" : ""}" data-day="${k}" aria-label="${esc(t("day_aria", md(d), n))}"><span class="dw">${esc(wdShort(d))}</span><span class="dn">${d.getDate()}</span><span class="dots">${"<i></i>".repeat(n)}</span></button>`;
  }
  const sd = new Date(ui.selected + "T00:00:00"), p = state.plan[ui.selected] || {};
  const label = ui.selected === todayKey ? t("today") : wdLong(sd);
  let meals = "";
  for (const m of MEALS) {
    const r = p[m] && recipeById(p[m]);
    meals += r ? `<button class="slot" data-slot="${m}"><span class="mt">${esc(mealName(m))}</span>${coverHTML(r, "cv-mini")}<span class="mv">${esc(r.name)}<br><span class="meta">${esc(metaLine(r))}</span></span></button>`
      : `<button class="slot empty" data-slot="${m}"><span class="mt">${esc(mealName(m))}</span><span class="mv">${esc(t("add_recipe_slot"))}</span></button>`;
  }
  app.innerHTML = head(t("this_week"), esc(me.name || me.email)) + `
  ${exampleNotice()}
  <div class="weeknav"><button class="iconbtn" data-act="prevweek" aria-label="${esc(t("prev_week"))}"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M15 6l-6 6 6 6"/></svg></button>
  <span class="label">${esc(md(ws))} – ${esc(md(we))}</span>
  <button class="iconbtn" data-act="nextweek" aria-label="${esc(t("next_week"))}"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M9 6l6 6-6 6"/></svg></button></div>
  <div class="days">${days}</div>
  <div class="dayrow"><h2 class="dayhead">${esc(t("dayhead", label, md(sd)))}</h2>${aiReady() ? `<button class="ghost small" data-act="fillweek">${esc(t("autoplan_btn"))}</button>` : ""}</div>
  <div class="meals">${meals}</div>`;
}

function renderRecipes() {
  const q = ui.query.trim().toLowerCase();
  const list = state.recipes.filter((r) => !q || r.name.toLowerCase().includes(q) || (r.ingredients || []).some((i) => i.toLowerCase().includes(q))).sort((a, b) => a.name.localeCompare(b.name, LOCALE[lang]));
  const cards = list.map((r) => `<button class="rcard row" data-recipe="${esc(r.id)}">${coverHTML(r, "cv-thumb")}<span class="rtext"><span class="rn">${esc(r.name)}</span><span class="rm">${r.time ? `<span>${esc(t("min", r.time))}</span>` : ""}${r.servings ? `<span>${esc(t("servings", r.servings))}</span>` : ""}<span>${esc(t("ingredients_n", (r.ingredients || []).length))}</span>${r.example ? `<span class="badge">${esc(t("example_badge"))}</span>` : ""}</span></span></button>`).join("");
  app.innerHTML = head(t("recipes_title"), esc(t("saved_n", state.recipes.length))) + `
  <div class="actions" style="margin:0 0 14px"><button class="ghost" data-act="import" style="flex:1">${esc(t("import"))}</button><button class="primary" data-act="new" style="flex:1">${esc(t("new"))}</button></div>
  ${exampleNotice()}
  <input class="search" id="q" type="search" placeholder="${esc(t("search_ph"))}" value="${esc(ui.query)}" aria-label="${esc(t("search_ph"))}">
  ${state.recipes.length ? (list.length ? `<div class="list">${cards}</div>` : `<div class="empty-state">${esc(t("no_match", ui.query))}</div>`)
    : `<div class="empty-state"><div>${esc(t("no_recipes"))}</div><button class="primary" data-act="new">${esc(t("add_a_recipe"))}</button></div>`}`;
  const qi = document.getElementById("q");
  qi.addEventListener("input", () => { ui.query = qi.value; const pos = qi.selectionStart; renderRecipes(); const n = document.getElementById("q"); n.focus(); try { n.setSelectionRange(pos, pos); } catch (e) { /* ignore */ } });
}

function shoppingItems() {
  const map = new Map();
  for (let i = 0; i < 7; i++) {
    const p = state.plan[key(addDays(ui.weekStart, i))] || {};
    for (const m of MEALS) {
      const r = p[m] && recipeById(p[m]); if (!r) continue;
      for (const ing of r.ingredients || []) {
        const k = ing.trim().toLowerCase(); if (!k) continue;
        if (!map.has(k)) map.set(k, { text: ing.trim(), from: new Set(), count: 0 });
        const it = map.get(k); it.from.add(r.name); it.count++;
      }
    }
  }
  return [...map.entries()].map(([k, v]) => ({ key: key(ui.weekStart) + "|" + k, text: v.text, from: [...v.from], count: v.count }));
}
function itemId(k) { let h = 0; for (let i = 0; i < k.length; i++) h = (h * 31 + k.charCodeAt(i)) | 0; return "c" + (h >>> 0).toString(36); }
function shopSig(items) { return items.map((i) => i.text.toLowerCase() + "*" + i.count).sort().join("|"); }
function renderShop() {
  const items = shoppingItems(), wk = key(ui.weekStart), smart = state.smart[wk];
  const fresh = smart && smart.sig === shopSig(items);
  if (!ui.shopMode) ui.shopMode = "recipe";
  const mode = ui.shopMode === "aisle" && smart ? "aisle" : "recipe";
  const row = (k, text, from, count) => {
    const id = itemId(k), on = !!state.checked[k];
    return `<div class="item${on ? " done" : ""}"><input type="checkbox" id="${id}" data-check="${esc(k)}" ${on ? "checked" : ""}><label for="${id}">${esc(text)}${count > 1 ? ` <strong>×${count}</strong>` : ""}${from && from.length ? `<span class="from">${esc(from.join(", "))}</span>` : ""}</label></div>`;
  };
  let list = "", total = 0, doneN = 0;
  if (mode === "aisle") {
    for (const g of smart.groups) {
      const rows = g.items.map((it) => { const k = wk + "|s|" + it.text.toLowerCase(); total++; if (state.checked[k]) doneN++; return row(k, it.text, it.from); }).join("");
      if (rows) list += `<div class="aisle">${esc(g.aisle)}</div><div class="shop">${rows}</div>`;
    }
  } else {
    const todo = items.filter((i) => !state.checked[i.key]), done = items.filter((i) => state.checked[i.key]); total = items.length; doneN = done.length;
    list = (todo.length ? `<div class="shop">${todo.map((i) => row(i.key, i.text, i.from, i.count)).join("")}</div>` : `<div class="empty-state">${esc(t("all_basket"))}</div>`) +
      (done.length ? `<div class="sectionlabel">${esc(t("got_it", done.length))}</div><div class="shop">${done.map((i) => row(i.key, i.text, i.from, i.count)).join("")}</div>` : "");
  }
  const ws = ui.weekStart, we = addDays(ws, 6);
  const tidyBtn = aiReady() && items.length ? `<button class="primary" data-act="tidy" style="width:100%;margin-bottom:14px">${esc(smart ? (fresh ? t("tidy_again") : t("tidy_changed")) : t("tidy_new"))}</button>` : "";
  app.innerHTML = head(t("shop_title"), esc(t("shop_for", md(ws) + " – " + md(we))) + (total ? " · " + esc(t("done_n", doneN, total)) : ""), doneN ? `<button class="ghost" data-act="uncheck">${esc(t("reset"))}</button>` : "") + `
  ${items.length ? `${smart ? `<div class="seg" role="group"><button aria-pressed="${mode === "aisle"}" data-shopmode="aisle">${esc(t("by_aisle"))}</button><button aria-pressed="${mode === "recipe"}" data-shopmode="recipe">${esc(t("by_recipe"))}</button></div>` : ""}
   ${mode === "recipe" || !fresh ? tidyBtn : ""}<div id="tidyStatus"></div>${list}`
    : `<div class="empty-state"><div>${esc(t("shop_empty"))}</div><button class="primary" data-act="goweek">${esc(t("go_week"))}</button></div>`}`;
}

/* ---------- sheets ---------- */
function openSheet(title, body) {
  root.innerHTML = `<div class="scrim" data-act="close"></div><div class="sheet" role="dialog" aria-modal="true" aria-label="${esc(title)}"><div class="grab"></div>
  <div class="sh"><h2>${esc(title)}</h2><button class="iconbtn" data-act="close" aria-label="${esc(t("close"))}"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M6 6l12 12M18 6L6 18"/></svg></button></div>
  <div class="sb">${body}</div></div>`;
}
function closeSheet() { root.innerHTML = ""; }
const loadingHTML = (msg) => `<div class="loading"><span class="spin"></span>${esc(msg)}</div>`;

function openSettings() {
  const ai = me.ai;
  const status = ai.hasOwnKey ? t("claude_status_own", ai.last4) : ai.householdKey ? t("claude_status_house") : t("claude_status_none");
  openSheet(t("settings"), `
    <div class="field"><label>${esc(t("lang_title"))}</label><div class="chips">${Object.keys(LANG_NAMES).map((l) => `<button class="chip" data-setlang="${l}" aria-pressed="${l === lang}">${LANG_NAMES[l]}</button>`).join("")}</div></div>
    <h3 class="settings-h">${esc(t("account"))}</h3>
    <div class="field"><label for="s-name">${esc(t("your_name"))}</label><input id="s-name" value="${esc(me.name)}" autocomplete="name"><span class="hint">${esc(me.email)}</span></div>
    <div class="actions"><button class="ghost" id="s-name-save">${esc(t("save"))}</button></div>
    <h3 class="settings-h">Claude</h3>
    <p class="sub" style="margin:0 0 10px">${esc(status)}</p>
    <div class="field"><label for="s-key">${esc(t("api_key"))}</label><input id="s-key" type="password" autocomplete="off" spellcheck="false" placeholder="${esc(ai.hasOwnKey ? t("api_key_ph_replace") : "sk-ant-…")}">
      <span class="hint">${esc(t("api_key_hint"))}</span></div>
    <div class="field"><label for="s-model">${esc(t("model"))}</label><select id="s-model">${me.models.map((m) => `<option value="${esc(m)}" ${m === ai.model ? "selected" : ""}>${esc(m)}</option>`).join("")}</select></div>
    <div class="actions"><button class="primary" id="s-ai-save">${esc(t("save_claude"))}</button>${ai.hasOwnKey ? `<button class="ghost danger" id="s-ai-rm">${esc(t("remove_key"))}</button>` : ""}</div>
    <span class="danger" id="s-ai-err" hidden></span>
    <details class="settings-more"><summary>${esc(t("change_pw"))}</summary>
      <div class="field" style="margin-top:12px"><label for="s-cur">${esc(t("current_pw"))}</label><input id="s-cur" type="password" autocomplete="current-password"></div>
      <div class="field"><label for="s-new">${esc(t("new_pw"))}</label><input id="s-new" type="password" autocomplete="new-password"><span class="hint">${esc(t("pw_hint"))}</span></div>
      <div class="actions"><button class="ghost" id="s-pw-save">${esc(t("change_pw"))}</button></div><span class="danger" id="s-pw-err" hidden></span>
    </details>
    <div class="actions" style="margin-top:22px"><button class="ghost danger" data-act="signout" style="flex:1">${esc(t("signout"))}</button></div>`);
  document.getElementById("s-name-save").onclick = async () => {
    try { me = (await api("PATCH", "/api/me", { name: document.getElementById("s-name").value })).user; toast(t("saved_ok")); render(); } catch (e) { fail(e); }
  };
  document.getElementById("s-ai-save").onclick = async () => {
    const err = document.getElementById("s-ai-err"); err.hidden = true;
    const body = { model: document.getElementById("s-model").value }, k = document.getElementById("s-key").value.trim();
    if (k) body.apiKey = k;
    try { me = (await api("PUT", "/api/me/ai", body)).user; toast(t("saved_ok")); openSettings(); render(); } catch (e) { err.textContent = errMsg(e); err.hidden = false; }
  };
  const rm = document.getElementById("s-ai-rm");
  if (rm) rm.onclick = async () => { try { me = (await api("DELETE", "/api/me/ai")).user; openSettings(); render(); } catch (e) { fail(e); } };
  document.getElementById("s-pw-save").onclick = async () => {
    const err = document.getElementById("s-pw-err"); err.hidden = true;
    try { await api("PUT", "/api/me/password", { current: document.getElementById("s-cur").value, password: document.getElementById("s-new").value }); toast(t("pw_changed")); closeSheet(); }
    catch (e) { err.textContent = e.code === "bad_credentials" ? t("err_bad_credentials") : errMsg(e); err.hidden = false; }
  };
}
async function setLang(l) {
  if (!LANG_NAMES[l] || l === lang) { closeSheet(); return; }
  setLangLocal(l); ui.deck = null; ui.fridgeRes = null;
  try { me = (await api("PATCH", "/api/me", { lang: l })).user; await loadState(); } catch (e) { fail(e); }
  closeSheet(); render();
}

function openPicker(meal) {
  const ml = mealName(meal), cur = (state.plan[ui.selected] || {})[meal];
  const list = state.recipes.slice().sort((a, b) => a.name.localeCompare(b.name, LOCALE[lang])).map((r) => `<button class="rcard row" data-assign="${esc(r.id)}" data-meal="${meal}">${coverHTML(r, "cv-mini")}<span class="rtext"><span class="rn">${esc(r.name)}</span><span class="rm">${r.time ? esc(t("min", r.time)) : ""}${r.id === cur ? ` <span class="badge">${esc(t("planned"))}</span>` : ""}</span></span></button>`).join("");
  openSheet(t("pick_meal", ml), `<div class="pick">${list || `<div class="empty-state">${esc(t("no_recipes"))}</div>`}</div>
   <div class="actions" style="margin-top:14px"><button class="ghost" data-act="new">${esc(t("new_recipe_btn"))}</button>${cur ? `<button class="ghost danger" data-unassign="${meal}">${esc(t("clear_meal", ml))}</button>` : ""}</div>`);
}
function openDetail(id, meal) {
  const r = recipeById(id); if (!r) return;
  const extra = meal ? `<button class="ghost" data-pickmeal="${meal}">${esc(t("swap"))}</button><button class="ghost danger" data-unassign="${meal}">${esc(t("remove_day"))}</button>`
    : `<button class="primary" data-act="plan" data-id="${esc(r.id)}">${esc(t("add_to_plan"))}</button>`;
  openSheet(r.name, `<div class="detail">
   ${coverHTML(r, "cv-hero")}
   <div class="rm sub" style="margin-top:12px">${esc(metaLine(r))}${r.example ? ` · <span class="badge">${esc(t("example_badge"))}</span>` : ""}</div>
   ${safeUrl(r.source) ? `<div style="margin-top:8px"><a href="${esc(safeUrl(r.source))}" target="_blank" rel="noopener noreferrer" style="color:var(--accent);font-weight:600;overflow-wrap:anywhere">${esc(t("original"))}</a></div>` : ""}
   <h3>${esc(t("ingredients"))}</h3>${(r.ingredients || []).length ? `<ul>${r.ingredients.map((i) => `<li>${esc(i)}</li>`).join("")}</ul>` : `<div class="sub">${esc(t("none_listed"))}</div>`}
   <h3>${esc(t("steps"))}</h3>${(r.steps || []).length ? `<ol>${r.steps.map((s) => `<li>${esc(s)}</li>`).join("")}</ol>` : `<div class="sub">${esc(t("none_listed"))}</div>`}
   <div class="actions" style="margin-top:20px">${extra}<button class="ghost" data-edit="${esc(r.id)}">${esc(t("edit"))}</button></div>
   <h3>${esc(t("with_claude"))}</h3>${aiReady() ? `<div class="chips"><button class="chip" data-tx="translate" data-id="${esc(r.id)}">${esc(t("translate"))}</button><button class="chip" data-tx="scale" data-id="${esc(r.id)}">${esc(t("change_servings"))}</button><button class="chip" data-tx="swap" data-id="${esc(r.id)}">${esc(t("swap_ingredients"))}</button></div>` : needClaude()}</div>`);
}
function openPlanTo(id) {
  const r = recipeById(id); let chosenDay = ui.selected, chosenMeal = "dinner";
  const draw = () => {
    let days = ""; for (let i = 0; i < 7; i++) { const d = addDays(ui.weekStart, i), k = key(d); days += `<button class="chip" aria-pressed="${k === chosenDay}" data-pday="${k}">${esc(wdDay(d))}</button>`; }
    const meals = MEALS.map((m) => `<button class="chip" aria-pressed="${m === chosenMeal}" data-pmeal="${m}">${esc(mealName(m))}</button>`).join("");
    openSheet(t("plan_x", r.name), `<div class="field"><label>${esc(t("day"))}</label><div class="chips">${days}</div></div><div class="field"><label>${esc(t("meal"))}</label><div class="chips">${meals}</div></div>
     <div class="actions"><button class="primary" id="confirmplan">${esc(t("add_to_plan"))}</button></div>`);
    root.querySelectorAll("[data-pday]").forEach((b) => (b.onclick = () => { chosenDay = b.dataset.pday; draw(); }));
    root.querySelectorAll("[data-pmeal]").forEach((b) => (b.onclick = () => { chosenMeal = b.dataset.pmeal; draw(); }));
    document.getElementById("confirmplan").onclick = () => { assign(chosenDay, chosenMeal, id); ui.selected = chosenDay; closeSheet(); render(); toast(t("added_plan")); };
  };
  draw();
}
function assign(day, meal, recipeId) {
  (state.plan[day] = state.plan[day] || {})[meal] = recipeId;
  api("PUT", `/api/plan/${day}/${meal}`, { recipeId }).catch((e) => { fail(e); loadState().then(render); });
}
function unassign(day, meal) {
  const p = state.plan[day]; if (p) { delete p[meal]; if (!Object.keys(p).length) delete state.plan[day]; }
  api("DELETE", `/api/plan/${day}/${meal}`).catch((e) => { fail(e); loadState().then(render); });
}
let pendingMeal = null;

/* ---------- import ---------- */
function openImport() {
  let shots = [];
  const ai = aiReady();
  openSheet(t("import_title"), `<form id="imf" novalidate>
   <div class="field"><label for="im-url">${esc(t("link"))}</label><input id="im-url" type="url" inputmode="url" placeholder="https://…"><span class="hint">${esc(t("link_hint2"))}</span></div>
   ${ai ? `<div class="field"><label for="im-text">${esc(t("or_paste"))}</label><textarea id="im-text" placeholder="${esc(t("text_ph"))}"></textarea></div>
   <div class="field"><label for="im-img">${esc(t("shots"))}</label><input id="im-img" type="file" accept="image/*" multiple><span class="hint" id="im-imgn">${esc(t("shots_hint"))}</span></div>`
    : `<p class="hint">${esc(t("import_need_claude"))}</p>`}
   <div class="field" id="im-err" hidden><span class="danger" id="im-errt"></span></div>
   <div class="actions"><button class="primary" type="submit" id="im-go">${esc(t("get_recipe"))}</button></div></form>`);
  const ii = document.getElementById("im-img");
  if (ii) ii.addEventListener("change", () => { shots = [...ii.files].slice(0, MAX_PHOTOS); document.getElementById("im-imgn").textContent = t("shots_ready", shots.length); });
  const showErr = (m) => { document.getElementById("im-errt").textContent = m; document.getElementById("im-err").hidden = false; const b = document.getElementById("im-go"); b.disabled = false; b.textContent = t("get_recipe"); };
  document.getElementById("imf").addEventListener("submit", async (e) => {
    e.preventDefault();
    const url = document.getElementById("im-url").value.trim();
    const textEl = document.getElementById("im-text"), text = textEl ? textEl.value.trim() : "";
    if (!text && !shots.length && !url) { showErr(t("err_paste_first")); return; }
    const b = document.getElementById("im-go"); b.disabled = true; document.getElementById("im-err").hidden = true;
    try {
      if (!text && !shots.length) {
        b.textContent = t("fetching");
        const r = await api("POST", "/api/import/url", { url });
        openEditor(null, Object.assign(r.draft, { photo: r.photo || undefined, photoNote: r.photo ? t("photo_from_link") : "" }));
        return;
      }
      b.textContent = t("reading");
      const imgs = shots.length ? await Promise.all(shots.map((f) => shrink(f))) : [];
      const parts = await Promise.all(imgs.map(blobToPart));
      const r = await api("POST", "/api/ai/extract", { text, url, images: parts });
      const d = r.draft;
      if (r.image && imgs[r.image.shot]) { const cut = await cropBlob(imgs[r.image.shot], r.image.box); if (cut) { d.photoBlob = cut; d.photoNote = t("photo_from_shot"); } }
      openEditor(null, d);
    } catch (ex) { showErr(errMsg(ex)); }
  });
}

/* ---------- editor ---------- */
function openEditor(id, prefill) {
  const r = id ? recipeById(id) : prefill || { name: "", time: "", servings: "", ingredients: [], steps: [] };
  let newPhoto = (prefill && prefill.photoBlob) || null, newUrl = newPhoto ? URL.createObjectURL(newPhoto) : "", dropPhoto = false;
  const keepPhoto = r.photo || null;
  const drawCover = () => {
    const box = document.getElementById("edcov"); if (!box) return;
    const nm = document.getElementById("f-name").value.trim() || r.name || "";
    const src = newUrl || (keepPhoto && !dropPhoto ? photoUrl(keepPhoto) : "");
    box.innerHTML = coverHTML({ name: nm, kind: r.kind, ingredients: r.ingredients }, "cv-edit", src || "");
    document.getElementById("ed-rm").hidden = !src;
    const fromPrefill = prefill && ((newPhoto && newPhoto === prefill.photoBlob) || (!newPhoto && keepPhoto && !dropPhoto));
    document.getElementById("ed-hint").textContent = fromPrefill && prefill.photoNote ? prefill.photoNote : src ? "" : t("photo_hint");
  };
  openSheet(id ? t("edit_recipe") : prefill ? t("check_import") : t("new_recipe"), `<form id="rf" novalidate>
   ${prefill ? `<p class="hint" style="margin-top:0">${esc(t("check_hint"))}</p>` : ""}
   <div class="field"><label>${esc(t("photo"))}</label><div id="edcov"></div>
    <div class="photorow" style="margin-top:8px">
      <label class="ghost photobtn" for="ed-cam"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M4 8h3l2-3h6l2 3h3v11H4z"/><circle cx="12" cy="13" r="3.5"/></svg>${esc(t("take_photo"))}</label>
      <label class="ghost photobtn" for="ed-pick"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><rect x="3" y="5" width="18" height="14" rx="2"/><circle cx="9" cy="10" r="1.6"/><path d="M21 16l-5-5-8 8"/></svg>${esc(t("choose_photo"))}</label>
      <input id="ed-cam" class="vh" type="file" accept="image/*" capture="environment"><input id="ed-pick" class="vh" type="file" accept="image/*"></div>
    <button type="button" class="ghost danger" id="ed-rm" style="margin-top:8px" hidden>${esc(t("remove_photo"))}</button>
    <span class="hint" id="ed-hint"></span></div>
   <div class="field"><label for="f-name">${esc(t("name"))}</label><input id="f-name" required value="${esc(r.name)}" placeholder="${esc(t("name_ph"))}"></div>
   <div class="row2"><div class="field"><label for="f-time">${esc(t("time_min"))}</label><input id="f-time" inputmode="numeric" value="${esc(r.time)}" placeholder="30"></div>
   <div class="field"><label for="f-serv">${esc(t("servings_lbl"))}</label><input id="f-serv" inputmode="numeric" value="${esc(r.servings)}" placeholder="4"></div></div>
   <div class="field"><label for="f-ing">${esc(t("ingredients"))}</label><textarea id="f-ing" placeholder="${esc(t("ing_ph"))}">${esc((r.ingredients || []).join("\n"))}</textarea><span class="hint">${esc(t("ing_hint"))}</span></div>
   <div class="field"><label for="f-steps">${esc(t("steps"))}</label><textarea id="f-steps" placeholder="${esc(t("steps_ph"))}">${esc((r.steps || []).join("\n"))}</textarea><span class="hint">${esc(t("steps_hint"))}</span></div>
   <div class="field"><label for="f-src">${esc(t("source"))}</label><input id="f-src" type="url" inputmode="url" value="${esc(r.source || "")}" placeholder="${esc(t("optional"))}"></div>
   <div class="field" id="err" hidden><span class="danger" id="errt">${esc(t("err_name"))}</span></div>
   <div class="actions"><button class="primary" type="submit" id="f-save">${esc(t("save_recipe"))}</button>${id ? `<button class="ghost danger" type="button" data-del="${esc(id)}">${esc(t("delete"))}</button>` : ""}</div></form>`);
  drawCover();
  document.getElementById("f-name").addEventListener("change", drawCover);
  for (const idn of ["ed-cam", "ed-pick"]) {
    const inp = document.getElementById(idn);
    inp.addEventListener("change", () => { const f = inp.files && inp.files[0]; if (!f) return; if (newUrl) URL.revokeObjectURL(newUrl); newPhoto = f; newUrl = URL.createObjectURL(f); dropPhoto = false; drawCover(); });
  }
  document.getElementById("ed-rm").onclick = () => { if (newUrl) URL.revokeObjectURL(newUrl); newPhoto = null; newUrl = ""; dropPhoto = true; drawCover(); };
  document.getElementById("rf").addEventListener("submit", async (e) => {
    e.preventDefault();
    const err = document.getElementById("err"), errt = document.getElementById("errt");
    const name = document.getElementById("f-name").value.trim();
    if (!name) { errt.textContent = t("err_name"); err.hidden = false; document.getElementById("f-name").focus(); return; }
    const lines = (v) => v.split("\n").map((s) => s.trim()).filter(Boolean);
    const body = {
      name, kind: r.kind, time: document.getElementById("f-time").value, servings: document.getElementById("f-serv").value,
      ingredients: lines(document.getElementById("f-ing").value), steps: lines(document.getElementById("f-steps").value),
      source: safeUrl(document.getElementById("f-src").value.trim()),
    };
    const sb = document.getElementById("f-save"); sb.disabled = true; sb.textContent = t("saving");
    try {
      if (newPhoto) { try { body.photo = await uploadPhoto(newPhoto); } catch (ex) { toast(t("photo_fail")); if (!dropPhoto && keepPhoto) body.photo = keepPhoto; } }
      else if (!dropPhoto && keepPhoto) body.photo = keepPhoto;
      if (!id && pendingMeal) { body.planDay = ui.selected; body.planMeal = pendingMeal; }
      const res = id ? await api("PUT", "/api/recipes/" + encodeURIComponent(id), body) : await api("POST", "/api/recipes", body);
      upsertRecipe(res.recipe);
      if (!id && pendingMeal) (state.plan[ui.selected] = state.plan[ui.selected] || {})[pendingMeal] = res.recipe.id;
      if (newUrl) URL.revokeObjectURL(newUrl);
      pendingMeal = null; closeSheet(); render(); toast(id ? t("recipe_saved") : t("recipe_added"));
    } catch (ex) { errt.textContent = errMsg(ex); err.hidden = false; sb.disabled = false; sb.textContent = t("save_recipe"); }
  });
}
function confirmDelete(id) {
  const r = recipeById(id);
  openSheet(t("del_title"), `<p>${esc(t("del_body", r.name))}</p>
   <div class="actions"><button class="primary" style="background:var(--warn)" data-delyes="${esc(id)}">${esc(t("delete"))}</button><button class="ghost" data-edit="${esc(id)}">${esc(t("keep"))}</button></div>`);
}
async function addRecipe(d, source, photo) {
  const res = await api("POST", "/api/recipes", { name: d.name, kind: d.kind, time: d.time, servings: d.servings, ingredients: d.ingredients, steps: d.steps, source, photo });
  upsertRecipe(res.recipe); return res.recipe;
}

/* ---------- Claude: transform ---------- */
function recipePreview(r) {
  return `<div class="preview"><div class="sub">${esc(metaLine(r))}</div>
  <h3>${esc(t("ingredients"))}</h3><ul>${r.ingredients.map((i) => `<li>${esc(i)}</li>`).join("")}</ul><h3>${esc(t("steps"))}</h3><ol>${r.steps.map((s) => `<li>${esc(s)}</li>`).join("")}</ol></div>`;
}
function openTransform(id, mode) {
  const r = recipeById(id); if (!r) return;
  const titles = { translate: t("translate"), scale: t("change_servings"), swap: t("swap_ingredients") };
  const order = [lang, ...Object.keys(LANG_NAMES).filter((l) => l !== lang)];
  const LANGS = [...order.map((l) => LANG_NAMES[l]), "Español", "Français", "Deutsch", "한국어", "中文"];
  let opts = "";
  if (mode === "translate") opts = `<div class="chips">${LANGS.map((l) => `<button class="chip" data-opt="${esc(l)}">${esc(l)}</button>`).join("")}</div><div class="field" style="margin-top:12px"><label for="tx-other">${esc(t("other_lang"))}</label><input id="tx-other" placeholder="${esc(t("other_lang_ph"))}"></div>`;
  if (mode === "scale") opts = `<p class="sub" style="margin-top:0">${esc(t("now_serv", r.servings))}</p><div class="chips">${[1, 2, 3, 4, 6, 8, 10].map((n) => `<button class="chip" data-opt="${n}">${esc(t("servings", n))}</button>`).join("")}</div>`;
  if (mode === "swap") opts = `<div class="chips">${t("swap_opts").map((l) => `<button class="chip" data-opt="${esc(l)}">${esc(l)}</button>`).join("")}</div><div class="field" style="margin-top:12px"><label for="tx-other">${esc(t("describe"))}</label><input id="tx-other" placeholder="${esc(t("describe_ph"))}"></div>`;
  openSheet(`${titles[mode]}: ${r.name}`, `<div id="txBody">${opts}<div class="actions" style="margin-top:14px"><button class="primary" id="tx-go">${esc(mode === "translate" ? t("translate") : mode === "scale" ? t("rescale") : t("adapt"))}</button></div><div id="txMsg" style="margin-top:12px"></div></div>`);
  let pick = null;
  root.querySelectorAll("[data-opt]").forEach((b) => (b.onclick = () => { pick = b.dataset.opt; root.querySelectorAll("[data-opt]").forEach((x) => x.setAttribute("aria-pressed", x === b)); }));
  document.getElementById("tx-go").onclick = async () => {
    const other = document.getElementById("tx-other"), value = (other && other.value.trim()) || pick;
    const msg = document.getElementById("txMsg");
    if (!value) { msg.innerHTML = `<span class="danger">${esc(t("pick_first"))}</span>`; return; }
    msg.innerHTML = loadingHTML(t("working")); document.getElementById("tx-go").disabled = true;
    try {
      const out = (await api("POST", "/api/ai/transform", { recipeId: id, mode, value })).draft;
      document.getElementById("txBody").innerHTML = `<h2 style="font-size:1.2rem;margin:0 0 4px">${esc(out.name)}</h2>${recipePreview(out)}
        <div class="actions" style="margin-top:18px"><button class="primary" id="tx-new">${esc(t("save_new"))}</button><button class="ghost" id="tx-rep">${esc(t("replace_orig"))}</button></div>`;
      document.getElementById("tx-new").onclick = async () => { try { const nr = await addRecipe(out, r.source, r.photo); closeSheet(); render(); toast(t("saved_x", nr.name)); openDetail(nr.id); } catch (e) { fail(e); } };
      document.getElementById("tx-rep").onclick = async () => {
        try { const res = await api("PUT", "/api/recipes/" + encodeURIComponent(r.id), Object.assign({}, out, { source: r.source, photo: r.photo })); upsertRecipe(res.recipe); closeSheet(); render(); toast(t("updated")); openDetail(r.id); } catch (e) { fail(e); }
      };
    } catch (err) { msg.innerHTML = `<span class="danger">${esc(errMsg(err))}</span>`; document.getElementById("tx-go").disabled = false; }
  };
}

/* ---------- Claude: auto-plan ---------- */
function openFillWeek() {
  if (!state.recipes.length) { openSheet(t("autoplan"), `<p>${esc(t("autoplan_need"))}</p>`); return; }
  const meals = new Set(["dinner"]);
  const draw = () => {
    openSheet(t("autoplan_title"), `<div id="fwBody"><p class="sub" style="margin-top:0">${esc(t("autoplan_intro"))}</p>
    <div class="field"><label>${esc(t("meals_fill"))}</label><div class="chips">${MEALS.map((m) => `<button class="chip" data-fm="${m}" aria-pressed="${meals.has(m)}">${esc(mealName(m))}</button>`).join("")}</div></div>
    <div class="field"><label for="fw-notes">${esc(t("notes_lbl"))}</label><input id="fw-notes" value="${esc(ui.fwNotes || "")}" placeholder="${esc(t("notes_ph"))}"></div>
    <div class="actions"><button class="primary" id="fw-go">${esc(t("suggest_plan"))}</button></div><div id="fwMsg" style="margin-top:12px"></div></div>`);
    root.querySelectorAll("[data-fm]").forEach((b) => (b.onclick = () => { const m = b.dataset.fm; if (meals.has(m)) meals.delete(m); else meals.add(m); if (!meals.size) meals.add(m); ui.fwNotes = document.getElementById("fw-notes").value; draw(); }));
    document.getElementById("fw-go").onclick = run;
  };
  const run = async () => {
    ui.fwNotes = document.getElementById("fw-notes").value.trim();
    const slots = [];
    for (let i = 0; i < 7; i++) {
      const d = addDays(ui.weekStart, i), k = key(d); if (k < todayKey) continue; const p = state.plan[k] || {};
      for (const m of MEALS) if (meals.has(m) && !(p[m] && recipeById(p[m]))) slots.push({ date: k, weekday: ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"][d.getDay()], meal: m });
    }
    const msg = document.getElementById("fwMsg");
    if (!slots.length) { msg.innerHTML = `<span class="sub">${esc(t("already_planned"))}</span>`; return; }
    msg.innerHTML = loadingHTML(t("planning")); document.getElementById("fw-go").disabled = true;
    const already = [];
    for (let i = 0; i < 7; i++) { const k = key(addDays(ui.weekStart, i)), p = state.plan[k] || {}; for (const m in p) { const r = recipeById(p[m]); if (r) already.push(k + " " + m + ": " + r.name); } }
    try {
      const out = await api("POST", "/api/ai/autoplan", { slots, already, notes: ui.fwNotes });
      const valid = out.plan.filter((x) => recipeById(x.id));
      valid.sort((a, b) => (a.date + MEALS.indexOf(a.meal)).localeCompare(b.date + MEALS.indexOf(b.meal)));
      document.getElementById("fwBody").innerHTML = `${out.note ? `<p class="sub" style="margin-top:0">${esc(out.note)}</p>` : ""}<div class="shop">${valid.map((x) => {
        const d = new Date(x.date + "T00:00:00");
        return `<div class="item"><span style="width:92px;flex:none;font-size:.78rem;color:var(--muted);font-weight:700;letter-spacing:.03em">${esc(wdDay(d))}<br>${esc(mealName(x.meal))}</span><span style="flex:1;min-width:0;font-weight:600">${esc(recipeById(x.id).name)}</span></div>`;
      }).join("")}</div>
        <div class="actions" style="margin-top:16px"><button class="primary" id="fw-apply">${esc(t("apply_week"))}</button><button class="ghost" id="fw-again">${esc(t("try_again"))}</button></div>`;
      document.getElementById("fw-apply").onclick = async () => {
        try {
          await api("POST", "/api/plan/bulk", { entries: valid.map((x) => ({ day: x.date, meal: x.meal, recipeId: x.id })) });
          for (const x of valid) (state.plan[x.date] = state.plan[x.date] || {})[x.meal] = x.id;
          closeSheet(); render(); toast(t("week_planned"));
        } catch (e) { fail(e); }
      };
      document.getElementById("fw-again").onclick = draw;
    } catch (err) { msg.innerHTML = `<span class="danger">${esc(errMsg(err))}</span>`; document.getElementById("fw-go").disabled = false; }
  };
  draw();
}

/* ---------- Claude: smart shopping list ---------- */
async function tidyShop() {
  const items = shoppingItems(), wk = key(ui.weekStart), st = document.getElementById("tidyStatus");
  if (st) st.innerHTML = `<div style="margin-bottom:14px">${loadingHTML(t("tidying"))}</div>`;
  try {
    const out = await api("POST", "/api/ai/tidy", { week: wk, sig: shopSig(items), items: items.map((i) => ({ text: i.text, times: i.count, from: i.from })) });
    state.smart[wk] = { sig: out.sig, groups: out.groups }; ui.shopMode = "aisle"; render();
  } catch (err) { if (st) st.innerHTML = `<p class="danger" style="margin:0 0 14px">${esc(errMsg(err))}</p>`; }
}

/* ---------- Ideas tab ---------- */
function renderIdeas() {
  if (!aiReady()) {
    app.innerHTML = head(t("ideas_title"), esc(t("ideas_sub"))) + `<section class="panel"><h2>${esc(t("discover"))}</h2><p>${esc(t("discover_p"))}</p></section>
      <section class="panel"><h2>${esc(t("fridge_title"))}</h2><p>${esc(t("fridge_p"))}</p></section>${needClaude()}`;
    return;
  }
  const deck = ui.deck || [];
  let deckHTML;
  if (ui.dealing) deckHTML = `<div class="panel">${loadingHTML(t("dealing"))}</div>`;
  else if (deck.length) {
    const top = deck[0], next = deck[1];
    const face = (r, cls) => `<div class="card ${cls}" ${cls ? 'aria-hidden="true"' : `id="topCard" tabindex="0" aria-label="${esc(t("card_aria", r.name))}"`}>
      <span class="stamp yes">${esc(t("stamp_save"))}</span><span class="stamp no">${esc(t("stamp_skip"))}</span>
      ${ui.flipped && !cls ? `<div class="kicker">${esc(r.name)}</div><div class="back"><strong>${esc(t("ingredients"))}</strong><ul>${r.ingredients.map((i) => `<li>${esc(i)}</li>`).join("")}</ul><strong>${esc(t("steps"))}</strong><ol>${r.steps.map((s) => `<li>${esc(s)}</li>`).join("")}</ol></div>`
        : `${coverHTML(r, "cv-card")}<div class="kicker">${esc(metaLine(r))}</div><div class="cn">${esc(r.name)}</div><div class="pitch">${esc(r.pitch || "")}</div>
         <div class="chips">${r.ingredients.slice(0, 4).map((i) => `<span class="chip" style="font-weight:500">${esc(i)}</span>`).join("")}${r.ingredients.length > 4 ? `<span class="chip" style="font-weight:500">+${r.ingredients.length - 4}</span>` : ""}</div>`}
      <div class="fliphint">${esc(ui.flipped && !cls ? t("flip_back") : t("flip_front"))}</div></div>`;
    deckHTML = `<div class="deck">${next ? face(next, "behind") : ""}${face(top, "")}</div>
      <div class="deckbtns"><button class="round no" data-card="skip" aria-label="${esc(t("skip"))}">✕</button><button class="round" data-card="flip" aria-label="${esc(t("flip"))}">↺</button><button class="round yes" data-card="save" aria-label="${esc(t("save_recipe"))}">♥</button></div>
      <p class="sub" style="text-align:center;margin:10px 0 0">${esc(t("cards_left", deck.length))}</p>`;
  } else deckHTML = `<div class="actions"><button class="primary" data-act="deal">${esc(ui.dealtOnce ? t("deal_more") : t("deal"))}</button></div>`;
  const fr = ui.fridgeRes, photos = ui.fridgePhotos;
  app.innerHTML = head(t("ideas_title"), esc(t("ideas_sub"))) + `
  <section class="panel"><h2>${esc(t("discover"))}</h2><p>${esc(t("discover_p"))}</p>
    <input id="pref" value="${esc(ui.pref || "")}" placeholder="${esc(t("pref_ph"))}" aria-label="${esc(t("pref_ph"))}">
    ${deckHTML}<div id="dealMsg"></div></section>
  <section class="panel"><h2>${esc(t("fridge_title"))}</h2><p>${esc(t("fridge_p"))}</p>
    <div class="photorow">
      <label class="ghost photobtn" for="fr-cam"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M4 8h3l2-3h6l2 3h3v11H4z"/><circle cx="12" cy="13" r="3.5"/></svg>${esc(t("take_photo"))}</label>
      <label class="ghost photobtn" for="fr-pick"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><rect x="3" y="5" width="18" height="14" rx="2"/><circle cx="9" cy="10" r="1.6"/><path d="M21 16l-5-5-8 8"/></svg>${esc(t("choose_photos"))}</label>
      <input id="fr-cam" class="vh" type="file" accept="image/*" capture="environment"><input id="fr-pick" class="vh" type="file" accept="image/*" multiple>
    </div>
    ${photos.length ? `<div class="thumbs">${photos.map((p, i) => `<div class="thumb"><img src="${p.url}" alt=""><button data-rmphoto="${i}" aria-label="${esc(t("remove_photo"))}">✕</button></div>`).join("")}</div>` : ""}
    <textarea id="fridge" placeholder="${esc(t("fridge_ph"))}" aria-label="${esc(t("fridge_aria"))}">${esc(ui.fridge || "")}</textarea>
    <div class="actions"><button class="primary" data-act="fridge" ${ui.fridgeBusy ? "disabled" : ""}>${esc(t("find"))}</button></div>
    ${ui.fridgeBusy ? loadingHTML(photos.length ? t("looking_photo") : t("looking")) : ""}${ui.fridgeErr ? `<span class="danger">${esc(ui.fridgeErr)}</span>` : ""}
    ${fr ? `${fr.seen.length ? `<div class="sectionlabel" style="margin-top:4px">${esc(t("spotted"))}</div><div class="chips">${fr.seen.map((s) => `<span class="chip" style="font-weight:500">${esc(s)}</span>`).join("")}</div>` : ""}
      ${fr.matches.length ? `<div class="sectionlabel" style="margin-top:4px">${esc(t("from_yours"))}</div><div class="list">${fr.matches.map((m) => {
        const r = recipeById(m.id); if (!r) return "";
        return `<button class="rcard row" data-recipe="${esc(r.id)}">${coverHTML(r, "cv-mini")}<span class="rtext"><span class="rn">${esc(r.name)}</span>${m.uses.length ? `<span class="rm">${esc(t("uses", m.uses.join(", ")))}</span>` : ""}${m.missing.length ? `<span class="rm">${esc(t("missing", m.missing.join(", ")))}</span>` : `<span class="rm" style="color:var(--accent);font-weight:600">${esc(t("have_all"))}</span>`}</span></button>`;
      }).join("")}</div>` : `<p>${esc(t("none_fit"))}</p>`}
      ${fr.ideas.length ? `<div class="sectionlabel" style="margin-top:4px">${esc(t("new_ideas"))}</div><div class="list">${fr.ideas.map((r, i) => `<div class="rcard"><span class="rn">${esc(r.name)}</span><span class="rm">${esc([r.time ? t("min", r.time) : "", r.pitch || ""].filter(Boolean).join(" · "))}</span>
        <div class="actions"><button class="ghost" data-idea="${i}">${esc(t("view"))}</button><button class="primary" data-ideasave="${i}" ${r.saved ? "disabled" : ""}>${esc(r.saved ? t("saved") : t("save"))}</button></div></div>`).join("")}</div>` : ""}` : ""}
  </section>
  <section class="panel"><h2>${esc(t("planweek_title"))}</h2><p>${esc(t("planweek_p"))}</p><div class="actions"><button class="ghost" data-act="fillweek">${esc(t("autoplan_btn"))}</button></div></section>`;
  document.getElementById("pref").addEventListener("input", (e) => (ui.pref = e.target.value));
  document.getElementById("fridge").addEventListener("input", (e) => (ui.fridge = e.target.value));
  for (const idn of ["fr-cam", "fr-pick"]) { const inp = document.getElementById(idn); inp.addEventListener("change", () => addPhotos(inp.files)); }
  wireCard();
}
function addPhotos(files) {
  let over = false;
  for (const f of [...files]) { if (f.type && !/^image\//.test(f.type)) continue; if (ui.fridgePhotos.length >= MAX_PHOTOS) { over = true; break; } ui.fridgePhotos.push({ file: f, url: URL.createObjectURL(f) }); }
  ui.fridgeErr = over ? t("photo_max", MAX_PHOTOS) : ""; renderIdeas();
}
async function deal() {
  ui.dealing = true; ui.flipped = false; renderIdeas();
  try { const out = await api("POST", "/api/ai/suggest", { pref: ui.pref || "" }); ui.deck = out.recipes; ui.dealtOnce = true; ui.dealing = false; renderIdeas(); }
  catch (err) { ui.dealing = false; renderIdeas(); const m = document.getElementById("dealMsg"); if (m) m.innerHTML = `<span class="danger">${esc(errMsg(err))}</span>`; }
}
async function cardAct(act) {
  const deck = ui.deck || []; if (!deck.length) return;
  if (act === "flip") { ui.flipped = !ui.flipped; renderIdeas(); return; }
  const r = deck.shift(); ui.flipped = false;
  if (act === "save") { renderIdeas(); try { await addRecipe(r); toast(t("saved_x", r.name)); } catch (e) { fail(e); } }
  else { state.skipped.push(r.name); renderIdeas(); api("POST", "/api/skipped", { name: r.name }).catch(() => {}); }
}
function wireCard() {
  const c = document.getElementById("topCard"); if (!c) return;
  let x0 = null, y0 = 0, dx = 0, moved = false;
  const yes = c.querySelector(".stamp.yes"), no = c.querySelector(".stamp.no");
  c.addEventListener("pointerdown", (e) => { x0 = e.clientX; y0 = e.clientY; dx = 0; moved = false; c.classList.add("dragging"); });
  c.addEventListener("pointermove", (e) => {
    if (x0 === null) return; dx = e.clientX - x0; const dy = e.clientY - y0;
    if (!moved && Math.abs(dy) > Math.abs(dx) && Math.abs(dy) > 8) { x0 = null; c.classList.remove("dragging"); return; }
    if (Math.abs(dx) > 6) { moved = true; try { c.setPointerCapture(e.pointerId); } catch (_) { /* ignore */ } }
    if (moved) { c.style.transform = `translateX(${dx}px) rotate(${dx / 18}deg)`; yes.style.opacity = Math.max(0, Math.min(1, dx / 90)); no.style.opacity = Math.max(0, Math.min(1, -dx / 90)); }
  });
  const end = () => {
    if (x0 === null) return; x0 = null; c.classList.remove("dragging");
    if (!moved) { cardAct("flip"); return; }
    if (Math.abs(dx) > 90) { const dir = dx > 0 ? 1 : -1; c.style.transform = `translateX(${dir * 130}%) rotate(${dir * 18}deg)`; c.style.opacity = "0"; setTimeout(() => cardAct(dir > 0 ? "save" : "skip"), 220); }
    else { c.style.transform = ""; yes.style.opacity = 0; no.style.opacity = 0; }
  };
  c.addEventListener("pointerup", end);
  c.addEventListener("pointercancel", () => { x0 = null; c.classList.remove("dragging"); c.style.transform = ""; });
  c.addEventListener("keydown", (e) => { if (e.key === "ArrowRight") cardAct("save"); else if (e.key === "ArrowLeft") cardAct("skip"); else if (e.key === " " || e.key === "Enter") { e.preventDefault(); cardAct("flip"); } });
}
async function findFromFridge() {
  const have = (ui.fridge || "").trim(), photos = ui.fridgePhotos;
  if (!have && !photos.length) { ui.fridgeErr = t("fridge_need"); renderIdeas(); return; }
  ui.fridgeBusy = true; ui.fridgeErr = ""; ui.fridgeRes = null; renderIdeas();
  try {
    const parts = await Promise.all(photos.map(async (p) => blobToPart(await shrink(p.file))));
    ui.fridgeRes = await api("POST", "/api/ai/fridge", { have, images: parts });
  } catch (err) { ui.fridgeErr = errMsg(err); }
  ui.fridgeBusy = false; renderIdeas();
}

/* ---------- events ---------- */
nav.addEventListener("click", (e) => {
  const b = e.target.closest("[data-tab]"); if (!b) return;
  ui.tab = b.dataset.tab; try { localStorage.setItem("pp_tab", ui.tab); } catch (err) { /* ignore */ }
  render(); window.scrollTo(0, 0);
});

document.addEventListener("click", async (e) => {
  const tg = e.target.closest("button,[data-act],input[type=checkbox]"); if (!tg) return;
  const d = tg.dataset;
  if (d.authlang) { setLangLocal(d.authlang); renderAuth(); return; }
  if (d.authmode) { authMode = d.authmode; renderAuth(); return; }
  if (!me) return;
  if (d.act === "close") { closeSheet(); pendingMeal = null; return; }
  if (d.act === "settings") { openSettings(); return; }
  if (d.act === "signout") { try { await api("POST", "/api/auth/logout"); } catch (err) { /* ignore */ } me = null; closeSheet(); renderAuth(); return; }
  if (d.setlang) { setLang(d.setlang); return; }
  if (d.act === "prevweek" || d.act === "nextweek") { ui.weekStart = addDays(ui.weekStart, d.act === "prevweek" ? -7 : 7); ui.selected = key(ui.weekStart) === key(startOfWeek(new Date())) ? todayKey : key(ui.weekStart); render(); return; }
  if (d.day) { ui.selected = d.day; render(); return; }
  if (d.slot) { const p = state.plan[ui.selected] || {}; if (p[d.slot] && recipeById(p[d.slot])) openDetail(p[d.slot], d.slot); else { pendingMeal = d.slot; openPicker(d.slot); } return; }
  if (d.pickmeal) { pendingMeal = d.pickmeal; openPicker(d.pickmeal); return; }
  if (d.assign) { assign(ui.selected, d.meal, d.assign); pendingMeal = null; closeSheet(); render(); return; }
  if (d.unassign) { unassign(ui.selected, d.unassign); closeSheet(); render(); return; }
  if (d.act === "new") { openEditor(null); return; }
  if (d.act === "import") { openImport(); return; }
  if (d.recipe) { openDetail(d.recipe); return; }
  if (d.edit) { openEditor(d.edit); return; }
  if (d.del) { confirmDelete(d.del); return; }
  if (d.delyes) {
    const id = d.delyes;
    try { await api("DELETE", "/api/recipes/" + encodeURIComponent(id)); state.recipes = state.recipes.filter((r) => r.id !== id); dropFromPlan(id); closeSheet(); render(); toast(t("deleted")); } catch (err) { fail(err); }
    return;
  }
  if (d.act === "plan") { openPlanTo(d.id); return; }
  if (d.act === "clear-examples") {
    try { await api("POST", "/api/recipes/clear-examples"); const gone = state.recipes.filter((r) => r.example).map((r) => r.id); state.recipes = state.recipes.filter((r) => !r.example); gone.forEach(dropFromPlan); render(); } catch (err) { fail(err); }
    return;
  }
  if (d.act === "goweek") { ui.tab = "week"; render(); return; }
  if (d.act === "uncheck") {
    const wsk = key(ui.weekStart) + "|"; for (const k in state.checked) if (k.startsWith(wsk)) delete state.checked[k]; render();
    api("POST", "/api/checks/clear", { prefix: wsk }).catch(fail); return;
  }
  if (d.check !== undefined) {
    const on = tg.checked; if (on) state.checked[d.check] = true; else delete state.checked[d.check]; render();
    api("PUT", "/api/checks", { key: d.check, on }).catch(fail); return;
  }
  if (d.tx) { openTransform(d.id, d.tx); return; }
  if (d.card) { cardAct(d.card); return; }
  if (d.shopmode) { ui.shopMode = d.shopmode; renderShop(); return; }
  if (d.rmphoto !== undefined) { const p = ui.fridgePhotos.splice(+d.rmphoto, 1)[0]; if (p) URL.revokeObjectURL(p.url); renderIdeas(); return; }
  if (d.idea !== undefined) {
    const r = ui.fridgeRes && ui.fridgeRes.ideas[+d.idea];
    if (r) openSheet(r.name, recipePreview(r) + `<div class="actions" style="margin-top:18px"><button class="primary" data-ideasave="${d.idea}" ${r.saved ? "disabled" : ""}>${esc(r.saved ? t("saved") : t("save_to_recipes"))}</button></div>`);
    return;
  }
  if (d.ideasave !== undefined) {
    const r = ui.fridgeRes && ui.fridgeRes.ideas[+d.ideasave];
    if (r && !r.saved) { try { await addRecipe(r); r.saved = true; closeSheet(); render(); toast(t("saved_x", r.name)); } catch (err) { fail(err); } }
    return;
  }
  if (d.act === "fillweek") { openFillWeek(); return; }
  if (d.act === "tidy") { tidyShop(); return; }
  if (d.act === "deal") { deal(); return; }
  if (d.act === "fridge") { findFromFridge(); return; }
});
document.addEventListener("keydown", (e) => { if (e.key === "Escape" && root.innerHTML) { closeSheet(); pendingMeal = null; } });

let tt;
function toast(msg) { const el = document.getElementById("toast"); el.textContent = msg; el.hidden = false; clearTimeout(tt); tt = setTimeout(() => (el.hidden = true), 2200); }

/* ---------- boot ---------- */
(async function boot() {
  app.innerHTML = `<div class="empty-state" style="padding-top:30vh">${loadingHTML(t("loading"))}</div>`;
  try { me = (await api("GET", "/api/me")).user; setLangLocal(me.lang); await loadState(); render(); }
  catch (e) { me = null; renderAuth(); }
})();
})();
