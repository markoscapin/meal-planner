/* Meal Planner front end. Plain JS, no build step. Talks to the JSON API in /api. */
(function () {
"use strict";
const MEALS = ["breakfast", "lunch", "dinner"];
// The meals the account shows (Settings), and the slots in the plan: with side dishes on, lunch and dinner each
// get a side-dish slot right after them.
const SIDES = new Set(["lunch_side", "dinner_side"]);
const mealsOn = () => (me && me.meals) || ["breakfast", "lunch", "dinner"];
const mainMeals = () => MEALS.filter((m) => mealsOn().includes(m));
const slots = () => { const on = mealsOn(), out = []; for (const m of mainMeals()) { out.push(m); if (m !== "breakfast" && on.includes("sides")) out.push(m + "_side"); } return out; };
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
  const opts = { method, credentials: "same-origin", headers: { "x-requested-with": "meal-planner" } };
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
// Errors from the server name a pack string (`key`, with `params`; "@key" params are strings too), so they show in the
// app's language. Errors without one (network, or an older server) fall back to a general message per code.
const ERR_CODES = { network: "err_network", rate_limited: "err_rate", ai_rate_limited: "err_rate", ai_not_configured: "need_claude" };
function errMsg(e) {
  if (e && e.key && (STR[e.key] !== undefined || BASE[e.key] !== undefined)) return t(e.key, ...(e.params || []).map((p) => (String(p).startsWith("@") ? t(String(p).slice(1)) : p)));
  const k = e && ERR_CODES[e.code];
  return k ? t(k) : t("err_generic");
}
const fail = (e) => toast(errMsg(e));

/* ---------- state ---------- */
const todayKey = key(new Date());
let me = null;
// Premium (step pictures, recipe videos), from this server's subscription. Loaded after sign-in.
let premium = { state: "none", features: [] };
const hasPremium = (f) => premium.state === "active" && premium.features.includes(f);
async function loadPremium(fresh) { try { premium = await api("GET", "/api/premium" + (fresh ? "?fresh=1" : "")); } catch { /* keep the last answer */ } }
let state = { recipes: [], plan: {}, checked: {}, smart: {}, extras: {}, overrides: {}, itemPhotos: {}, skipped: [] };
let ui = { tab: "week", weekStart: startOfWeek(new Date()), selected: todayKey, query: "", fridgePhotos: [] };
try { const tb = localStorage.getItem("pp_tab"); if (tb) ui.tab = tb; } catch (e) { /* ignore */ }
const aiReady = () => !!(me && me.ai && me.ai.ready);
const usingExamples = () => state.recipes.some((r) => r.example);
function recipeById(id) { return state.recipes.find((r) => r.id === id); }
function upsertRecipe(r) { const i = state.recipes.findIndex((x) => x.id === r.id); if (i >= 0) state.recipes[i] = r; else state.recipes.push(r); }
function dropFromPlan(id) { for (const k in state.plan) { for (const m in state.plan[k]) if (state.plan[k][m] === id) delete state.plan[k][m]; } }
async function loadState() { state = await api("GET", "/api/state"); }
function setLangLocal(l) { lsSet("pp_lang", l); applyLang(l); buildCatalog(); }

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

/* ---------- typing with an input method (Japanese, Chinese, Korean…) ----------
   While text is being composed, Enter confirms the conversion and Escape cancels it: those keys belong to the input
   method, not to the app (no submitting a form, closing a sheet or clearing a field). Safari also sends that Enter
   just after composition ends, so a few milliseconds after it count too. */
let imeEndedAt = -1e9;
const imeBusy = (e) => e.isComposing || e.keyCode === 229 || performance.now() - imeEndedAt < 60;
document.addEventListener("compositionend", () => { imeEndedAt = performance.now(); }, true);
document.addEventListener("keydown", (e) => { if ((e.key === "Enter" || e.key === "Escape") && imeBusy(e)) e.stopImmediatePropagation(); }, true);
document.addEventListener("submit", (e) => { if (performance.now() - imeEndedAt < 60) { e.preventDefault(); e.stopImmediatePropagation(); } }, true);

/* ---------- motion ----------
   Page changes run through the View Transitions API (where the browser has it, and unless reduced motion is asked for):
   tabs slide in the direction of travel, Settings pushes in from the right like an iOS navigation stack (your picture
   flies from the header into place), and the tab bar's highlight glides between tabs. */
const reduceMotion = matchMedia("(prefers-reduced-motion: reduce)");
const TAB_ORDER = ["week", "recipes", "ideas", "shop"];
// The one light animation for content that changes in place (tabs, weeks): opacity only, run by the compositor.
function fadeIn(el) {
  if (!reduceMotion.matches && el.animate) el.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 140, easing: "ease-out" });
}
function navigate(kind, update) {
  const done = () => { update(); placeTabPill(); };
  // Tab switches: no page transition (it snapshots and animates whole pages). The new page just fades in quickly;
  // an opacity animation runs on the compositor, so it costs next to nothing.
  if (kind === "tab") {
    done();
    fadeIn(app);
    return;
  }
  if (!document.startViewTransition || reduceMotion.matches || document.hidden || !kind) { done(); return; }
  const html = document.documentElement;
  html.dataset.vt = kind;
  const vt = document.startViewTransition(done);
  vt.finished.finally(() => { if (html.dataset.vt === kind) delete html.dataset.vt; });
}
// The tab bar's highlight: one pill that stretches and glides to the chosen tab.
let tabPill = null, pillRect = null, pillSpring = false;
function placeTabPill() {
  const inner = nav.querySelector(".in"); if (!inner || nav.hidden) return;
  if (!tabPill) { tabPill = document.createElement("span"); tabPill.className = "tabpill"; tabPill.setAttribute("aria-hidden", "true"); inner.prepend(tabPill); }
  const cur = nav.querySelector('button[aria-current="page"]');
  if (!cur) { tabPill.style.opacity = "0"; return; }
  const a = inner.getBoundingClientRect(), b = cur.getBoundingClientRect();
  const next = { x: b.left - a.left - inner.clientLeft, y: b.top - a.top - inner.clientTop, w: b.width, h: b.height };
  // Positioned with `translate`, not `transform`: the lift effect's `scale` would multiply a transform's offset.
  const box = (r) => ({ translate: `${r.x}px ${r.y}px`, width: `${r.w}px`, height: `${r.h}px` });
  Object.assign(tabPill.style, box(next), { opacity: "1" });
  const prev = pillRect; pillRect = next;
  const spring = pillSpring; pillSpring = false;
  if (!prev || reduceMotion.matches || (prev.x === next.x && prev.y === next.y) || !tabPill.animate) return;
  if (spring) { // let go after a drag: settle onto the tab, overshooting a little, except at the ends of the bar
    const tabsEls = [...nav.querySelectorAll("button[data-tab]")], atEnd = cur === tabsEls[0] || cur === tabsEls[tabsEls.length - 1];
    tabPill.animate([box(prev), box(next)], { duration: 460, easing: atEnd ? "cubic-bezier(.2,.9,.25,1)" : "cubic-bezier(.3,1.5,.45,1)" });
  } else
  { // Stretch across both tabs halfway, squashing a little, then settle with a spring.
  const mid = { x: Math.min(prev.x, next.x), y: Math.min(prev.y, next.y), w: Math.max(prev.x + prev.w, next.x + next.w) - Math.min(prev.x, next.x), h: Math.max(prev.y + prev.h, next.y + next.h) - Math.min(prev.y, next.y) };
  tabPill.animate([box(prev), { ...box(mid), offset: 0.42, filter: "brightness(1.15)" }, box(next)], { duration: 520, easing: "cubic-bezier(.3,1.25,.4,1)" });
  }
  const icon = cur.querySelector("svg");
  if (icon && icon.animate) icon.animate([{ transform: "scale(1)" }, { transform: "scale(.78) rotate(-8deg)", offset: 0.3 }, { transform: "scale(1.18) rotate(4deg)", offset: 0.65 }, { transform: "scale(1)" }], { duration: 560, easing: "ease-out" });
}
addEventListener("resize", () => { pillRect = null; placeTabPill(); });

/* ---------- shell ---------- */
const app = document.getElementById("app");
const root = document.getElementById("sheetRoot");
const nav = document.querySelector("nav.tabs");
const WIDE = matchMedia("(min-width:1024px)"); // the sidebar layout (keep in step with styles.css)
WIDE.addEventListener("change", () => { if (me && !ui.page && ui.tab === "shop") render(); });
// The shopping list's add field on phones: an extension of the tab bar, right above it (desktop uses a "+" tile instead).
const dock = document.createElement("div");
dock.className = "dock"; dock.id = "shopDock"; dock.hidden = true;
nav.prepend(dock);
// Phones: with the keyboard open, lift the tab bar by the keyboard's height so the dock sits right on top of it
// (fixed elements otherwise stay behind the keyboard on iOS); the tabs hide meanwhile.
if (window.visualViewport) {
  const vv = window.visualViewport;
  const onKeyboard = () => {
    const kb = Math.max(0, Math.round(window.innerHeight - vv.height - vv.offsetTop));
    const open = kb > 80 && dock.contains(document.activeElement) && !matchMedia("(min-width:1024px)").matches;
    nav.classList.toggle("kb", open);
    nav.style.setProperty("--kb", open ? kb + "px" : "0px");
  };
  vv.addEventListener("resize", onKeyboard); vv.addEventListener("scroll", onKeyboard);
  dock.addEventListener("focusin", () => setTimeout(onKeyboard, 50));
  dock.addEventListener("focusout", () => setTimeout(onKeyboard, 50));
}
function head(title, sub, right) {
  return `<header class="top"><div style="min-width:0"><h1>${esc(title)}</h1>${sub ? `<div class="sub">${sub}</div>` : ""}</div>
  <div class="hright">${right || ""}${me ? `<button class="avatarbtn" data-act="settings" aria-label="${esc(t("settings") + ": " + (me.name || me.email))}" title="${esc(me.name || me.email)}">${avatarHTML(me)}</button>` : ""}</div></header>`;
}
/* ---------- account picture: your photo, else your Gravatar (fetched by the server), else your initials ---------- */
function initials(u) {
  const parts = String((u && (u.name || u.email)) || "?").trim().split(/[\s@._-]+/).filter(Boolean);
  return ([...(parts[0] || "?")][0] + (parts[1] ? [...parts[1]][0] : "")).toUpperCase();
}
const avatarHue = (s) => [...String(s || "")].reduce((h, c) => (h * 31 + c.codePointAt(0)) % 360, 140);
function avatarHTML(u, size) {
  const ph = u && u.avatar && u.avatar.photo;
  return `<span class="avatar${size ? " " + size : ""}" style="--h:${avatarHue(u && u.email)}" aria-hidden="true">${ph ? `<img src="/api/photos/${esc(ph)}" alt="">` : `<span>${esc(initials(u))}</span>`}</span>`;
}
function render() {
  document.documentElement.lang = lang;
  setAiName(me && me.ai && me.ai.name);
  if (!me) return renderAuth();
  nav.hidden = false;
  app.dataset.view = ui.page || ui.tab;
  if (ui.page || ui.tab !== "shop") { dock.hidden = true; dock.innerHTML = ""; }
  nav.querySelectorAll("button[data-tab]").forEach((b) => { b.setAttribute("aria-current", !ui.page && b.dataset.tab === ui.tab ? "page" : "false"); b.querySelector("span").textContent = t("tab_" + b.dataset.tab); });
  if (ui.page === "settings") renderSettings(); else if (ui.tab === "week") renderWeek(); else if (ui.tab === "recipes") renderRecipes(); else if (ui.tab === "ideas") renderIdeas(); else renderShop();
  placeTabPill();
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
  nav.hidden = true; root.innerHTML = ""; app.dataset.view = "auth"; document.documentElement.lang = lang;
  if (!authOpts) { try { authOpts = await api("GET", "/api/auth/options"); } catch (e) { authOpts = { signupOpen: false }; } if (authOpts.firstUser) authMode = "signup"; }
  const signup = authMode === "signup" && authOpts.signupOpen;
  app.innerHTML = `<div class="auth">
    <div class="authlang chips">${Object.keys(LANG_NAMES).map((l) => `<button class="chip" data-authlang="${esc(l)}" aria-pressed="${l === lang}" lang="${esc(l)}">${esc(LANG_NAMES[l])}</button>`).join("")}</div>
    <div class="authbrand">${coverHTML({ name: "Meal Planner", kind: "pasta" }, "cv-mini")}<div><h1>Meal Planner</h1><div class="sub">${esc(t("auth_tagline"))}</div></div></div>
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
      me = r.user; await useAccountLang(me.lang); authOpts = null; await Promise.all([loadState(), loadPremium()]); render();
    } catch (ex) { err.textContent = errMsg(ex); err.hidden = false; btn.disabled = false; }
  });
}

/* ---------- views ---------- */
// The calendar on its own (day strip, chosen day's meals, desktop week grid), so changing week or day redraws only
// this part of the page, not the header and the rest.
function weekBodyHTML() {
  const ws = ui.weekStart;
  let days = "";
  for (let i = 0; i < 7; i++) {
    const d = addDays(ws, i), k = key(d), p = state.plan[k] || {};
    const n = slots().filter((m) => p[m] && recipeById(p[m])).length;
    days += `<button class="day${k === todayKey ? " today" : ""}${k === ui.selected ? " sel" : ""}" data-day="${k}" aria-label="${esc(t("day_aria", md(d), n))}"><span class="dw">${esc(wdShort(d))}</span><span class="dn">${d.getDate()}</span><span class="dots">${"<i></i>".repeat(n)}</span></button>`;
  }
  const sd = new Date(ui.selected + "T00:00:00"), p = state.plan[ui.selected] || {};
  const label = ui.selected === todayKey ? t("today") : wdLong(sd);
  let meals = "";
  for (const m of slots()) {
    const r = p[m] && recipeById(p[m]), side = SIDES.has(m) ? " side" : "";
    meals += r ? `<button class="slot${side}" data-slot="${m}"><span class="mt">${esc(mealName(m))}</span>${coverHTML(r, "cv-mini")}<span class="mv">${esc(r.name)}<br><span class="meta">${esc(metaLine(r))}</span></span></button>`
      : `<button class="slot empty${side}" data-slot="${m}"><span class="mt">${esc(mealName(m))}</span><span class="mv">${esc(t("add_recipe_slot"))}</span></button>`;
  }
  // Desktop: the whole week at once (CSS shows this instead of the day strip from 1180px up).
  let grid = "";
  for (let i = 0; i < 7; i++) {
    const d = addDays(ws, i), k = key(d), dp = state.plan[k] || {};
    grid += `<div class="wcol${k === todayKey ? " today" : ""}${k === ui.selected ? " sel" : ""}"><div class="wch"><span class="dw">${esc(wdShort(d))}</span><span class="dn">${d.getDate()}</span></div>`;
    for (const m of slots()) {
      const r = dp[m] && recipeById(dp[m]), side = SIDES.has(m) ? " side" : "";
      grid += r ? `<button class="wslot${side}" data-slot="${m}" data-slotday="${k}">${coverHTML(r, "cv-wk")}<span class="mt">${esc(mealName(m))}</span><span class="wn">${esc(r.name)}</span></button>`
        : `<button class="wslot empty${side}" data-slot="${m}" data-slotday="${k}" aria-label="${esc(mealName(m) + " · " + t("add_recipe_slot"))}"><span class="mt">${esc(mealName(m))}</span><span class="plus">+</span></button>`;
    }
    grid += `</div>`;
  }
  return `<div class="days">${days}</div>
  <div class="dayrow"><h2 class="dayhead">${esc(t("dayhead", label, md(sd)))}</h2>${aiReady() ? `<button class="ghost small" data-act="fillweek">${esc(t("autoplan_btn"))}</button>` : ""}</div>
  <div class="meals">${meals}</div>
  <div class="weekgrid">${grid}</div>`;
}
// The year is shown only for weeks outside the current year, so going far back or ahead is never ambiguous.
const rangeLabel = (from, to) => {
  const y = new Date().getFullYear(), year = from.getFullYear() !== y || to.getFullYear() !== y ? ` ${to.getFullYear()}` : "";
  return (key(from) === key(to) ? md(from) : `${md(from)} – ${md(to)}`) + year;
};
const weekLabel = () => rangeLabel(ui.weekStart, addDays(ui.weekStart, 6));

/* ---------- Shopping days ----------
   Which days the shopping list covers, as the user prefers (kept on this device):
   - week: the week shown in the calendar (the default);
   - next: from today, for a number of days (moves along by itself every day);
   - custom: fixed dates.
   A list's ticks, edits and added items belong to its list day: the first day, as they did to the week before. A rolling
   range starts on a new day every day, so its list day is the Monday of the current week instead: what you ticked or
   added yesterday is still there today. */
const SHOP_MAX_DAYS = 28, SHOP_NEXT = [1, 3, 5, 7, 14]; // 1 = today only
function loadShopPref() {
  try { const v = JSON.parse(localStorage.getItem("pp_shoprange") || "null"); if (v && ["week", "next", "custom"].includes(v.mode)) return v; } catch (e) { /* ignore */ }
  return { mode: "week" };
}
function saveShopPref(v) { ui.shopPref = v; try { localStorage.setItem("pp_shoprange", JSON.stringify(v)); } catch (e) { /* ignore */ } }
function shopRange() {
  const v = ui.shopPref || (ui.shopPref = loadShopPref());
  if (v.mode === "next") { const today = new Date(todayKey + "T00:00:00"), days = Math.min(SHOP_MAX_DAYS, Math.max(1, v.days | 0 || 7)); return { from: today, days, listDay: startOfWeek(today) }; }
  if (v.mode === "custom") {
    let a = new Date(v.from + "T00:00:00"), b = new Date(v.to + "T00:00:00");
    if (!isNaN(a) && !isNaN(b)) { if (b < a) [a, b] = [b, a]; return { from: a, days: Math.min(SHOP_MAX_DAYS, Math.round((b - a) / 864e5) + 1), listDay: a }; }
  }
  return { from: ui.weekStart, days: 7, listDay: ui.weekStart };
}
const shopKey = () => key(shopRange().listDay);
// Every list day from this list's own to the range's end: hand-added items on any of them show in this list.
function shopListKeys(range = shopRange()) {
  const out = [], end = key(addDays(range.from, range.days - 1));
  for (let d = range.listDay; key(d) <= end; d = addDays(d, 1)) out.push(key(d));
  return out;
}
function shopRangeLabel() { const r = shopRange(); return rangeLabel(r.from, addDays(r.from, r.days - 1)); }
function openShopRange() {
  const v = ui.shopPref || loadShopPref(), r = shopRange(), end = key(addDays(r.from, r.days - 1));
  const chip = (attrs, on, label) => `<button class="chip" ${attrs} aria-pressed="${on}">${esc(label)}</button>`;
  openSheet(t("shop_range"), `<div class="field"><div class="chips">
      ${chip('data-srange="week"', v.mode === "week", t("range_week"))}
      ${SHOP_NEXT.map((n) => chip(`data-srange="next" data-n="${n}"`, v.mode === "next" && (v.days | 0) === n, n === 1 ? t("today") : t("range_next", n))).join("")}
    </div></div>
    <form id="srange" class="rangeform">
      <div class="field"><label for="sr-from">${esc(t("range_from"))}</label><input type="date" id="sr-from" required value="${key(r.from)}"></div>
      <div class="field"><label for="sr-to">${esc(t("range_to"))}</label><input type="date" id="sr-to" required value="${end}"></div>
      <div class="actions"><button class="primary" type="submit">${esc(t("save"))}</button></div>
    </form>`);
  const from = document.getElementById("sr-from"), to = document.getElementById("sr-to");
  // Keep the end within reach of the start (and never before it).
  const limit = () => { if (!from.value) return; to.min = from.value; to.max = key(addDays(new Date(from.value + "T00:00:00"), SHOP_MAX_DAYS - 1)); if (to.value && (to.value < to.min || to.value > to.max)) to.value = to.value < to.min ? to.min : to.max; };
  from.addEventListener("change", limit); limit();
  const apply = (pref) => { saveShopPref(pref); closeSheet(); render(); };
  root.querySelectorAll("[data-srange]").forEach((b) => (b.onclick = () => apply(b.dataset.srange === "next" ? { mode: "next", days: +b.dataset.n } : { mode: "week" })));
  document.getElementById("srange").addEventListener("submit", (e) => { e.preventDefault(); if (from.value && to.value) apply({ mode: "custom", from: from.value, to: to.value }); });
}
const CAL_ICON = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><rect x="3.5" y="5" width="17" height="15.5" rx="3"/><path d="M3.5 10h17M8 3v4M16 3v4"/></svg>`;
// Go to a day: its week, with that day selected.
function goToDay(k) {
  const d = new Date(k + "T00:00:00");
  if (isNaN(d)) return;
  ui.weekStart = startOfWeek(d); ui.selected = k;
  updateWeek(true);
}
function renderWeek() {
  app.innerHTML = head(t("this_week"), esc(me.name || me.email)) + `
  ${exampleNotice()}
  <div class="weeknav"><button class="iconbtn" data-act="prevweek" aria-label="${esc(t("prev_week"))}"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M15 6l-6 6 6 6"/></svg></button>
  <span class="weekpick"><button class="label" data-act="pickdate" aria-label="${esc(t("pick_date"))}">${CAL_ICON}<span id="weeklabel">${esc(weekLabel())}</span></button><input type="date" id="weekdate" tabindex="-1" aria-hidden="true" value="${esc(ui.selected)}"></span>
  <button class="ghost small todaybtn" data-act="gotoday" id="todaybtn"${ui.selected === todayKey ? " hidden" : ""}>${esc(t("today"))}</button>
  <button class="iconbtn" data-act="nextweek" aria-label="${esc(t("next_week"))}"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M9 6l6 6-6 6"/></svg></button></div>
  <div id="weekbody">${weekBodyHTML()}</div>`;
  document.getElementById("weekdate").addEventListener("change", (e) => { if (e.target.value) goToDay(e.target.value); });
}
// Redraw just the calendar; `fade` gives it the same quick fade-in as a tab switch.
function updateWeek(fade) {
  const body = document.getElementById("weekbody");
  if (!body) { render(); return; }
  document.getElementById("weeklabel").textContent = weekLabel();
  document.getElementById("weekdate").value = ui.selected;
  document.getElementById("todaybtn").hidden = ui.selected === todayKey;
  body.innerHTML = weekBodyHTML();
  if (fade) fadeIn(body);
}

// The result list on its own, so typing in the search box only redraws the results: replacing the box itself would
// throw away text that a Japanese (or any IME) keyboard is still composing.
function recipeResultsHTML() {
  const q = norm(ui.query); // case-, accent- and kana-insensitive, like shopping suggestions
  const list = state.recipes.filter((r) => !q || norm(r.name).includes(q) || (r.ingredients || []).some((i) => norm(i).includes(q))).sort((a, b) => a.name.localeCompare(b.name, LOCALE[lang]));
  const cards = list.map((r) => `<button class="rcard row" data-recipe="${esc(r.id)}">${coverHTML(r, "cv-thumb")}<span class="rtext"><span class="rn">${esc(r.name)}</span><span class="rm">${r.time ? `<span>${esc(t("min", r.time))}</span>` : ""}${r.servings ? `<span>${esc(t("servings", r.servings))}</span>` : ""}<span>${esc(t("ingredients_n", (r.ingredients || []).length))}</span>${r.example ? `<span class="badge">${esc(t("example_badge"))}</span>` : ""}</span></span></button>`).join("");
  return state.recipes.length ? (list.length ? `<div class="list">${cards}</div>` : `<div class="empty-state">${esc(t("no_match", ui.query))}</div>`)
    : `<div class="empty-state"><div>${esc(t("no_recipes"))}</div><button class="primary" data-act="new">${esc(t("add_a_recipe"))}</button></div>`;
}
function renderRecipes() {
  app.innerHTML = head(t("recipes_title"), esc(t("saved_n", state.recipes.length))) + `
  <div class="actions" style="margin:0 0 14px"><button class="ghost" data-act="import" style="flex:1">${esc(t("import"))}</button><button class="primary" data-act="new" style="flex:1">${esc(t("new"))}</button></div>
  ${exampleNotice()}
  <input class="search" id="q" type="search" placeholder="${esc(t("search_ph"))}" value="${esc(ui.query)}" aria-label="${esc(t("search_ph"))}">
  <div id="rresults">${recipeResultsHTML()}</div>`;
  const qi = document.getElementById("q");
  qi.addEventListener("input", () => { ui.query = qi.value; document.getElementById("rresults").innerHTML = recipeResultsHTML(); });
}

function shoppingItems() {
  const map = new Map(), range = shopRange();
  for (let i = 0; i < range.days; i++) {
    const p = state.plan[key(addDays(range.from, i))] || {};
    for (const m of slots()) {
      const r = p[m] && recipeById(p[m]); if (!r) continue;
      for (const ing of r.ingredients || []) {
        const k = ing.trim().toLowerCase(); if (!k) continue;
        if (!map.has(k)) map.set(k, { text: ing.trim(), from: new Set(), count: 0 });
        const it = map.get(k); it.from.add(r.name); it.count++;
      }
    }
  }
  const wk = key(range.listDay), out = [];
  for (const [k, v] of map) {
    const ik = wk + "|" + k, o = (state.overrides || {})[ik];
    if (o && o.hidden) continue;
    out.push({ key: ik, text: (o && o.text) || v.text, orig: v.text, from: [...v.from], count: v.count });
  }
  // Items added by hand stay with the day their list started on, and show in any range that includes that day.
  for (const lk of shopListKeys(range)) for (const x of (state.extras || {})[lk] || []) out.push({ key: lk + "|x|" + x.id, text: x.text, from: [], count: 1, extra: x.id });
  return out;
}
function itemId(k) { let h = 0; for (let i = 0; i < k.length; i++) h = (h * 31 + k.charCodeAt(i)) | 0; return "c" + (h >>> 0).toString(36); }
function shopSig(items) { return items.map((i) => i.text.toLowerCase() + "*" + i.count).sort().join("|"); }
// "200 g spaghetti" -> {qty:"200 g", name:"spaghetti"}; "豚肉 200g" -> {qty:"200g", name:"豚肉"}.
const UNIT = "(?:kg|g|mg|ml|cl|dl|l|oz|lb|lbs|grams?|tbsp|tsp|tablespoons?|teaspoons?|cups?|cloves?|slices?|cans?|tins?|jars?|packs?|pinch(?:es)?|bunch(?:es)?|handfuls?|sprigs?|pieces?|pcs?|knobs?|cucchiai(?:o|no|ni)?|spicchi(?:o)?|fett(?:a|e|ine|ina)|mazzett[oi]|pizzic(?:o|hi)|manciat[ae]|bicchier[ei]|tazz(?:a|e|ina|ine)|vasett[oi]|confezion[ei]|scatolett?[ae]|lattin[ae]|pezz[oi]|fogli[ae]|ramett[oi]|gocce|goccia|bustin[ae]|noce|大さじ|小さじ|カップ|個|本|枚|片|かけ|束|袋|パック|缶)";
const QTY_LEAD = new RegExp(`^((?:about |circa |ca\\. )?(?:[\\d½¼¾⅓⅔.,/]+(?:\\s*[-–]\\s*[\\d.,/]+)?\\s*${UNIT}?\\.?|(?:an?|un[ao]?|un')\\s*(?:${UNIT})|${UNIT}))\\s+(?:of |di |d')?(.+)$`, "i");
const QTY_TAIL = /^(.+?)[\s\u3000]+((?:大さじ|小さじ|約)?[\d½¼¾.,/〜~-]+\s*[^\s(（]{0,4}(?:[（(][^)）]*[)）])?|少々|適量|適宜|各適量|ひとつまみ|q\.b\.|qb|to taste|as needed)$/i;
function splitQty(text) {
  const t0 = String(text).trim();
  let m = QTY_LEAD.exec(t0);
  if (m && /\S/.test(m[2])) return { qty: m[1].trim(), name: cap(m[2].replace(/^\s*,\s*/, "")) };
  m = QTY_TAIL.exec(t0);
  if (m) return { qty: m[2].trim(), name: cap(m[1]) };
  return { qty: "", name: cap(t0) };
}
const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);
// Line icons in the same style as the recipe covers (24×24, stroked).
const ING = {
  pasta: '<path d="M4 20h16"/><path d="M6 20c0-5 2-9 6-9s6 4 6 9"/><path d="M9 11c-.5-3 .5-5 0-8M12 11V3M15 11c.5-3-.5-5 0-8"/>',
  grain: '<path d="M12 21V9"/><path d="M12 9c-2.5 0-4-1.8-4-4 2.5 0 4 1.8 4 4zM12 9c2.5 0 4-1.8 4-4-2.5 0-4 1.8-4 4zM12 14c-2.5 0-4-1.8-4-4 2.5 0 4 1.8 4 4zM12 14c2.5 0 4-1.8 4-4-2.5 0-4 1.8-4 4z"/>',
  bread: '<path d="M5 11a4 4 0 0 1 1-8h12a4 4 0 0 1 1 8v9H5z"/><path d="M9 9l2 2M13 9l2 2"/>',
  egg: '<path d="M12 3c3.5 0 6 5.2 6 9.2a6 6 0 0 1-12 0C6 8.2 8.5 3 12 3z"/>',
  milk: '<path d="M8 3h8M9 3v3l-3 4v11h12V10l-3-4V3"/><path d="M6 14h12"/>',
  cheese: '<path d="M3 17l9-11 9 5v6z"/><path d="M3 17h18"/><circle cx="9" cy="14" r="1"/><circle cx="15" cy="13.5" r="1.3"/>',
  butter: '<rect x="3" y="9" width="18" height="8" rx="1.5"/><path d="M7 9V7h10v2"/>',
  cup: '<path d="M5 8h14l-1.5 12h-11z"/><path d="M5 8c0-2 3-4 7-4s7 2 7 4"/>',
  meat: '<path d="M14.5 3.5a6 6 0 0 1 0 12l-3.5 3.5-2.5-2.5 3.5-3.5a6 6 0 0 1 2.5-9.5z"/><path d="M8.5 16.5l-2.2 2.2a1.6 1.6 0 1 0 1.4 2.4"/>',
  bacon: '<path d="M3 8c3-2 5 2 9 0s6-2 9 0M3 12c3-2 5 2 9 0s6-2 9 0M3 16c3-2 5 2 9 0s6-2 9 0"/>',
  fish: '<path d="M3 12c3-4.5 7.5-6 11-4l4-3v14l-4-3c-3.5 2-8 .5-11-4z"/><circle cx="8" cy="11.2" r=".9"/>',
  garlic: '<path d="M12 3v3"/><path d="M12 6c-4 2-7 5-7 9a5 5 0 0 0 5 5h4a5 5 0 0 0 5-5c0-4-3-7-7-9z"/><path d="M12 6c-1.5 3-2 9 0 14M12 6c1.5 3 2 9 0 14"/>',
  onion: '<path d="M12 3c0 3 6 5 6 11a6 6 0 0 1-12 0c0-6 6-8 6-11z"/><path d="M12 8c-1.5 2-2.5 4-2.5 7M12 8c1.5 2 2.5 4 2.5 7M10 21l-1 1M14 21l1 1"/>',
  tomato: '<circle cx="12" cy="13.5" r="7.5"/><path d="M9 6l3 2 3-2M12 8V4"/>',
  carrot: '<path d="M14 7l3 3-10 11-3-3z"/><path d="M14 7c1-3 3-4 6-4-1 1-1 3-3 4M17 10c3-1 4-3 4-6"/><path d="M9 14l2 2M12 11l1.5 1.5"/>',
  potato: '<path d="M6 8c2-4 9-5 12-1s1 11-4 12-11-2-10-6 1-3 2-5z"/><circle cx="10" cy="10" r=".7"/><circle cx="14" cy="14" r=".7"/><circle cx="9" cy="15" r=".7"/>',
  pepper: '<path d="M12 6c-3 0-6 2-6 6 0 5 3 9 6 9s6-4 6-9c0-4-3-6-6-6z"/><path d="M12 6c0-2 1-3 3-3"/><path d="M12 10v8"/>',
  chili: '<path d="M18 5c-1 7-6 13-14 15 4-4 7-9 8-13"/><path d="M12 7c1-2 3-3 6-2M18 5c1-1 2-2 2-3"/>',
  leaf: '<path d="M5 19C5 10.5 11 4.5 20 4.5c0 8.5-6 14.5-15 14.5z"/><path d="M5 19l9-9"/>',
  broccoli: '<path d="M10 21l1-7M14 21l-1-7"/><path d="M7 14a3 3 0 0 1-1-5.8A3.5 3.5 0 0 1 12 5a3.5 3.5 0 0 1 6 3.2A3 3 0 0 1 17 14z"/>',
  mushroom: '<path d="M3 12a9 7 0 0 1 18 0z"/><path d="M9 12v6a3 3 0 0 0 6 0v-6"/>',
  bean: '<path d="M7 4c4 0 4 4 8 4s5 3 5 6-3 7-8 7-8-4-8-9 0-8 3-8z"/><circle cx="10" cy="13" r="1.4"/><circle cx="15" cy="15" r="1.4"/>',
  lemon: '<ellipse cx="12" cy="12" rx="8" ry="6.5" transform="rotate(-35 12 12)"/><path d="M17.5 4.5l1.5-1.5M5 19l1.5-1.5"/>',
  apple: '<path d="M12 8c-2-1.5-7-1.5-7 4 0 4 3 9 5 9 1 0 1.5-.5 2-.5s1 .5 2 .5c2 0 5-5 5-9 0-5.5-5-5.5-7-4z"/><path d="M12 8c0-2 1-4 3-5"/>',
  berry: '<circle cx="8" cy="15" r="3.5"/><circle cx="15.5" cy="14" r="3.5"/><circle cx="12" cy="8.5" r="3.5"/>',
  banana: '<path d="M4 13c3 6 12 7 16-4-3 3-9 4-13 1"/><path d="M20 9l1-3"/>',
  herb: '<path d="M12 21V8"/><path d="M12 13c-3 0-5-2-5-5 3 0 5 2 5 5zM12 10c3 0 5-2 5-5-3 0-5 2-5 5zM12 17c3 0 5-2 5-5-3 0-5 2-5 5z"/>',
  oil: '<path d="M10 3h4v3l2 3v12H8V9l2-3z"/><path d="M8 13h8"/>',
  salt: '<path d="M8 9h8l1 12H7z"/><path d="M8 9c0-3 2-5 4-5s4 2 4 5"/><path d="M11 6.5h.01M13 6.5h.01M12 5.5h.01"/>',
  jar: '<rect x="6" y="7" width="12" height="14" rx="2"/><path d="M7 4h10v3H7zM6 12h12"/>',
  bottle: '<path d="M10 2h4v4l1.5 3v12h-7V9L10 6z"/><path d="M8.5 14h7"/>',
  sweet: '<path d="M3 18.5h18v-6L3 8z"/><path d="M3 13l18 .8"/><path d="M8.5 7.5c0-1.3.8-2.4 2-3"/>',
  nut: '<path d="M12 4c4 0 6 3 6 7s-3 9-6 9-6-5-6-9 2-7 6-7z"/><path d="M12 4v16"/>',
  can: '<ellipse cx="12" cy="5.5" rx="6" ry="2"/><path d="M6 5.5v13c0 1.1 2.7 2 6 2s6-.9 6-2v-13M6 10c0 1.1 2.7 2 6 2s6-.9 6-2"/>',
  bag: '<path d="M5 8h14l-1 13H6z"/><path d="M9 8V6a3 3 0 0 1 6 0v2"/>',
  frozen: '<path d="M12 2v20M4 7l16 10M20 7L4 17"/><path d="M9 4l3 2 3-2M9 20l3-2 3 2M3.5 10.5l3.5-.5-1-3.5M20.5 13.5l-3.5.5 1 3.5M20.5 10.5l-3.5-.5 1-3.5M3.5 13.5l3.5.5-1 3.5"/>',
  spray: '<path d="M8 10h7v11H8z"/><path d="M9 10V7h4l3-2v3h-3"/><path d="M18 4h.01M20 6h.01M20 2h.01"/>',
  drop: '<path d="M12 3c3 4.5 6 7.5 6 11a6 6 0 0 1-12 0c0-3.5 3-6.5 6-11z"/><path d="M9.5 15a2.5 2.5 0 0 0 2.5 2.5"/>',
};
const ICONS = [
  ["oil", /\boil\b|olio|オイル|油/i],
  ["pasta", /spaghett|pasta|penne|linguin|tagliatell|fusill|rigaton|noodle|ramen|udon|soba|パスタ|麺|うどん|そば/i],
  ["grain", /\brice\b|riso|basmati|arborio|ご飯|米|flour|farina|小麦粉|片栗粉|\boats?\b|avena|オーツ|couscous|quinoa/i],
  ["bread", /bread|pane\b|baguette|toast|tortilla|パン/i],
  ["egg", /\beggs?\b|uov|tuorl|卵|たまご|玉子/i], ["milk", /milk|latte|牛乳|ミルク|cream|panna|生クリーム/i],
  ["cheese", /chees|parmes|parmigian|pecorino|mozzarell|ricotta|grana|feta|チーズ/i], ["butter", /butter|burro|バター|tofu|豆腐/i],
  ["cup", /yog(h)?urt|ヨーグルト/i],
  ["bacon", /bacon|guanciale|pancett|prosciutto|ham\b|ベーコン|ハム/i], ["meat", /pork|maiale|豚|chicken|pollo|鶏|beef|manzo|steak|bistecca|mince|macinat|牛|ひき肉|挽き肉|lamb|agnello|sausage|salsicc|meat|carne|肉/i],
  ["fish", /fish|pesce|salmon|salmone|tuna|tonno|\bcod\b|merluzz|魚|鮭|サーモン|まぐろ|shrimp|prawn|gamber|えび|海老|anchov|acciugh/i],
  ["garlic", /garlic|aglio|にんにく|ニンニク|ginger|zenzero|生姜|しょうが/i], ["onion", /onion|cipoll|shallot|scalogn|scallion|leek|porro|玉ねぎ|たまねぎ|ねぎ|ネギ/i],
  ["tomato", /tomat|pomodor|passata|トマト/i], ["carrot", /carrot|carot|にんじん|人参/i], ["potato", /potato|patat|じゃがいも|sweet potato|さつまいも/i],
  ["pepper", /(?:bell|red|green|yellow|sweet) peppers?|capsicum|peperon(?!cin)|ピーマン|パプリカ|aubergine|eggplant|melanzan|なす|茄子|zucchin|courgette|cucumber|cetriol|きゅうり/i],
  ["chili", /chil+i|peperoncin|唐辛子/i], ["broccoli", /broccol|cauliflower|cavolfior|ブロッコリー/i],
  ["leaf", /lettuce|lattuga|spinach|spinac|cabbage|cavolo|kale|bok choy|rucola|arugula|salad|insalat|キャベツ|白菜|ほうれん草|レタス|小松菜/i],
  ["mushroom", /mushroom|fungh|champignon|きのこ|しいたけ|えのき|しめじ|まいたけ/i], ["bean", /\bpeas?\b|piselli|beans?\b|fagiol|lentil|lenticch|chickpea|\bceci\b|edamame|豆|corn\b|mais|コーン/i],
  ["lemon", /lemon|limon|lime|レモン|orange|arancia|みかん/i], ["apple", /apple|\bmela|りんご|pear|\bpera\b/i], ["banana", /banana|バナナ/i],
  ["berry", /berr|frutti di bosco|mirtill|fragol|ベリー|いちご|grape|uva|ぶどう/i],
  ["herb", /basil|basilico|parsley|prezzemol|coriander|cilantro|herb|erb[ae]|rosmarin|rosemary|thyme|timo|\bmint|menta|sage|salvia|dill|aneto|しそ|大葉|パセリ/i],
  ["salt", /\bsalt\b|\bsale\b|塩|pepper|\bpepe\b|コショウ|胡椒|cumin|cumino|paprika|turmeric|curcuma|cinnamon|cannella|spice|spezi|masala|asafoetida|nutmeg|noce moscata/i],
  ["sweet", /sugar|zucchero|砂糖|chocolat|cioccolat|cacao|cocoa|チョコ|honey|miele|はちみつ|蜂蜜|jam|marmellat/i],
  ["bottle", /soy|shoyu|醤油|しょうゆ|vinegar|aceto|酢|mirin|みりん|sake|酒|wine|vino|ワイン|sauce|salsa|ソース|ketchup|mayo|マヨ/i],
  ["jar", /miso|味噌|みそ|paste|pasta di|stock|brodo|dashi|だし|coffee|caff|コーヒー|tea\b|\btè\b|茶/i],
  ["nut", /nut|noci|nocciol|mandorl|almond|peanut|pinoli|pine nut|ナッツ|sesame|sesamo|ごま|seed|semi/i],
  ["can", /\bcan\b|canned|tinned|in scatola|lattina|缶/i],
];
const CAT_ICON = { veg: "leaf", fruit: "apple", herbs: "herb", dairy: "milk", meat: "meat", fish: "fish", bakery: "bread", grains: "grain", legumes: "bean", canned: "can",
  oils: "oil", sauces: "bottle", spices: "salt", baking: "grain", sweets: "sweet", nuts: "nut", frozen: "frozen", drinks: "bottle", household: "spray", care: "drop" };
function itemIcon(name) {
  let k = "bag"; for (const [c, rx] of ICONS) if (rx.test(name)) { k = c; break; }
  if (k === "bag") { const it = catalogItem(name); if (it && CAT_ICON[it.cat]) k = CAT_ICON[it.cat]; } return `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">${ING[k]}</svg>`; }

/* Shopping catalog: the items.txt of every installed language pack (see i18n.js), linked across languages by item id.
   Names are shown in the app language; you can type them in any installed language. */
let catalogItems = new Map();           // id -> { cat, names: { lang: [shown, ...synonyms] } }
let catalogIndex = new Map();           // normalized name (any installed language) -> id
// Case-, accent- and kana-insensitive form: "Caffè" ~ "caffe", "ニンジン" ~ "にんじん".
function norm(s) {
  return String(s).normalize("NFKD").replace(/[̀-ͯ]/g, "").toLowerCase()
    .replace(/[ァ-ヶ]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0x60)).replace(/[\s　]+/g, " ").trim();
}
const listLang = () => lang;
function buildCatalog() {
  catalogItems = new Map(); catalogIndex = new Map();
  for (const l of [lang, ...Object.keys(packs).filter((x) => x !== lang)]) {
    if (!packs[l] || !packs[l].items) continue;
    for (const line of packs[l].items.split("\n")) {
      if (!line.trim() || line.startsWith("#")) continue;
      const [id, cat, names] = line.split("|"); if (!id || !names) continue;
      const it = catalogItems.get(id) || { cat: cat.trim(), names: {} };
      it.names[l] = names.split(";").map((x) => x.trim()).filter(Boolean);
      catalogItems.set(id, it);
      for (const n of it.names[l]) { const k = norm(n); if (!catalogIndex.has(k)) catalogIndex.set(k, id); }
    }
  }
}
// After start-up: update installed packs in the background and redraw if the current language changed.
async function backgroundUpdate() {
  const done = await updatePacks();
  if (!done.length) return;
  buildCatalog();
  if (done.includes(lang) || done.includes(BASE_LANG)) {
    if (!document.querySelector("#sheetRoot .sheet") && !["INPUT", "TEXTAREA"].includes(document.activeElement && document.activeElement.tagName)) { if (me) render(); else renderAuth(); }
  }
}
const catalogName = (id) => { const it = catalogItems.get(id); if (!it) return ""; const L = listLang(); return (it.names[L] || it.names[Object.keys(it.names)[0]])[0]; };
const catalogItem = (name) => { const id = catalogIndex.get(norm(name)); return id ? catalogItems.get(id) : null; };
// Same key for synonyms and translations of one catalog item ("Scallions" = "Spring onions" = "Cipollotti").
const canonKey = (name) => { const id = catalogIndex.get(norm(name)); return id ? "c:" + id : String(name).trim().toLowerCase(); };
function shopSuggestions(q, onList) {
  const nq = norm(q); if (!nq) return [];
  const seen = new Set(), out = [];
  // own items first (they win ties), then the catalog, then recipe ingredients
  // de-duplicated by canonKey, so a recipe's "cipolla" and the catalog's "Onions" are one suggestion
  const add = (text, keys, rank) => { const name = splitQty(text).name, k = canonKey(name); if (seen.has(k)) return; seen.add(k); out.push({ text, name, k, keys: keys || [norm(name)], rank }); };
  for (const w of Object.keys(state.extras || {}).sort().reverse()) for (const x of state.extras[w]) add(x.text, null, 0);
  const L = listLang();
  for (const [id, it] of catalogItems) {
    const own = (it.names[L] || []).map(norm), rest = Object.keys(it.names).filter((l) => l !== L).flatMap((l) => it.names[l].map(norm)).filter((k) => !own.includes(k));
    add(catalogName(id), [own[0], ...own.slice(1).map((k) => "\u0002" + k), ...rest.map((k) => "\u0001" + k)].filter(Boolean), 1);
  }
  for (const r of state.recipes) for (const i of r.ingredients || []) { const n = splitQty(i).name; if (!catalogIndex.has(norm(n))) add(n, null, 1); }
  // Best match wins: name starts with it (0), a word starts with it (1), the same in another language or a synonym
  // (marked \u0001: 2, 3), then contains it (4, 5; only from 3 letters, to keep short queries tidy).
  // Synonyms in the UI language (marked \u0002) rank just below the shown name.
  const score = (c) => {
    let best = 99;
    for (const raw of c.keys) {
      const other = raw.startsWith("\u0001"), syn = raw.startsWith("\u0002"), k = other || syn ? raw.slice(1) : raw;
      const m = k.startsWith(nq) ? 0 : k.split(" ").some((w) => w.startsWith(nq)) ? 1 : nq.length > 2 && k.includes(nq) ? 4 : 99;
      if (m < 99) best = Math.min(best, m + (other ? (m === 4 ? 1 : 2) : syn ? 0.5 : 0));
    }
    return best;
  };
  return out.map((c) => ({ ...c, s: score(c) }))
    .filter((c) => { const o = onList[canonKey(c.name)]; return c.s < 99 && !(o && !o.done); })
    .sort((a, b) => a.s - b.s || a.rank - b.rank || a.name.length - b.name.length)
    .slice(0, 10);
}
// Adds text to this week's list, or brings back / points at the same item if it's already there.
async function addShopItem(text) {
  const wk = shopKey(), { name } = splitQty(text), hit = (ui.shopNames || {})[canonKey(name)];
  if (hit && hit.done) {
    delete state.checked[hit.key]; ui.flash = hit.key; render(); toast(t("back_on_list", name));
    api("PUT", "/api/checks", { key: hit.key, on: false }).catch(fail); return;
  }
  if (hit) { ui.flash = hit.key; render(); toast(t("already_listed", name)); return; }
  const { id } = await api("POST", "/api/shop/extras", { week: wk, text });
  (state.extras[wk] = state.extras[wk] || []).push({ id, text });
  ui.flash = wk + "|x|" + id; render(); toast(t("added_x", name));
}
// Item photos are stored under the catalog item ("c:yogurt"), so they follow the item into every language; items not
// in the catalog use their lowercased name. Photos saved under a plain name earlier are still found by their item.
const photoKey = (name) => canonKey(String(name).trim());
function photoKeyOf(name) {
  const ps = state.itemPhotos || {}, k = photoKey(name), plain = String(name).trim().toLowerCase();
  if (ps[k]) return k;
  if (ps[plain]) return plain;
  return Object.keys(ps).find((x) => !x.startsWith("c:") && canonKey(x) === k) || null;
}
const itemPhoto = (name) => { const k = photoKeyOf(name); return k ? state.itemPhotos[k] : null; };
function itemArt(name) { const ph = itemPhoto(name); return ph ? `<img src="${esc(photoUrl(ph))}" alt="" loading="lazy" draggable="false">` : itemIcon(name); }
function joinQty(name, qty) { name = name.trim(); qty = qty.trim(); if (!qty) return name; return /[぀-ヿ一-鿿]/.test(name) ? `${name} ${qty}` : `${qty} ${name}`; }
function renderShop() {
  const items = shoppingItems(), wk = shopKey(), smart = state.smart[wk];
  const fresh = smart && smart.sig === shopSig(items);
  if (!ui.shopMode) ui.shopMode = "recipe";
  const mode = ui.shopMode === "aisle" && smart ? "aisle" : "recipe";
  const ov = state.overrides || {};
  // Tap toggles bought; the corner button edits.
  const tile = (k, text, from, count) => {
    const on = !!state.checked[k], { name, qty } = splitQty(text);
    const q = [qty, count > 1 ? "×" + count : ""].filter(Boolean).join(" · ");
    const tip = text + (from && from.length ? " — " + from.join(", ") : "");
    ui.shopNames[canonKey(name)] = { key: k, done: on };
    return `<div class="tilewrap"><button class="tile${on ? " done" : ""}${ui.flash === k ? " flash" : ""}" data-tile="${esc(k)}" aria-pressed="${on}" title="${esc(tip)}"><span class="ti${itemPhoto(name) ? " pic" : ""}" aria-hidden="true">${itemArt(name)}</span><span class="tn">${esc(name)}</span>${q ? `<span class="tq">${esc(q)}</span>` : ""}</button><button class="tedit" data-edititem="${esc(k)}" aria-label="${esc(t("edit_item", name))}"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="5" cy="12" r="1"/><circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/></svg></button></div>`;
  };
  const grid = (arr) => `<div class="tiles">${arr.join("")}</div>`;
  // Desktop: adding is a tile among the items, a "+" that opens the item form. Phones: the field docked to the tab bar.
  const wide = WIDE.matches, PLUS = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><path d="M12 5v14M5 12h14"/></svg>`;
  const addForm = (cls) => `<form class="addbar${cls}" id="shopAdd" autocomplete="off" role="search"><input id="shopAddIn" value="${esc(ui.addDraft || "")}" placeholder="${esc(t("add_item_ph"))}" aria-label="${esc(t("add_item"))}" aria-controls="shopSug" maxlength="200" enterkeyhint="done" autocapitalize="sentences"><button class="primary" type="submit" aria-label="${esc(t("add_item"))}">+</button></form>`;
  const addTile = !wide ? "" : `<div class="tilewrap"><button class="tile addtile" data-act="addopen" title="${esc(t("add_item_ph"))}"><span class="ti" aria-hidden="true">${PLUS}</span><span class="tn">${esc(t("add_item"))}</span></button></div>`;
  let addPlaced = !wide;
  const withAdd = (arr) => { addPlaced = true; return [...arr, addTile]; };
  let list = "", total = 0, doneN = 0;
  const doneTiles = [];
  ui.shopIndex = {}; ui.shopNames = {};
  const push = (todo, k, text, from, count, meta) => { ui.shopIndex[k] = { text, ...meta }; total++; if (state.checked[k]) { doneN++; doneTiles.push(tile(k, text, from, count)); } else todo.push(tile(k, text, from, count)); };
  if (mode === "aisle") {
    for (const g of smart.groups) {
      const todo = [];
      for (const it of g.items) {
        const k = wk + "|s|" + it.text.toLowerCase(), o = ov[k];
        if (o && o.hidden) continue;
        push(todo, k, (o && o.text) || it.text, it.from, 1, { orig: it.text });
      }
      if (todo.length) list += `<div class="aisle">${esc(g.aisle)}</div>${grid(todo)}`;
    }
    const todo = [];
    for (const it of items) if (it.extra) push(todo, it.key, it.text, [], 1, { extra: it.extra });
    if (todo.length) list += `<div class="aisle">${esc(t("added_by_you"))}</div>${grid(withAdd(todo))}`;
  } else {
    const todo = [];
    for (const it of items) push(todo, it.key, it.text, it.from, it.count, it.extra ? { extra: it.extra } : { orig: it.orig });
    if (todo.length) list = grid(withAdd(todo));
  }
  if (total && !list) list = `<div class="empty-state">${esc(t("all_basket"))}</div>`;
  if (!addPlaced) list = grid(withAdd([])) + list;
  if (doneTiles.length) list += `<div class="sectionlabel">${esc(t("got_it", doneTiles.length))}</div>${grid(doneTiles)}`;
  const rangeBtn = `<button class="rangebtn" data-act="shoprange" aria-label="${esc(t("shop_range") + ": " + shopRangeLabel())}">${CAL_ICON}<span>${esc(shopRangeLabel())}</span><svg class="chev" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" aria-hidden="true"><path d="M7 10l5 5 5-5"/></svg></button>`;
  const tidyBtn = aiReady() && items.length ? `<button class="primary tidybtn" data-act="tidy">${esc(smart ? (fresh ? t("tidy_again") : t("tidy_changed")) : t("tidy_new"))}</button>` : "";
  const touch = matchMedia("(hover: none)").matches;
  let hintSeen = true; try { hintSeen = !!localStorage.getItem("pp_hold_hint"); } catch (e) { /* ignore */ }

  const hint = touch && !hintSeen && total ? `<div class="notice" id="holdHint"><span>${esc(t("hold_hint"))}</span><button data-act="hidehint">${esc(t("got_it_ok"))}</button></div>` : "";
  // Phones: the add field lives in a dock attached to the tab bar (outside the page), in reach while the list scrolls.
  dock.innerHTML = wide ? "" : `<div class="sugs" id="shopSug" aria-live="polite"></div>${addForm("")}`;
  dock.hidden = wide;
  app.innerHTML = head(t("shop_title"), rangeBtn + (total ? `<span class="donen">${esc(t("done_n", doneN, total))}</span>` : ""), doneN ? `<button class="ghost" data-act="uncheck">${esc(t("reset"))}</button>` : "") + `
  ${hint}
  ${total ? `${smart ? `<div class="seg" role="group"><button aria-pressed="${mode === "aisle"}" data-shopmode="aisle">${esc(t("by_aisle"))}</button><button aria-pressed="${mode === "recipe"}" data-shopmode="recipe">${esc(t("by_recipe"))}</button></div>` : ""}
   ${mode === "recipe" || !fresh ? tidyBtn : ""}<div id="tidyStatus"></div>${list}`
    : `${wide ? list : ""}<div class="empty-state"><div>${esc(t("shop_empty"))}</div><button class="primary" data-act="goweek">${esc(t("go_week"))}</button></div>`}`;
  const f = document.getElementById("shopAdd"), inp = document.getElementById("shopAddIn"), sug = document.getElementById("shopSug");
  ui.flash = null;
  if (!f) return; // desktop: the "+" tile opens the item form instead
  const drawSugs = () => {
    const list = shopSuggestions(inp.value, ui.shopNames);
    sug.innerHTML = list.map((c) => { const back = ui.shopNames[canonKey(c.name)]; return `<button type="button" class="sug${back ? " back" : ""}" data-sug="${esc(c.text)}"><span class="ti${itemPhoto(c.name) ? " pic" : ""}" aria-hidden="true">${itemArt(c.name)}</span>${esc(c.text)}${back ? `<span class="sugtag">${esc(t("in_got_it"))}</span>` : ""}</button>`; }).join("");
  };
  if (ui.refocusAdd) { inp.focus(); ui.refocusAdd = false; drawSugs(); }
  inp.addEventListener("input", () => { ui.addDraft = inp.value; drawSugs(); });
  inp.addEventListener("keydown", (e) => { if (e.key === "Escape") { inp.value = ui.addDraft = ""; drawSugs(); } });
  const submit = async (text) => {
    text = text.trim(); if (!text) return;
    inp.disabled = true; ui.addDraft = ""; ui.refocusAdd = true;
    try { await addShopItem(text); } catch (err) { inp.disabled = false; ui.addDraft = text; fail(err); }
  };
  f.addEventListener("submit", (e) => { e.preventDefault(); submit(inp.value); });
  sug.addEventListener("click", (e) => { const b = e.target.closest("[data-sug]"); if (b) submit(b.dataset.sug); });
}

// Languages, inside the settings page: every published pack, with download / installed / update state.
async function mountLanguages(body) {
  const draw = (busy) => {
    const list = packIndex ? packIndex.catalogs : Object.entries(packs).map(([l, p]) => ({ lang: l, name: p.name, version: p.version, strings: Object.keys(p.strings).length, items: 0, files: null }));
    const rows = list.map((c) => {
      const inst = packs[c.lang], sel = lang === c.lang, upd = inst && packIndex && inst.version < c.version;
      const status = busy === c.lang ? t("pack_downloading") : !inst ? t("pack_available", Math.max(1, Math.round((c.files ? packBytes(c) : 0) / 1024))) : upd ? t("pack_update", inst.version, c.version) : t("pack_installed", inst.version);
      return `<div class="catitem${sel ? " sel" : ""}">
        <button type="button" class="catpick" data-packuse="${esc(c.lang)}" aria-pressed="${sel}" ${busy ? "disabled" : ""} lang="${esc(c.lang)}"><span class="radio" aria-hidden="true"></span><span class="catname">${esc(c.name)}</span><span class="catmeta">${esc(status)}</span></button>
        ${upd ? `<button type="button" class="ghost small" data-packupd="${esc(c.lang)}" ${busy ? "disabled" : ""}>${esc(t("pack_update_btn"))}</button>` : ""}
        ${inst && !sel && c.lang !== BASE_LANG ? `<button type="button" class="ghost small danger" data-packrm="${esc(c.lang)}" ${busy ? "disabled" : ""}>${esc(t("remove_item"))}</button>` : ""}
      </div>`;
    }).join("");
    if (body.isConnected) body.innerHTML = `${rows}${packIndex ? "" : `<p class="hint">${esc(t("pack_offline"))}</p>`}<p class="hint" style="margin-top:14px">${esc(t("pack_auto"))}</p>`;
  };
  body.innerHTML = loadingHTML(t("pack_checking"));
  if (!packIndex) await fetchPackIndex();
  draw();
  body.addEventListener("click", async (e) => {
    const b = e.target.closest("button"); if (!b) return;
    const fail2 = (err) => toast(t(err && err.code === "storage_full" ? "pack_full" : "pack_failed"));
    if (b.dataset.packuse) {
      const l = b.dataset.packuse; draw(l);
      try { await ensurePack(l); } catch (err) { fail2(err); draw(); return; }
      await setLang(l);
    } else if (b.dataset.packupd) {
      const l = b.dataset.packupd; draw(l);
      try { await installPack(l); buildCatalog(); if (l === lang) { render(); return; } } catch (err) { fail2(err); }
      draw();
    } else if (b.dataset.packrm) { removePack(b.dataset.packrm); buildCatalog(); draw(); }
  });
}

// Edits an item, or with no key adds a new one (the same form: name, quantity, photo).
function openItemEditor(k) {
  const adding = !k;
  if (!adding) { try { localStorage.setItem("pp_hold_hint", "1"); } catch (e) { /* ignore */ } }
  const it = adding ? { text: "" } : ui.shopIndex && ui.shopIndex[k]; if (!it) return;
  const { name, qty } = splitQty(it.text), edited = !it.extra && it.orig && it.orig !== it.text;
  openSheet(t(adding ? "add_item_title" : "edit_item_title"), `
    <form id="ie" autocomplete="off">
      <div class="field"><label for="ie-n">${esc(t("item_name"))}</label><input id="ie-n" value="${esc(name)}" maxlength="160" required${adding ? ` placeholder="${esc(t("add_item_ph"))}" autocapitalize="sentences"` : ""}>
        ${adding ? `<div class="sugs" id="ie-sug" aria-live="polite"></div>` : ""}</div>
      <div class="field"><label for="ie-q">${esc(t("item_qty"))}</label><input id="ie-q" value="${esc(qty)}" maxlength="40" placeholder="${esc(t("item_qty_ph"))}"></div>
      <div class="field"><label>${esc(t("photo"))}</label>
        <div class="iephoto" id="ie-ph"></div>
        <div class="photorow" id="ie-btns">
          <label class="ghost photobtn" for="ie-cam"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M4 8h3l2-3h6l2 3h3v11H4z"/><circle cx="12" cy="13" r="3.5"/></svg>${esc(t("take_photo"))}</label>
          <label class="ghost photobtn" for="ie-pick"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><rect x="3" y="5" width="18" height="14" rx="2"/><circle cx="9" cy="10" r="1.6"/><path d="M21 16l-5-5-8 8"/></svg>${esc(t("choose_photo"))}</label>
          <input id="ie-cam" class="vh" type="file" accept="image/*" capture="environment"><input id="ie-pick" class="vh" type="file" accept="image/*"></div>
        <span class="hint" id="ie-phint">${esc(t("item_photo_hint"))}</span></div>
      ${it.orig && !it.extra ? `<p class="hint" style="margin:-4px 4px 14px">${esc(t("from_recipe_line", it.orig))}</p>` : ""}
      <div class="actions"><button class="primary" type="submit">${esc(t(adding ? "add_item" : "save"))}</button>
      ${edited ? `<button class="ghost" type="button" id="ie-restore">${esc(t("restore_item"))}</button>` : ""}
      ${adding ? "" : `<button class="ghost danger" type="button" id="ie-del">${esc(t("remove_item"))}</button>`}</div>
    </form>`);
  if (adding) {
    // Suggestions from the catalog under the name; picking one fills it in (and shows its saved photo, if any).
    const n = document.getElementById("ie-n"), sg = document.getElementById("ie-sug");
    const draw = () => { sg.innerHTML = shopSuggestions(n.value, ui.shopNames || {}).slice(0, 6).map((c) => `<button type="button" class="sug" data-sug="${esc(c.name)}"><span class="ti${itemPhoto(c.name) ? " pic" : ""}" aria-hidden="true">${itemArt(c.name)}</span>${esc(c.name)}</button>`).join(""); };
    n.addEventListener("input", draw);
    sg.addEventListener("click", (e) => { const b = e.target.closest("[data-sug]"); if (!b) return; n.value = b.dataset.sug; sg.innerHTML = ""; photo = itemPhoto(b.dataset.sug); drawPhoto(); document.getElementById("ie-q").focus(); });
    setTimeout(() => n.focus(), 50);
  }
  const wk = shopKey();
  const done = () => { closeSheet(); render(); };
  // Photo: uploaded as soon as it's picked, attached to the item name on Save.
  const startPhoto = itemPhoto(name);
  let photo = startPhoto, uploading = null;
  const drawPhoto = () => {
    const box = document.getElementById("ie-ph");
    box.innerHTML = uploading ? `<div class="iephoto-ph">${loadingHTML(t("uploading"))}</div>`
      : photo ? `<img src="${esc(photoUrl(photo))}" alt="${esc(t("item_photo_alt", name))}"><button type="button" class="iconbtn" id="ie-rmph" aria-label="${esc(t("remove_photo"))}"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M6 6l12 12M18 6L6 18"/></svg></button>` : "";
    box.hidden = !uploading && !photo;
    const rm = document.getElementById("ie-rmph"); if (rm) rm.addEventListener("click", () => { photo = null; drawPhoto(); });
  };
  drawPhoto();
  for (const idn of ["ie-cam", "ie-pick"]) {
    const inp = document.getElementById(idn);
    inp.addEventListener("change", async () => {
      const f = inp.files && inp.files[0]; inp.value = ""; if (!f) return;
      uploading = (async () => { const blob = await shrink(f, 900); return (await api("POST", "/api/photos", undefined, blob)).id; })();
      drawPhoto();
      try { photo = await uploading; } catch (err) { fail(err); } finally { uploading = null; drawPhoto(); }
    });
  }
  const savePhoto = async (newName) => {
    const oldKey = photoKeyOf(name) || photoKey(name), newKey = photoKey(newName);
    if (photo === startPhoto && oldKey === newKey) return;
    if (photo) { await api("PUT", "/api/shop/photos", { name: newKey, photo }); state.itemPhotos[newKey] = photo; }
    if (startPhoto && (!photo || oldKey !== newKey)) { await api("PUT", "/api/shop/photos", { name: oldKey, photo: null }); delete state.itemPhotos[oldKey]; }
  };
  document.getElementById("ie").addEventListener("submit", async (e) => {
    e.preventDefault();
    const newName = document.getElementById("ie-n").value, text = joinQty(newName, document.getElementById("ie-q").value); if (!text) return;
    try {
      if (uploading) await uploading.catch(() => {});
      if (adding) {
        const nm = splitQty(text).name, key = photoKey(nm);
        if (photo && photo !== itemPhoto(nm)) { await api("PUT", "/api/shop/photos", { name: key, photo }); state.itemPhotos[key] = photo; }
        closeSheet(); await addShopItem(text); return;
      }
      await savePhoto(splitQty(text).name);
      if (it.extra) { await api("PATCH", "/api/shop/extras/" + it.extra, { text }); const x = (state.extras[wk] || []).find((y) => y.id === it.extra); if (x) x.text = text; }
      else if (text === it.orig) { await api("PUT", "/api/shop/overrides", { key: k, text: null }); delete state.overrides[k]; }
      else { await api("PUT", "/api/shop/overrides", { key: k, text }); state.overrides[k] = { text, hidden: false }; }
      done();
    } catch (err) { fail(err); }
  });
  const rs = document.getElementById("ie-restore");
  if (rs) rs.addEventListener("click", async () => { try { await api("PUT", "/api/shop/overrides", { key: k, text: null }); delete state.overrides[k]; done(); } catch (err) { fail(err); } });
  if (!adding) document.getElementById("ie-del").addEventListener("click", async () => {
    try {
      const prevOv = state.overrides[k] || null, wasChecked = !!state.checked[k];
      if (it.extra) { await api("DELETE", "/api/shop/extras/" + it.extra); state.extras[wk] = (state.extras[wk] || []).filter((y) => y.id !== it.extra); }
      else { await api("PUT", "/api/shop/overrides", { key: k, hidden: true }); state.overrides[k] = { text: null, hidden: true }; }
      delete state.checked[k]; done();
      toast(t("removed_x", name), { label: t("undo"), run: async () => {
        try {
          if (it.extra) { const r = await api("POST", "/api/shop/extras", { week: wk, text: it.text }); (state.extras[wk] = state.extras[wk] || []).push({ id: r.id, text: it.text }); }
          else {
            await api("PUT", "/api/shop/overrides", { key: k, text: prevOv && prevOv.text, hidden: false });
            if (prevOv && prevOv.text) state.overrides[k] = { text: prevOv.text, hidden: false }; else delete state.overrides[k];
            if (wasChecked) { state.checked[k] = true; api("PUT", "/api/checks", { key: k, on: true }).catch(fail); }
          }
          render();
        } catch (err) { fail(err); }
      } });
    } catch (err) { fail(err); }
  });
}

/* ---------- sheets ---------- */
function openSheet(title, body) {
  root.innerHTML = `<div class="scrim" data-act="close"></div><div class="sheet" role="dialog" aria-modal="true" aria-label="${esc(title)}"><div class="grab"></div>
  <div class="sh"><h2>${esc(title)}</h2><button class="iconbtn" data-act="close" aria-label="${esc(t("close"))}"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M6 6l12 12M18 6L6 18"/></svg></button></div>
  <div class="sb">${body}</div></div>`;
}
// Closing slides the sheet away: it moves to a layer of its own to finish its exit, so the app can carry on at once.
function closeSheet() {
  const sh = root.querySelector(".sheet");
  if (sh && !reduceMotion.matches) {
    const ghost = document.createElement("div"); ghost.className = "sheetghost"; ghost.setAttribute("aria-hidden", "true"); ghost.inert = true;
    ghost.append(...root.childNodes); document.body.append(ghost);
    setTimeout(() => ghost.remove(), 320);
  }
  root.innerHTML = "";
}
const loadingHTML = (msg) => `<div class="loading"><span class="spin"></span>${esc(msg)}</div>`;

// Settings page (opened from your picture in the header): account, language and configuration.
// Settings card: what this server's Premium subscription includes. Only the server owner can change it (SUBSCRIPTION_KEY).
function premiumCardHTML() {
  const p = premium, s = p.state, u = p.usage || {};
  const line = (kind, label) => u[kind] ? `<li>${esc(label)}: ${esc(t("premium_used", u[kind].used, u[kind].limit))}</li>` : "";
  const body = s === "active"
    ? `<p class="sub" style="margin-top:0">${esc(t("premium_active", p.plan || t("premium")))}${p.renewsAt ? " " + esc(t("premium_renews", new Date(p.renewsAt).toLocaleDateString(LOCALE[lang] || lang, { day: "numeric", month: "long", year: "numeric" }))) : ""}</p>
       <ul class="plist">${line("images", t("act_images"))}${line("videos", t("cook_video"))}</ul>`
    : `<p class="sub" style="margin-top:0">${esc(t("premium_intro"))}</p><p>${esc(t(s === "invalid" ? "premium_invalid" : s === "inactive" ? "premium_inactive" : s === "unreachable" ? "premium_unreachable" : "premium_none"))}</p>
       <p class="hint">${esc(t("premium_owner"))}</p>`;
  const url = p.manageUrl || p.subscribeUrl;
  return `<section class="glass setcard" aria-labelledby="set-prem">
      <h2 id="set-prem">${esc(t("premium"))} ${s === "active" ? `<span class="pbadge on">${esc(t("premium_on"))}</span>` : ""}</h2>${body}
      <div class="actions">${url ? `<a class="linkbtn ${s === "active" ? "ghost" : "primary"}" href="${esc(url)}" target="_blank" rel="noopener">${esc(t(s === "none" ? "premium_get" : "premium_manage"))}</a>` : ""}<button class="ghost" id="s-prem-check">${esc(t("premium_check"))}</button></div>
    </section>`;
}
function renderSettings() {
  const ai = me.ai, av = me.avatar || {}, cur = ai.providers.find((p) => p.id === ai.provider);
  const status = cur.hasOwnKey ? t("claude_status_own", cur.last4) : cur.householdKey ? t("claude_status_house") : t("claude_status_none", cur.vendor);
  const CAM = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M4 8h3l2-3h6l2 3h3v11H4z"/><circle cx="12" cy="13" r="3.5"/></svg>`;
  const PIC = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><rect x="3" y="5" width="18" height="14" rx="2"/><circle cx="9" cy="10" r="1.6"/><path d="M21 16l-5-5-9 8"/></svg>`;
  const source = av.source === "photo" ? t("avatar_from_photo") : av.source === "gravatar" ? t("avatar_from_gravatar") : t("avatar_initials");
  app.innerHTML = `<header class="top"><div class="pagehead"><button class="iconbtn" data-act="settings-back" aria-label="${esc(t("back"))}"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M15 5l-7 7 7 7"/></svg></button><h1>${esc(t("settings"))}</h1></div></header>
  <div class="settings">
    <section class="glass setcard" aria-labelledby="set-acc">
      <h2 id="set-acc">${esc(t("account"))}</h2>
      <div class="acct">${avatarHTML(me, "xl")}<div class="acctinfo"><div class="acctname">${esc(me.name || me.email)}</div><div class="sub">${esc(me.email)}</div><div class="hint">${esc(source)}</div></div></div>
      <div class="photorow">
        <label class="ghost photobtn" for="av-cam">${CAM}${esc(t("take_photo"))}</label>
        <label class="ghost photobtn" for="av-pick">${PIC}${esc(t("choose_photo"))}</label>
        ${av.source === "photo" ? `<button class="ghost danger" type="button" id="av-rm">${esc(t("remove_photo"))}</button>` : ""}
        <input id="av-cam" class="vh" type="file" accept="image/*" capture="user"><input id="av-pick" class="vh" type="file" accept="image/*">
      </div>
      ${av.gravatarAvailable ? `<label class="switchrow"><input type="checkbox" id="av-grav" ${av.gravatar ? "checked" : ""}><span><b>${esc(t("use_gravatar"))}</b><span class="hint">${esc(t("gravatar_hint"))}</span></span></label>` : ""}
      <div class="field"><label for="s-name">${esc(t("your_name"))}</label><div class="inrow"><input id="s-name" value="${esc(me.name)}" autocomplete="name"><button class="ghost" id="s-name-save">${esc(t("save"))}</button></div></div>
      <details class="settings-more"><summary>${esc(t("change_pw"))}</summary>
        <div class="field" style="margin-top:12px"><label for="s-cur">${esc(t("current_pw"))}</label><input id="s-cur" type="password" autocomplete="current-password"></div>
        <div class="field"><label for="s-new">${esc(t("new_pw"))}</label><input id="s-new" type="password" autocomplete="new-password"><span class="hint">${esc(t("pw_hint"))}</span></div>
        <div class="actions"><button class="ghost" id="s-pw-save">${esc(t("change_pw"))}</button></div><span class="danger" id="s-pw-err" hidden></span>
      </details>
      <div class="actions"><button class="ghost danger" data-act="signout">${esc(t("signout"))}</button></div>
    </section>
    <section class="glass setcard" aria-labelledby="set-plan">
      <h2 id="set-plan">${esc(t("planner_title"))}</h2>
      <h3 class="settings-h" style="margin-top:0">${esc(t("meals_title"))}</h3>
      <p class="sub" style="margin:0 0 8px">${esc(t("meals_hint"))}</p>
      ${["breakfast", "lunch", "dinner", "sides"].map((m) => `<label class="switchrow"><input type="checkbox" data-mealon="${m}" ${mealsOn().includes(m) ? "checked" : ""}><span><b>${esc(m === "sides" ? t("side_dishes") : mealName(m))}</b>${m === "sides" ? `<span class="hint">${esc(t("side_dishes_hint"))}</span>` : ""}</span></label>`).join("")}
    </section>
    <section class="glass setcard" aria-labelledby="set-lang">
      <h2 id="set-lang">${esc(t("lang_title"))}</h2>
      <p class="hint" style="margin-top:0">${esc(t("pack_intro"))}</p>
      <div class="catlist" id="packBody"></div>
    </section>
    <section class="glass setcard" aria-labelledby="set-cfg">
      <h2 id="set-cfg">${esc(t("config_title"))}</h2>
      <h3 class="settings-h" style="margin-top:0">${esc(t("ai_provider"))}</h3>
      <div class="seg aiseg" role="radiogroup" aria-label="${esc(t("ai_provider"))}">${ai.providers.map((p) => `<button role="radio" aria-checked="${p.id === ai.provider}" aria-pressed="${p.id === ai.provider}" data-aiprov="${esc(p.id)}">${esc(p.name)}${p.ready ? `<span class="aiok" aria-label="${esc(t("ai_ready"))}"></span>` : ""}</button>`).join("")}</div>
      <p class="sub" style="margin:10px 0">${esc(status)}</p>
      <div class="field"><label for="s-key">${esc(t("api_key", cur.vendor))}</label><input id="s-key" type="password" autocomplete="off" spellcheck="false" placeholder="${esc(cur.hasOwnKey ? t("api_key_ph_replace") : cur.keyHint + "…")}">
        <span class="hint">${esc(t("api_key_hint", cur.console))}</span></div>
      ${cur.ready && cur.models.length
        ? `<div class="field"><label for="s-model">${esc(t("model"))}</label><select id="s-model">${cur.models.map((m) => `<option value="${esc(m)}" ${m === cur.model ? "selected" : ""}>${esc(m)}</option>`).join("")}</select></div>`
        : `<p class="hint" style="margin:0 0 12px">${esc(t("models_after_key"))}</p>`}
      <div class="actions"><button class="primary" id="s-ai-test">${esc(t("test_connection"))}</button><button class="primary" id="s-ai-save" hidden>${esc(t("save_claude"))}</button>${cur.hasOwnKey ? `<button class="ghost danger" id="s-ai-rm">${esc(t("remove_key"))}</button>` : ""}</div>
      <span class="aimsg" id="s-ai-err" role="status" hidden></span>
    </section>
    ${premiumCardHTML()}
  </div>`;
  mountLanguages(document.getElementById("packBody"));
  // account picture
  const setAvatar = async (body, okMsg) => { me = (await api("PUT", "/api/me/avatar", body)).user; render(); if (okMsg) toast(okMsg); };
  for (const idn of ["av-cam", "av-pick"]) {
    const inp = document.getElementById(idn);
    inp.addEventListener("change", async () => {
      const f = inp.files && inp.files[0]; inp.value = ""; if (!f) return;
      toast(t("uploading"));
      try { const blob = await shrink(f, 512); const id = (await api("POST", "/api/photos", undefined, blob)).id; await setAvatar({ photo: id }, t("photo_updated")); } catch (e) { fail(e); }
    });
  }
  const rm = document.getElementById("av-rm");
  if (rm) rm.onclick = async () => { try { await setAvatar({ photo: null }); } catch (e) { fail(e); } };
  // Meals: switching one saves at once. At least one of breakfast, lunch and dinner stays on.
  document.querySelectorAll("[data-mealon]").forEach((box) => { box.onchange = async () => {
    const want = [...document.querySelectorAll("[data-mealon]")].filter((b) => b.checked).map((b) => b.dataset.mealon);
    if (!want.some((m) => MEALS.includes(m))) { box.checked = true; toast(t("err_meals_need_one")); return; }
    try { me = (await api("PATCH", "/api/me", { meals: want })).user; }
    catch (e) { box.checked = !box.checked; fail(e); }
  }; });
  const grav = document.getElementById("av-grav");
  if (grav) grav.onchange = async () => {
    try { await setAvatar({ gravatar: grav.checked }); if (grav.checked && me.avatar.source !== "photo" && !me.avatar.photo) toast(t("gravatar_none")); } catch (e) { fail(e); }
  };
  document.getElementById("s-name-save").onclick = async () => {
    try { me = (await api("PATCH", "/api/me", { name: document.getElementById("s-name").value })).user; toast(t("saved_ok")); render(); } catch (e) { fail(e); }
  };
  // The model menu starts from what the server already knows; if that's not the provider's live list yet, ask for it.
  if (cur.ready && !cur.live) {
    api("GET", `/api/me/ai/models?provider=${encodeURIComponent(cur.id)}`).then((r) => {
      const sel = document.getElementById("s-model");
      if (!r.live || !sel || ui.page !== "settings" || me.ai.provider !== r.provider) return;
      const keep = sel.value !== cur.model && r.models.includes(sel.value) ? sel.value : r.model; // the user's pick, if they made one
      sel.innerHTML = r.models.map((m) => `<option value="${esc(m)}" ${m === keep ? "selected" : ""}>${esc(m)}</option>`).join("");
      Object.assign(cur, { models: r.models, live: true, model: r.model });
    }).catch(() => { /* keep the configured list */ });
  }
  // Picking a provider makes it the one the app uses; its own key and model (if saved before) come with it.
  document.querySelectorAll("[data-aiprov]").forEach((b) => (b.onclick = async () => {
    if (b.dataset.aiprov === ai.provider) return;
    try { me = (await api("PUT", "/api/me/ai", { provider: b.dataset.aiprov })).user; render(); } catch (e) { fail(e); }
  }));
  document.getElementById("s-ai-save").onclick = async () => {
    const err = document.getElementById("s-ai-err"); err.hidden = true;
    const sel = document.getElementById("s-model"), body = { provider: ai.provider }, k = document.getElementById("s-key").value.trim();
    if (sel) body.model = sel.value;
    if (k) body.apiKey = k;
    if (!k && !sel) { aiMsg(t("test_need_key"), false); return; }
    try { me = (await api("PUT", "/api/me/ai", body)).user; toast(t("saved_ok")); render(); } catch (e) { aiMsg(errMsg(e), false); }
  };
  // Test connection: the key in the field (not saved), else the saved one. Asks the provider for its models.
  const aiMsg = (text, ok) => { const m = document.getElementById("s-ai-err"); m.textContent = text; m.className = "aimsg " + (ok ? "ok" : "danger"); m.hidden = false; };
  // Save shows once the connection test passes (for the key in the field), and Test steps back to a secondary
  // button. Typing another key hides Save until that one passes too. With a saved key, changing the model also
  // offers Save: that key was tested before it was saved.
  const pc = document.getElementById("s-prem-check");
  if (pc) pc.onclick = async () => { pc.disabled = true; await loadPremium(true); renderSettings(); };
  const testBtn = document.getElementById("s-ai-test"), saveBtn = document.getElementById("s-ai-save"), keyIn = document.getElementById("s-key");
  let passed = null; // the key value that passed the test ("" = the saved key)
  const offerSave = (on) => { saveBtn.hidden = !on; testBtn.className = on ? "ghost" : "primary"; };
  testBtn.onclick = async () => {
    const k = keyIn.value.trim();
    if (!k && !cur.ready) { aiMsg(t("test_need_key"), false); return; }
    testBtn.disabled = true; testBtn.textContent = t("testing");
    try {
      const r = await api("POST", "/api/me/ai/test", k ? { provider: cur.id, apiKey: k } : { provider: cur.id });
      aiMsg(t("test_ok", cur.name, r.models), true);
      passed = k; offerSave(true);
    } catch (e) { aiMsg(errMsg(e), false); passed = null; offerSave(false); }
    finally { testBtn.disabled = false; testBtn.textContent = t("test_connection"); }
  };
  keyIn.addEventListener("input", () => {
    if (passed !== null && keyIn.value.trim() !== passed) { passed = null; offerSave(false); document.getElementById("s-ai-err").hidden = true; }
  });
  const modelSel = document.getElementById("s-model");
  if (modelSel) modelSel.addEventListener("change", () => { if (!keyIn.value.trim()) offerSave(true); });
  const airm = document.getElementById("s-ai-rm");
  if (airm) airm.onclick = async () => { try { me = (await api("DELETE", "/api/me/ai", { provider: ai.provider })).user; render(); } catch (e) { fail(e); } };
  document.getElementById("s-pw-save").onclick = async () => {
    const err = document.getElementById("s-pw-err"); err.hidden = true;
    try { await api("PUT", "/api/me/password", { current: document.getElementById("s-cur").value, password: document.getElementById("s-new").value }); toast(t("pw_changed")); render(); }
    catch (e) { err.textContent = e.code === "bad_credentials" ? t("err_bad_credentials") : errMsg(e); err.hidden = false; }
  };
}
async function setLang(l) {
  if (l === lang) { closeSheet(); return; }
  try { await ensurePack(l); } catch (e) { toast(t("pack_failed")); return; }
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
  if (r.video && r.video.status === "pending") watchVideo(id);
  const extra = meal ? `<button class="ghost" data-pickmeal="${meal}">${esc(t("swap"))}</button><button class="ghost danger" data-unassign="${meal}">${esc(t("remove_day"))}</button>`
    : `<button class="primary" data-act="plan" data-id="${esc(r.id)}">${esc(t("add_to_plan"))}</button>`;
  openSheet(r.name, `<div class="detail">
   ${coverHTML(r, "cv-hero")}
   <div class="rm sub" style="margin-top:12px">${esc(metaLine(r))}${r.example ? ` · <span class="badge">${esc(t("example_badge"))}</span>` : ""}</div>
   ${safeUrl(r.source) ? `<div style="margin-top:8px"><a href="${esc(safeUrl(r.source))}" target="_blank" rel="noopener noreferrer" style="color:var(--accent);font-weight:600;overflow-wrap:anywhere">${esc(t("original"))}</a></div>` : ""}
   ${aiActionsHTML(r)}
   <h3>${esc(t("ingredients"))}</h3>${(r.ingredients || []).length ? `<ul>${r.ingredients.map((i) => `<li>${esc(i)}</li>`).join("")}</ul>` : `<div class="sub">${esc(t("none_listed"))}</div>`}
   <h3>${esc(t("steps"))}</h3>${(r.steps || []).length ? `<ol>${r.steps.map((s, i) => `<li>${esc(s)}${stepPhoto(r, i) ? `<img class="stepimg" src="${photoUrl(stepPhoto(r, i))}" alt="" loading="lazy">` : ""}</li>`).join("")}</ol>` : `<div class="sub">${esc(t("none_listed"))}</div>`}
   ${r.video && r.video.id ? `<h3>${esc(t("cook_video"))}</h3><video class="recvideo" src="/api/videos/${esc(r.video.id)}" controls playsinline preload="metadata"></video>` : ""}
   <div class="actions" style="margin-top:20px">${extra}<button class="ghost" data-edit="${esc(r.id)}">${esc(t("edit"))}</button></div></div>`);
}

// What the AI can do with a recipe, right on the recipe: translate, cook together, step pictures, ask.
// Without an AI key they're shown greyed out with a link to Settings; step pictures need a provider that makes images.
const AI_ICONS = {
  translate: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4 5h9M8.5 3v2M6 5c.6 3 2.6 5.6 5.5 7M11 5c-.8 3.6-3.4 6.8-7 8.5"/><path d="M13 21l4-9 4 9M14.5 18h5"/></svg>`,
  cook: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M3 11h14v4a5 5 0 0 1-5 5H8a5 5 0 0 1-5-5z"/><path d="M17 12h4M7 4c0 1.5 1 1.5 1 3M11 4c0 1.5 1 1.5 1 3"/></svg>`,
  images: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="5" width="18" height="14" rx="2"/><circle cx="9" cy="10" r="1.6"/><path d="M21 16l-5-5-9 8"/></svg>`,
  ask: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12a8 8 0 0 1-11.6 7.1L4 20l1-4.6A8 8 0 1 1 21 12z"/><path d="M9.6 9.5a2.5 2.5 0 0 1 4.8 1c0 1.6-2.4 2-2.4 3.2M12 16.5h.01"/></svg>`,
};
const premiumBadge = () => `<span class="pbadge">${esc(t("premium"))}</span>`;
function aiActionsHTML(r) {
  const on = aiReady(), img = hasPremium("images");
  const b = (key, attr, label, enabled, badge = "") => `<button class="aiact" ${attr}="${esc(r.id)}" ${enabled ? "" : "disabled"}>${badge}${AI_ICONS[key]}<span>${esc(label)}</span></button>`;
  // Step pictures are premium: without a subscription the button stays tappable and explains Premium.
  return `<div class="aiacts">${b("translate", "data-translate", t("translate"), on)}${b("cook", "data-cook", t("act_cook"), on || hasPremium("video"))}${b("images", "data-stepimgs", t("act_images"), true, img ? "" : premiumBadge())}${b("ask", "data-ask", t("act_ask"), on)}</div>
   ${!on ? `<p class="ainote">${esc(t("ai_note"))} <button class="linklike" data-act="settings">${esc(t("ai_note_link"))}</button></p>` : ""}`;
}
// Explains Premium when a premium feature is tapped without a subscription that includes it.
function openPremium(feature) {
  const s = premium.state;
  const why = s === "invalid" ? t("premium_invalid") : s === "inactive" ? t("premium_inactive") : s === "unreachable" ? t("premium_unreachable")
    : s === "active" ? t("premium_not_in_plan") : t("premium_none");
  const url = premium.manageUrl || premium.subscribeUrl;
  openSheet(t("premium_title"), `<p class="sub" style="margin-top:0">${esc(t(feature === "video" ? "premium_video_p" : "premium_images_p"))}</p>
    <p>${esc(why)}</p><p class="hint">${esc(t("premium_owner"))}</p>
    <div class="actions">${url ? `<a class="linkbtn primary" href="${esc(url)}" target="_blank" rel="noopener">${esc(t(s === "none" ? "premium_get" : "premium_manage"))}</a>` : ""}<button class="ghost" data-act="close">${esc(t("close"))}</button></div>`);
}
function openPlanTo(id) {
  const r = recipeById(id); let chosenDay = ui.selected, chosenMeal = "dinner";
  const draw = () => {
    let days = ""; for (let i = 0; i < 7; i++) { const d = addDays(ui.weekStart, i), k = key(d); days += `<button class="chip" aria-pressed="${k === chosenDay}" data-pday="${k}">${esc(wdDay(d))}</button>`; }
    const meals = slots().map((m) => `<button class="chip" aria-pressed="${m === chosenMeal}" data-pmeal="${m}">${esc(mealName(m))}</button>`).join("");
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
// A changed version of a recipe (translated, or from Ask): preview it, then save it as a new recipe or replace the original.
function offerDraft(el, r, out, intro) {
  el.innerHTML = `${intro ? `<p class="sub" style="margin:0 0 8px">${esc(intro)}</p>` : ""}<h2 style="font-size:1.2rem;margin:0 0 4px">${esc(out.name)}</h2>${recipePreview(out)}
    <div class="actions draftacts" style="margin-top:18px"><button class="primary" data-od="new">${esc(t("save_new"))}</button><button class="ghost" data-od="rep">${esc(t("replace_orig"))}</button></div>`;
  el.querySelector('[data-od="new"]').onclick = async () => { try { const nr = await addRecipe(out, r.source, r.photo); closeSheet(); render(); toast(t("saved_x", nr.name)); openDetail(nr.id); } catch (e) { fail(e); } };
  el.querySelector('[data-od="rep"]').onclick = async () => {
    try { const res = await api("PUT", "/api/recipes/" + encodeURIComponent(r.id), Object.assign({}, out, { source: r.source, photo: r.photo })); upsertRecipe(res.recipe); closeSheet(); render(); toast(t("updated")); openDetail(r.id); } catch (e) { fail(e); }
  };
}

function openTransform(id) {
  const r = recipeById(id); if (!r) return;
  const order = [lang, ...Object.keys(LANG_NAMES).filter((l) => l !== lang)];
  const LANGS = [...new Set([...order.map((l) => LANG_NAMES[l]), ...t("translate_extra")])];
  const opts = `<div class="chips">${LANGS.map((l) => `<button class="chip" data-opt="${esc(l)}">${esc(l)}</button>`).join("")}</div><div class="field" style="margin-top:12px"><label for="tx-other">${esc(t("other_lang"))}</label><input id="tx-other" placeholder="${esc(t("other_lang_ph"))}"></div>`;
  openSheet(`${t("translate")}: ${r.name}`, `<div id="txBody">${opts}<div class="actions" style="margin-top:14px"><button class="primary" id="tx-go">${esc(t("translate"))}</button></div><div id="txMsg" style="margin-top:12px"></div></div>`);
  let pick = null;
  root.querySelectorAll("[data-opt]").forEach((b) => (b.onclick = () => { pick = b.dataset.opt; root.querySelectorAll("[data-opt]").forEach((x) => x.setAttribute("aria-pressed", x === b)); }));
  document.getElementById("tx-go").onclick = async () => {
    const other = document.getElementById("tx-other"), value = (other && other.value.trim()) || pick;
    const msg = document.getElementById("txMsg");
    if (!value) { msg.innerHTML = `<span class="danger">${esc(t("pick_first"))}</span>`; return; }
    msg.innerHTML = loadingHTML(t("working")); document.getElementById("tx-go").disabled = true;
    try {
      const out = (await api("POST", "/api/ai/transform", { recipeId: id, mode: "translate", value })).draft;
      offerDraft(document.getElementById("txBody"), r, out);
    } catch (err) { msg.innerHTML = `<span class="danger">${esc(errMsg(err))}</span>`; document.getElementById("tx-go").disabled = false; }
  };
}

// "12 of 100 pictures left this month", when the service reports usage.
const premiumLeft = (kind) => { const u = premium.usage && premium.usage[kind]; return u ? ` ${esc(t(kind === "images" ? "premium_images_left" : "premium_videos_left", Math.max(0, u.limit - u.used), u.limit))}` : ""; };
const stepPhoto = (r, i) => (r.stepPhotos || [])[i] || null;

/* ---------- Cook together: hands-free mode, live with camera, recipe video ---------- */
const canLive = () => aiReady() && me.ai.provider === "openai";
const canVideo = () => hasPremium("video");
function openCook(id) {
  const r = recipeById(id); if (!r) return;
  // ok: the provider can do it; busy: it can, but one is already in progress.
  // ok: it can be used; busy: one is already in progress; need: what's missing ("premium" opens the Premium sheet).
  const opt = (key, title, text, ok, need, extra = "", busy = false) => need === "premium" && !ok
    ? `<div class="cookopt"><button class="cookgo" data-cookmode="premium"><span class="ct">${esc(title)} ${premiumBadge()}</span><span class="cp">${esc(text)}</span></button></div>`
    : `<div class="cookopt${ok ? "" : " off"}"><button class="cookgo" data-cookmode="${key}" ${ok && !busy ? "" : "disabled"}>
      <span class="ct">${esc(title)}</span><span class="cp">${esc(text)}</span></button>${ok ? extra : `<p class="hint" style="margin:6px 2px 0">${esc(need === "ai" ? t("need_claude") : t("needs_provider", need))}</p>`}</div>`;
  const v = r.video || {};
  const videoExtra = v.status === "pending" ? `<p class="sub" style="margin:6px 2px 0">${loadingHTML(t("video_making"))}</p>`
    : v.status === "failed" ? `<p class="danger" style="margin:6px 2px 0">${esc(t("video_failed"))}</p>` : "";
  openSheet(t("act_cook"), `<div class="cookopts">
    ${opt("hands", t("cook_hands"), t("cook_hands_p"), aiReady(), "ai")}
    ${opt("live", t("cook_live"), t("cook_live_p"), canLive(), "OpenAI")}
    ${opt("video", v.id ? t("video_again") : t("cook_video"), t("cook_video_p"), canVideo(), "premium", videoExtra, v.status === "pending")}
    ${v.id ? `<video class="recvideo" src="/api/videos/${esc(v.id)}" controls playsinline preload="metadata"></video>` : ""}</div>`);
  const hd = root.querySelector('[data-cookmode="hands"]'); if (hd) hd.onclick = () => { closeSheet(); openCookMode(id); };
  const pm = root.querySelector('[data-cookmode="premium"]'); if (pm) pm.onclick = () => openPremium("video");
  const lv = root.querySelector('[data-cookmode="live"]'); if (lv) lv.onclick = () => { closeSheet(); openLive(id); };
  const vd = root.querySelector('[data-cookmode="video"]');
  if (vd) vd.onclick = async () => {
    vd.disabled = true;
    try { const res = await api("POST", "/api/ai/video", { recipeId: id }); upsertRecipe(res.recipe); loadPremium(); openCook(id); watchVideo(id); } catch (e) { fail(e); vd.disabled = false; }
  };
  if (v.status === "pending") watchVideo(id);
}
// Checks on a video being made every few seconds while the app is open, and refreshes what's on screen when it's ready.
const videoWatch = new Set();
function watchVideo(id) {
  if (videoWatch.has(id)) return; videoWatch.add(id);
  const tick = async () => {
    try {
      const res = await api("GET", "/api/ai/video/" + encodeURIComponent(id));
      upsertRecipe(res.recipe);
      if (res.recipe.video && res.recipe.video.status === "pending") { setTimeout(tick, 6000); return; }
      videoWatch.delete(id);
      toast(res.recipe.video && res.recipe.video.status === "done" ? t("video_ready", res.recipe.name) : t("video_failed"));
      if (document.querySelector(".cookopts")) openCook(id);
    } catch (e) { videoWatch.delete(id); }
  };
  setTimeout(tick, 6000);
}

// Timers found in a step's text ("10 minutes", "cuoci 8-10 minuti", "5分"): the longer end of a range.
function stepTimers(text) {
  const out = [], rx = /(\d+(?:[.,]\d+)?)(?:\s*(?:-|–|~|〜|to|a|o)\s*(\d+(?:[.,]\d+)?))?\s*(hours?|hrs?|h\b|ore|ora|時間|minutes?|mins?|minut[oi]|分|seconds?|secs?|second[oi]|秒)/gi;
  for (const m of String(text).matchAll(rx)) {
    const n = parseFloat((m[2] || m[1]).replace(",", ".")), u = m[3].toLowerCase();
    const secs = /^(h|hour|hr|ore|ora|時間)/.test(u) ? n * 3600 : /^(s|second|秒)/.test(u) ? n : n * 60;
    if (secs > 0 && secs <= 24 * 3600 && !out.some((x) => x.secs === secs)) out.push({ secs: Math.round(secs), label: m[0].trim() });
  }
  return out.slice(0, 3);
}
const fmtClock = (s) => { s = Math.max(0, Math.round(s)); const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), x = s % 60; return (h ? h + ":" + String(m).padStart(2, "0") : m) + ":" + String(x).padStart(2, "0"); };
function speak(text) {
  if (!("speechSynthesis" in window)) return;
  speechSynthesis.cancel();
  // Read in the text's own language when it's clearly another script (a Japanese recipe in an Italian app).
  const u = new SpeechSynthesisUtterance(text);
  u.lang = /[\u3040-\u30ff]/.test(text) ? "ja-JP" : /[\u4e00-\u9fff]/.test(text) && lang !== "ja" ? "zh-CN" : /[\uac00-\ud7af]/.test(text) ? "ko-KR" : LOCALE[lang] || lang;
  speechSynthesis.speak(u);
}
function beep() {
  try { const c = new (window.AudioContext || window.webkitAudioContext)(); [0, 0.35, 0.7].forEach((at) => { const o = c.createOscillator(), g = c.createGain(); o.frequency.value = 880; g.gain.setValueAtTime(0.2, c.currentTime + at); g.gain.exponentialRampToValueAtTime(0.001, c.currentTime + at + 0.3); o.connect(g).connect(c.destination); o.start(c.currentTime + at); o.stop(c.currentTime + at + 0.3); }); } catch { /* no audio */ }
  if (navigator.vibrate) navigator.vibrate([200, 100, 200]);
}
// Full-screen layer used by hands-free mode and the live session. Returns { el, close }.
function cookLayer(cls, onClose) {
  closeSheet();
  const el = document.createElement("div"); el.className = "cooklayer " + cls; el.setAttribute("role", "dialog"); el.setAttribute("aria-modal", "true");
  document.body.appendChild(el); document.body.classList.add("cooking");
  let lock = null; if (navigator.wakeLock) navigator.wakeLock.request("screen").then((l) => (lock = l)).catch(() => {});
  const close = () => { onClose && onClose(); if (lock) lock.release().catch(() => {}); el.remove(); document.body.classList.remove("cooking"); };
  return { el, close };
}
const voiceWord = (heard, key) => t(key).some((w) => heard === w || heard.startsWith(w + " ") || heard.endsWith(" " + w));

// Hands-free: one big step at a time, read aloud, timers from the text, and questions by voice.
function openCookMode(id, start = 0) {
  const r = recipeById(id); if (!r || !(r.steps || []).length) { toast(t("none_listed")); return; }
  let i = start, voice = localStorage.getItem("pp_cookvoice") !== "0", rec = null;
  const timers = []; const history = [];
  const tickers = setInterval(() => drawTimers(), 1000);
  const { el, close } = cookLayer("handsfree", () => { clearInterval(tickers); if ("speechSynthesis" in window) speechSynthesis.cancel(); if (rec) try { rec.abort(); } catch { /* ignore */ } document.removeEventListener("keydown", onKey); });
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  el.innerHTML = `<header class="cookhead"><button class="iconbtn" data-c="close" aria-label="${esc(t("close"))}"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M6 6l12 12M18 6L6 18"/></svg></button>
      <div class="cooktitle"><b>${esc(r.name)}</b><span id="ckN"></span></div><button class="ghost small" data-c="ingr">${esc(t("ingredients"))}</button></header>
    <div class="cookbar" id="ckBar"></div>
    <main class="cookbody"><div id="ckImg"></div><p class="cookstep" id="ckStep" aria-live="polite"></p><div class="chips" id="ckTimers"></div><div id="ckAnswer" class="cookanswer" aria-live="polite"></div></main>
    <div class="cookingr" id="ckIngr" hidden><ul>${(r.ingredients || []).map((x) => `<li>${esc(x)}</li>`).join("")}</ul></div>
    <footer class="cookfoot"><button class="ghost" data-c="prev">${esc(t("back"))}</button>
      <button class="iconbtn round" data-c="voice" aria-pressed="${voice}" aria-label="${esc(t("read_aloud"))}"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M4 10v4h4l5 4V6L8 10H4z"/><path d="M16 9a4 4 0 0 1 0 6M18.5 6.5a8 8 0 0 1 0 11"/></svg></button>
      <button class="iconbtn round mic" data-c="mic" aria-label="${esc(t("ask_voice"))}"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5 11a7 7 0 0 0 14 0M12 18v3"/></svg></button>
      <button class="primary" data-c="next"></button></footer>
    <form class="cookask" id="ckAsk" hidden><input id="ckQ" autocomplete="off" enterkeyhint="send" placeholder="${esc(t("ask_ph"))}"><button class="primary">${esc(t("act_ask"))}</button></form>`;
  const $ = (x) => el.querySelector(x), n = r.steps.length;
  const draw = (say = voice) => {
    $("#ckN").textContent = t("step_n", i + 1, n);
    $("#ckBar").style.setProperty("--p", ((i + 1) / n) * 100 + "%");
    $("#ckStep").textContent = r.steps[i];
    $("#ckImg").innerHTML = stepPhoto(r, i) ? `<img class="cookimg" src="${photoUrl(stepPhoto(r, i))}" alt="">` : "";
    $("#ckTimers").innerHTML = stepTimers(r.steps[i]).map((x) => `<button class="chip timer" data-secs="${x.secs}" data-label="${esc(x.label)}">⏱ ${esc(x.label)}</button>`).join("");
    $("#ckAnswer").textContent = "";
    $('[data-c="prev"]').disabled = i === 0;
    $('[data-c="next"]').textContent = i === n - 1 ? t("cook_finish") : t("cook_next");
    drawTimers();
    if (say) speak(r.steps[i]);
  };
  const drawTimers = () => {
    const now = Date.now();
    for (const tm of timers) if (!tm.done && tm.end <= now) { tm.done = true; beep(); speak(t("timer_done", tm.label)); toast(t("timer_done", tm.label)); }
    let bar = $("#ckRun");
    const live = timers.filter((x) => !x.done || now - x.end < 60000);
    if (!live.length) { if (bar) bar.remove(); return; }
    if (!bar) { bar = document.createElement("div"); bar.id = "ckRun"; bar.className = "cooktimers"; $(".cookbody").prepend(bar); }
    bar.innerHTML = live.map((x) => `<span class="runtimer${x.done ? " done" : ""}">⏱ ${esc(x.label)} · ${x.done ? esc(t("timer_over")) : fmtClock((x.end - now) / 1000)}</span>`).join("");
  };
  const go = (to) => { if (to < 0) return; if (to >= n) { speak(t("cook_done")); close(); toast(t("cook_done")); return; } i = to; draw(); };
  const answer = async (q) => {
    const box = $("#ckAnswer"); box.innerHTML = loadingHTML(t("working"));
    try {
      const res = await api("POST", "/api/ai/ask", { recipeId: id, question: `${q} (I'm on step ${i + 1}: ${r.steps[i]})`, history });
      history.push({ q, a: res.answer }); box.textContent = res.answer; speak(res.answer);
    } catch (e) { box.innerHTML = `<span class="danger">${esc(errMsg(e))}</span>`; }
  };
  const heard = (text) => {
    const w = text.trim().toLocaleLowerCase(LOCALE[lang] || lang).replace(/[.!?。！？]+$/, "");
    if (voiceWord(w, "voice_next")) go(i + 1); else if (voiceWord(w, "voice_back")) go(i - 1); else if (voiceWord(w, "voice_repeat")) speak(r.steps[i]);
    else if (aiReady()) answer(text); else $("#ckAnswer").textContent = t("need_claude");
  };
  const listen = () => {
    if (!SR) { const f = $("#ckAsk"); f.hidden = !f.hidden; if (!f.hidden) $("#ckQ").focus(); return; }
    if (rec) { rec.stop(); return; }
    if ("speechSynthesis" in window) speechSynthesis.cancel();
    rec = new SR(); rec.lang = LOCALE[lang] || lang; rec.interimResults = false; rec.maxAlternatives = 1;
    const mic = $('[data-c="mic"]'); mic.classList.add("on"); $("#ckAnswer").textContent = t("listening");
    rec.onresult = (e) => heard(e.results[0][0].transcript);
    rec.onerror = (e) => { if (e.error === "not-allowed" || e.error === "service-not-allowed") { const f = $("#ckAsk"); f.hidden = false; $("#ckAnswer").textContent = t("voice_unsupported"); } else $("#ckAnswer").textContent = ""; };
    rec.onend = () => { rec = null; mic.classList.remove("on"); if ($("#ckAnswer").textContent === t("listening")) $("#ckAnswer").textContent = ""; };
    try { rec.start(); } catch { rec = null; mic.classList.remove("on"); }
  };
  el.addEventListener("click", (e) => {
    const b = e.target.closest("button"); if (!b) return;
    if (b.dataset.secs) { timers.push({ label: b.dataset.label, end: Date.now() + Number(b.dataset.secs) * 1000 }); drawTimers(); return; }
    const c = b.dataset.c;
    if (c === "close") close(); else if (c === "next") go(i + 1); else if (c === "prev") go(i - 1); else if (c === "mic") listen();
    else if (c === "ingr") $("#ckIngr").hidden = !$("#ckIngr").hidden;
    else if (c === "voice") { voice = !voice; b.setAttribute("aria-pressed", voice); localStorage.setItem("pp_cookvoice", voice ? "1" : "0"); if (voice) speak(r.steps[i]); else speechSynthesis.cancel(); }
  });
  $("#ckAsk").addEventListener("submit", (e) => { e.preventDefault(); const q = $("#ckQ").value.trim(); if (q) { $("#ckQ").value = ""; heard(q); } });
  const onKey = (e) => { if (e.target.closest && e.target.closest("input")) return; if (e.key === "ArrowRight") go(i + 1); else if (e.key === "ArrowLeft") go(i - 1); else if (e.key === "Escape") close(); };
  document.addEventListener("keydown", onKey);
  draw();
}

// Live with camera (OpenAI Realtime over WebRTC): talk normally; the camera sends a still every few seconds,
// and only the newest one is kept in the conversation, so older frames aren't paid for again.
function openLive(id, start = 0) {
  const r = recipeById(id); if (!r) return;
  let i = start, pc = null, dc = null, stream = null, frameTimer = null, lastFrame = null, frames = 0, muted = false;
  const stop = () => { clearInterval(frameTimer); if (dc) dc.close(); if (pc) pc.close(); if (stream) stream.getTracks().forEach((x) => x.stop()); };
  const { el, close } = cookLayer("live", stop);
  const n = (r.steps || []).length;
  el.innerHTML = `<header class="cookhead"><button class="iconbtn" data-c="close" aria-label="${esc(t("live_end"))}"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M6 6l12 12M18 6L6 18"/></svg></button>
      <div class="cooktitle"><b>${esc(r.name)}</b><span id="lvN"></span></div><span class="livedot" id="lvDot"></span></header>
    <div class="livecam"><video id="lvCam" playsinline muted autoplay></video><audio id="lvOut" autoplay></audio><p class="livestatus" id="lvStatus" aria-live="polite">${esc(t("live_starting"))}</p></div>
    <main class="cookbody"><p class="cookstep small" id="lvStep"></p><p class="cookanswer" id="lvSaid" aria-live="polite"></p></main>
    <footer class="cookfoot"><button class="ghost" data-c="prev">${esc(t("back"))}</button><button class="iconbtn round" data-c="mute" aria-pressed="false" aria-label="${esc(t("live_mute"))}"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5 11a7 7 0 0 0 14 0M12 18v3"/></svg></button><button class="primary" data-c="next">${esc(t("cook_next"))}</button></footer>`;
  const $ = (x) => el.querySelector(x);
  const status = (txt, bad) => { const s = $("#lvStatus"); s.textContent = txt; s.classList.toggle("danger", !!bad); };
  const send = (ev) => { if (dc && dc.readyState === "open") dc.send(JSON.stringify(ev)); };
  const drawStep = (tell) => {
    $("#lvN").textContent = n ? t("step_n", i + 1, n) : "";
    $("#lvStep").textContent = n ? r.steps[i] : "";
    $('[data-c="prev"]').disabled = i === 0; $('[data-c="next"]').disabled = i >= n - 1;
    if (tell) send({ type: "conversation.item.create", item: { type: "message", role: "user", content: [{ type: "input_text", text: `(I'm now on step ${i + 1}: ${r.steps[i]})` }] } });
  };
  const sendFrame = () => {
    const v = $("#lvCam"); if (!v.videoWidth) return;
    const w = 640, h = Math.round((v.videoHeight / v.videoWidth) * w), c = document.createElement("canvas"); c.width = w; c.height = h;
    c.getContext("2d").drawImage(v, 0, 0, w, h);
    const itemId = "frame_" + (++frames);
    send({ type: "conversation.item.create", item: { id: itemId, type: "message", role: "user", content: [{ type: "input_image", image_url: c.toDataURL("image/jpeg", 0.6) }] } });
    if (lastFrame) send({ type: "conversation.item.delete", item_id: lastFrame });
    lastFrame = itemId;
  };
  el.addEventListener("click", (e) => {
    const b = e.target.closest("button"); if (!b) return;
    const c = b.dataset.c;
    if (c === "close") close(); else if (c === "next" && i < n - 1) { i++; drawStep(true); } else if (c === "prev" && i > 0) { i--; drawStep(true); }
    else if (c === "mute" && stream) { muted = !muted; stream.getAudioTracks().forEach((x) => (x.enabled = !muted)); b.setAttribute("aria-pressed", muted); b.setAttribute("aria-label", muted ? t("live_unmute") : t("live_mute")); }
  });
  drawStep(false);
  (async () => {
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true, video: { facingMode: "environment", width: { ideal: 1280 } } });
    } catch (e) { status(t("live_cam_denied"), true); return; }
    $("#lvCam").srcObject = stream;
    try {
      const s = await api("POST", "/api/ai/live", { recipeId: id, step: i });
      pc = new RTCPeerConnection();
      pc.ontrack = (e) => { $("#lvOut").srcObject = e.streams[0]; };
      stream.getAudioTracks().forEach((tr) => pc.addTrack(tr, stream));
      dc = pc.createDataChannel("oai-events");
      dc.onopen = () => { status(t("live_on")); $("#lvDot").classList.add("on"); sendFrame(); frameTimer = setInterval(sendFrame, 4000); };
      dc.onmessage = (e) => {
        let ev; try { ev = JSON.parse(e.data); } catch { return; }
        if (ev.type === "error") status(t("live_failed", (ev.error && ev.error.message) || ""), true);
        else if (/transcript\.done$/.test(ev.type) && ev.transcript && /^response\./.test(ev.type)) $("#lvSaid").textContent = ev.transcript;
      };
      pc.onconnectionstatechange = () => { if (["failed", "disconnected"].includes(pc.connectionState)) { status(t("live_lost"), true); $("#lvDot").classList.remove("on"); clearInterval(frameTimer); } };
      const offer = await pc.createOffer(); await pc.setLocalDescription(offer);
      const res = await fetch(s.callUrl, { method: "POST", body: offer.sdp, headers: { authorization: `Bearer ${s.secret}`, "content-type": "application/sdp" } });
      if (!res.ok) throw new Error(String(res.status));
      await pc.setRemoteDescription({ type: "answer", sdp: await res.text() });
    } catch (e) { status(e && e.key ? errMsg(e) : t("live_failed", e && e.message ? e.message : ""), true); }
  })();
}

// Step pictures: one per step, made one at a time (two in parallel), each saved as soon as it's ready.
function openStepImages(id) {
  if (!hasPremium("images")) { openPremium("images"); return; }
  const r = recipeById(id); if (!r) return;
  const n = (r.steps || []).length;
  if (!n) { toast(t("none_listed")); return; }
  let running = false, stopAsked = false;
  const draw = () => {
    const cur = recipeById(id) || r, missing = cur.steps.map((_, i) => i).filter((i) => !stepPhoto(cur, i));
    openSheet(t("images_title"), `<p class="sub" style="margin-top:0">${esc(t("images_p", n))}${premiumLeft("images")}</p>
      <ol class="stepgrid">${cur.steps.map((st, i) => `<li data-si="${i}"><div class="sgimg">${stepPhoto(cur, i) ? `<img src="${photoUrl(stepPhoto(cur, i))}" alt="">` : `<span class="sgph">${i + 1}</span>`}</div><span class="sgtx">${esc(st)}</span></li>`).join("")}</ol>
      <p class="sub" id="siMsg" aria-live="polite"></p>
      <div class="actions">${missing.length ? `<button class="primary" id="siGo">${esc(t("images_missing", missing.length))}</button>` : ""}${missing.length < n ? `<button class="ghost" id="siAll">${esc(t("images_all"))}</button>` : ""}<button class="ghost" id="siStop" hidden>${esc(t("images_stop"))}</button></div>`);
    const run = async (list) => {
      if (running) return; running = true; stopAsked = false;
      ["siGo", "siAll"].forEach((x) => { const b = document.getElementById(x); if (b) b.hidden = true; });
      document.getElementById("siStop").hidden = false;
      let done = 0, err = null; const queue = list.slice();
      const msg = () => { const m = document.getElementById("siMsg"); if (m) m.innerHTML = loadingHTML(t("images_progress", Math.min(done + 1, list.length), list.length)); };
      msg();
      const worker = async () => {
        while (queue.length && !stopAsked && !err) {
          const i = queue.shift(), li = document.querySelector(`[data-si="${i}"] .sgimg`); if (li) li.classList.add("busy");
          try {
            const res = await api("POST", "/api/ai/step-image", { recipeId: id, step: i });
            upsertRecipe(res.recipe); done++;
            const box = document.querySelector(`[data-si="${i}"] .sgimg`); if (box) { box.classList.remove("busy"); box.innerHTML = `<img src="${photoUrl(res.photo)}" alt="">`; }
            msg();
          } catch (e) { err = e; if (li) li.classList.remove("busy"); }
        }
      };
      await Promise.all([worker(), worker()]);
      await loadPremium(); // usage changed
      running = false; render();
      if (!document.getElementById("siMsg")) { toast(err ? errMsg(err) : t("images_done")); return; }
      draw();
      const m = document.getElementById("siMsg"); if (m) m.innerHTML = err ? `<span class="danger">${esc(errMsg(err))}</span>` : esc(stopAsked ? "" : t("images_done"));
    };
    const go = document.getElementById("siGo"); if (go) go.onclick = () => run(missing);
    const all = document.getElementById("siAll"); if (all) all.onclick = () => run(cur.steps.map((_, i) => i));
    document.getElementById("siStop").onclick = () => { stopAsked = true; document.getElementById("siStop").disabled = true; };
  };
  draw();
}

// Ask about a recipe: a short conversation. When the answer comes with a changed recipe (servings, swaps, a diet…),
// it's previewed with "save as new" / "replace".
function openAsk(id) {
  const r = recipeById(id); if (!r) return;
  const history = [];
  openSheet(t("ask_title"), `<div class="ask">
    <p class="sub" style="margin:0 0 10px">${esc(r.name)}</p>
    <div id="askLog" class="asklog" aria-live="polite"></div>
    <div class="chips askex" id="askEx">${t("ask_examples").map((q) => `<button class="chip" data-q="${esc(q)}">${esc(q)}</button>`).join("")}</div>
    <form id="askForm" class="askform"><input id="askIn" autocomplete="off" enterkeyhint="send" placeholder="${esc(t("ask_ph"))}" aria-label="${esc(t("act_ask"))}"><button class="primary" id="askGo">${esc(t("act_ask"))}</button></form>
    <div id="askDraft"></div></div>`);
  const log = document.getElementById("askLog"), inp = document.getElementById("askIn"), go = document.getElementById("askGo");
  const add = (cls, html) => { const d = document.createElement("div"); d.className = "bubble " + cls; d.innerHTML = html; log.appendChild(d); d.scrollIntoView({ block: "nearest" }); return d; };
  const ask = async (q) => {
    q = q.trim(); if (!q || go.disabled) return;
    document.getElementById("askEx").hidden = true; inp.value = ""; go.disabled = true;
    add("me", esc(q));
    const wait = add("ai", loadingHTML(t("working")));
    try {
      const res = await api("POST", "/api/ai/ask", { recipeId: id, question: q, history });
      wait.innerHTML = esc(res.answer).replace(/\n/g, "<br>");
      history.push({ q, a: res.answer });
      const dr = document.getElementById("askDraft");
      if (res.draft) { dr.className = "askdraft"; offerDraft(dr, r, res.draft, t("ask_change")); } else { dr.innerHTML = ""; dr.className = ""; }
    } catch (e) { wait.innerHTML = `<span class="danger">${esc(errMsg(e))}</span>`; }
    go.disabled = false; inp.focus();
  };
  document.getElementById("askForm").addEventListener("submit", (e) => { e.preventDefault(); ask(inp.value); });
  root.querySelectorAll("[data-q]").forEach((b) => (b.onclick = () => ask(b.dataset.q)));
  setTimeout(() => inp.focus(), 50);
}

/* ---------- Claude: auto-plan ---------- */
function openFillWeek() {
  if (!state.recipes.length) { openSheet(t("autoplan"), `<p>${esc(t("autoplan_need"))}</p>`); return; }
  const meals = new Set([mainMeals().includes("dinner") ? "dinner" : mainMeals()[0]]);
  const draw = () => {
    openSheet(t("autoplan_title"), `<div id="fwBody"><p class="sub" style="margin-top:0">${esc(t("autoplan_intro"))}</p>
    <div class="field"><label>${esc(t("meals_fill"))}</label><div class="chips">${mainMeals().map((m) => `<button class="chip" data-fm="${m}" aria-pressed="${meals.has(m)}">${esc(mealName(m))}</button>`).join("")}</div></div>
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
      for (const m of mainMeals()) if (meals.has(m) && !(p[m] && recipeById(p[m]))) slots.push({ date: k, weekday: ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"][d.getDay()], meal: m });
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
  const items = shoppingItems(), wk = shopKey(), st = document.getElementById("tidyStatus");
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
function goTab(tab) {
  const from = ui.page ? null : TAB_ORDER.indexOf(ui.tab), to = TAB_ORDER.indexOf(tab);
  if (from === to && !ui.page) { window.scrollTo({ top: 0, behavior: reduceMotion.matches ? "auto" : "smooth" }); placeTabPill(); return; } // tap the current tab: back to top, like iOS
  navigate("tab", () => { ui.page = null; ui.tab = tab; try { localStorage.setItem("pp_tab", ui.tab); } catch (err) { /* ignore */ } render(); window.scrollTo(0, 0); });
}
nav.addEventListener("click", (e) => {
  const b = e.target.closest("[data-tab]"); if (!b) return;
  goTab(b.dataset.tab);
});

/* Drag the tab bar's bubble (iOS-style): press a tab, slide along the bar and let go on another to open it.
   The bubble lifts and follows the pointer; the tab under it lights up; on release it springs onto the nearest tab. */
(function tabBubbleDrag() {
  const inner = nav.querySelector(".in");
  const tabs = () => [...inner.querySelectorAll("button[data-tab]")];
  const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
  const LIFT = 1.14; // keep in step with `scale` in nav.tabs.dragging .tabpill (styles.css)
  let drag = null, swallowClick = false;
  inner.addEventListener("pointerdown", (e) => {
    const b = e.target.closest("button[data-tab]");
    if (!b || e.button > 0 || !tabPill || !pillRect) return;
    // Vertical when the tabs are stacked (the desktop sidebar), whatever the bar's own proportions.
    const list = tabs(), f = list[0].getBoundingClientRect(), l = list[list.length - 1].getBoundingClientRect();
    const vertical = Math.abs(l.top - f.top) > Math.abs(l.left - f.left);
    drag = { id: e.pointerId, x0: e.clientX, y0: e.clientY, vertical, moving: false, start: b, hot: b, pos: null };
  });
  inner.addEventListener("pointermove", (e) => {
    if (!drag || e.pointerId !== drag.id) return;
    const d = drag.vertical ? e.clientY - drag.y0 : e.clientX - drag.x0;
    if (!drag.moving) {
      if (Math.abs(d) < 8) return;
      drag.moving = true;
      try { inner.setPointerCapture(e.pointerId); } catch (err) { /* ignore */ }
      tabPill.getAnimations().forEach((a) => a.cancel());
      nav.classList.add("dragging");
      tabPill.style.opacity = "1";
    }
    e.preventDefault();
    const a = inner.getBoundingClientRect(), list = tabs(), rects = list.map((t) => t.getBoundingClientRect());
    const first = rects[0], last = rects[rects.length - 1];
    // The bubble's centre follows the pointer, kept within the bar.
    const w = drag.vertical ? first.width : pillRect.w, h = drag.vertical ? pillRect.h : first.height;
    // Positions are relative to the bar's padding box. The lifted bubble is drawn LIFT times bigger around its centre,
    // so its centre stays far enough from the bar's inner edges for the whole bubble to stay inside.
    const bl = inner.clientLeft, bt = inner.clientTop, inset = 2;
    const half = (len) => (len * LIFT) / 2;
    const pos = drag.vertical
      ? { x: first.left - a.left - bl, y: clamp(e.clientY - a.top - bt, half(h) + inset, inner.clientHeight - half(h) - inset) - h / 2, w, h }
      : { x: clamp(e.clientX - a.left - bl, half(w) + inset, inner.clientWidth - half(w) - inset) - w / 2, y: first.top - a.top - bt, w, h };
    drag.pos = pos;
    Object.assign(tabPill.style, { translate: `${pos.x}px ${pos.y}px`, width: `${w}px`, height: `${h}px` });
    // Nearest tab to the bubble's centre lights up.
    const c = drag.vertical ? a.top + pos.y + h / 2 : a.left + pos.x + w / 2;
    let best = list[0], bd = Infinity;
    list.forEach((t, i) => { const r = rects[i], m = drag.vertical ? r.top + r.height / 2 : r.left + r.width / 2; if (Math.abs(m - c) < bd) { bd = Math.abs(m - c); best = t; } });
    if (best !== drag.hot) {
      drag.hot = best;
      list.forEach((t) => t.classList.toggle("hot", t === best));
      if (navigator.vibrate) try { navigator.vibrate(6); } catch (err) { /* ignore */ }
    }
  });
  const end = (e) => {
    if (!drag || e.pointerId !== drag.id) return;
    const dr = drag; drag = null;
    if (!dr.moving) return; // a plain tap: the click handler opens the tab
    swallowClick = true; setTimeout(() => (swallowClick = false), 400);
    nav.classList.remove("dragging");
    tabs().forEach((t) => t.classList.remove("hot"));
    pillRect = dr.pos; pillSpring = true; // spring from where it was let go
    const tab = e.type === "pointercancel" ? (ui.page ? null : ui.tab) : dr.hot.dataset.tab;
    if (tab && (tab !== ui.tab || ui.page)) goTab(tab); else placeTabPill();
  };
  inner.addEventListener("pointerup", end);
  inner.addEventListener("pointercancel", end);
  // The click that follows a drag must not open the tab the drag started on.
  inner.addEventListener("click", (e) => { if (swallowClick) { swallowClick = false; e.stopPropagation(); e.preventDefault(); } }, true);
})();

document.addEventListener("click", async (e) => {
  const tg = e.target.closest("button,[data-act],input[type=checkbox]"); if (!tg) return;
  const d = tg.dataset;
  if (d.authlang) { const l = d.authlang; ensurePack(l).then(() => { setLangLocal(l); renderAuth(); }, () => toast(t("pack_failed"))); return; }
  if (d.authmode) { authMode = d.authmode; renderAuth(); return; }
  if (!me) return;
  if (d.act === "close") { closeSheet(); pendingMeal = null; return; }
  if (d.act === "settings") { closeSheet(); if (ui.page !== "settings") navigate("push", () => { ui.page = "settings"; render(); window.scrollTo(0, 0); }); return; }
  if (d.act === "settings-back") { navigate("pop", () => { ui.page = null; render(); window.scrollTo(0, 0); }); return; }
  if (d.act === "signout") { try { await api("POST", "/api/auth/logout"); } catch (err) { /* ignore */ } me = null; closeSheet(); renderAuth(); return; }
  if (d.setlang) { setLang(d.setlang); return; }
  if (d.act === "prevweek" || d.act === "nextweek") { ui.weekStart = addDays(ui.weekStart, d.act === "prevweek" ? -7 : 7); ui.selected = key(ui.weekStart) === key(startOfWeek(new Date())) ? todayKey : key(ui.weekStart); updateWeek(true); return; }
  if (d.day) { ui.selected = d.day; updateWeek(false); return; }
  if (d.act === "shoprange") { openShopRange(); return; }
  if (d.act === "addopen") { openItemEditor(null); return; }
  if (d.act === "gotoday") { goToDay(todayKey); return; }
  if (d.act === "pickdate") { const inp = document.getElementById("weekdate"); try { inp.showPicker(); } catch (err) { inp.focus(); inp.click(); } return; }
  if (d.slot) { if (d.slotday) ui.selected = d.slotday; const p = state.plan[ui.selected] || {}; if (p[d.slot] && recipeById(p[d.slot])) openDetail(p[d.slot], d.slot); else { pendingMeal = d.slot; openPicker(d.slot); } return; }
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
  if (d.act === "goweek") { navigate("tab", () => { ui.page = null; ui.tab = "week"; render(); window.scrollTo(0, 0); }); return; }
  if (d.act === "uncheck") {
    // Only the ticks of what this list shows (its recipe items and the hand-added items in its range).
    const shown = new Set(shoppingItems().map((i) => i.key)), was = Object.keys(state.checked).filter((k) => shown.has(k));
    for (const k of was) delete state.checked[k]; render();
    (async () => { try { for (const k of was) await api("PUT", "/api/checks", { key: k, on: false }); } catch (err) { fail(err); } })();
    toast(t("reset_done", was.length), { label: t("undo"), run: async () => {
      for (const k of was) state.checked[k] = true; render();
      try { for (const k of was) await api("PUT", "/api/checks", { key: k, on: true }); } catch (err) { fail(err); }
    } });
    return;
  }
  if (d.edititem !== undefined) { openItemEditor(d.edititem); return; }
  if (d.act === "hidehint") { try { localStorage.setItem("pp_hold_hint", "1"); } catch (err) { /* ignore */ } document.getElementById("holdHint")?.remove(); return; }
  if (d.tile !== undefined) {
    if (Date.now() < press.suppressUntil) return; // the hold already opened the editor
    const on = !state.checked[d.tile]; if (on) state.checked[d.tile] = true; else delete state.checked[d.tile]; render();
    api("PUT", "/api/checks", { key: d.tile, on }).catch(fail); return;
  }
  if (d.check !== undefined) {
    const on = tg.checked; if (on) state.checked[d.check] = true; else delete state.checked[d.check]; render();
    api("PUT", "/api/checks", { key: d.check, on }).catch(fail); return;
  }
  if (d.translate) { openTransform(d.translate, "translate"); return; }
  if (d.ask) { openAsk(d.ask); return; }
  if (d.cook) { openCook(d.cook); return; }
  if (d.stepimgs) { openStepImages(d.stepimgs); return; }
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
/* Camera. Phones open their own camera app from <input capture>; desktop browsers ignore that
   attribute and show a file picker, so there "Take photo" opens a live camera view instead. */
const nativeCapture = matchMedia("(pointer: coarse)").matches;
const liveCamera = !nativeCapture && !!(navigator.mediaDevices && navigator.mediaDevices.getUserMedia) && window.isSecureContext;
if (!nativeCapture && !liveCamera) document.documentElement.classList.add("no-camera");
function takePhoto() {
  return new Promise((resolve) => {
    const wrap = document.createElement("div");
    wrap.className = "camview"; wrap.setAttribute("role", "dialog"); wrap.setAttribute("aria-modal", "true"); wrap.setAttribute("aria-label", t("take_photo"));
    wrap.innerHTML = `<video playsinline muted autoplay></video><p class="camstatus">${esc(t("camera_starting"))}</p>
      <div class="cambar"><button type="button" class="ghost" data-cam="cancel">${esc(t("cancel"))}</button>
      <button type="button" class="shutter" data-cam="shoot" aria-label="${esc(t("take_photo"))}" disabled></button>
      <button type="button" class="ghost" data-cam="flip" hidden>${esc(t("switch_camera"))}</button></div>`;
    document.body.append(wrap);
    const video = wrap.querySelector("video"), status = wrap.querySelector(".camstatus"), shoot = wrap.querySelector('[data-cam="shoot"]'), flip = wrap.querySelector('[data-cam="flip"]');
    let stream = null, devices = [], idx = 0, finished = false;
    const stop = () => { if (stream) stream.getTracks().forEach((tr) => tr.stop()); stream = null; };
    const finish = (blob) => { if (finished) return; finished = true; stop(); wrap.remove(); document.removeEventListener("keydown", onKey, true); resolve(blob); };
    const onKey = (e) => { if (e.key === "Escape") { e.stopPropagation(); finish(null); } else if (e.key === " " || e.key === "Enter") { if (!shoot.disabled) { e.preventDefault(); shoot.click(); } } };
    document.addEventListener("keydown", onKey, true);
    const start = async () => {
      stop(); shoot.disabled = true; status.hidden = false; status.textContent = t("camera_starting");
      try {
        const video_ = devices[idx] ? { deviceId: { exact: devices[idx].deviceId } } : { facingMode: "environment", width: { ideal: 1920 }, height: { ideal: 1440 } };
        stream = await navigator.mediaDevices.getUserMedia({ video: video_, audio: false });
        if (finished) return stop();
        video.srcObject = stream; await video.play().catch(() => {});
        status.hidden = true; shoot.disabled = false; shoot.focus();
        if (!devices.length) { devices = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === "videoinput"); idx = Math.max(0, devices.findIndex((d) => d.deviceId === stream.getVideoTracks()[0].getSettings().deviceId)); }
        flip.hidden = devices.length < 2;
      } catch (err) {
        status.textContent = err && err.name === "NotAllowedError" ? t("camera_denied") : t("camera_none");
      }
    };
    wrap.addEventListener("click", (e) => {
      const b = e.target.closest("[data-cam]"); if (!b) return;
      if (b.dataset.cam === "cancel") finish(null);
      else if (b.dataset.cam === "flip") { idx = (idx + 1) % devices.length; start(); }
      else if (b.dataset.cam === "shoot" && video.videoWidth) {
        const c = document.createElement("canvas"); c.width = video.videoWidth; c.height = video.videoHeight;
        c.getContext("2d").drawImage(video, 0, 0); wrap.classList.add("snap");
        c.toBlob((blob) => finish(blob), "image/jpeg", 0.9);
      }
    });
    start();
  });
}
// Every "Take photo" button is a <label for="…-cam"> over a capture input; on desktop, route it through the live camera
// and hand the result to that same input, so each screen's existing photo handling just works.
document.addEventListener("click", async (e) => {
  const lab = e.target.closest('label[for$="-cam"]'); if (!lab || !liveCamera) return;
  e.preventDefault();
  const inp = document.getElementById(lab.htmlFor); if (!inp) return;
  const blob = await takePhoto(); if (!blob) return;
  const dt = new DataTransfer(); dt.items.add(new File([blob], `photo-${Date.now()}.jpg`, { type: "image/jpeg" }));
  inp.files = dt.files; inp.dispatchEvent(new Event("change", { bubbles: true }));
});

/* Press and hold a shopping tile (or right-click it) to edit, like a phone's context menu. */
const press = { timer: 0, x: 0, y: 0, el: null, suppressUntil: 0 };
function endPress() { clearTimeout(press.timer); if (press.el) press.el.classList.remove("pressing"); press.el = null; }
document.addEventListener("pointerdown", (e) => {
  const tile = e.target.closest(".tile[data-tile]"); if (!tile || e.button > 0) return;
  endPress();
  press.el = tile; press.x = e.clientX; press.y = e.clientY;
  tile.classList.add("pressing");
  press.timer = setTimeout(() => {
    const k = tile.dataset.tile; endPress();
    press.suppressUntil = Date.now() + 700;
    if (navigator.vibrate) navigator.vibrate(12);
    openItemEditor(k);
  }, 480);
});
document.addEventListener("pointermove", (e) => { if (press.el && Math.hypot(e.clientX - press.x, e.clientY - press.y) > 10) endPress(); });
for (const ev of ["pointerup", "pointercancel", "scroll"]) document.addEventListener(ev, endPress, true);
document.addEventListener("contextmenu", (e) => {
  const tile = e.target.closest(".tile[data-tile]"); if (!tile) return;
  e.preventDefault();
  if (Date.now() < press.suppressUntil) return; // Android fires this after the hold already did
  endPress(); press.suppressUntil = Date.now() + 700; openItemEditor(tile.dataset.tile);
});

// toast("Saved") or toast("Removed milk", { label: "Undo", run: () => ... }) — action toasts stay longer.
function toast(msg, action) {
  const el = document.getElementById("toast");
  el.textContent = msg;
  if (action) {
    const b = document.createElement("button"); b.type = "button"; b.textContent = action.label;
    b.addEventListener("click", () => { el.hidden = true; clearTimeout(tt); action.run(); });
    el.append(b);
  }
  el.hidden = false; clearTimeout(tt); tt = setTimeout(() => (el.hidden = true), action ? 5000 : 2200);
}

/* ---------- boot ---------- */
// The account's language: install its pack if this device doesn't have it yet (else keep the current one).
async function useAccountLang(l) {
  if (!packs[l]) { try { await ensurePack(l); } catch (e) { return; } }
  setLangLocal(l);
}
(async function boot() {
  app.innerHTML = `<div class="empty-state" style="padding-top:30vh">${loadingHTML("")}</div>`;
  if (!await initPacks()) { // first start while offline: no pack, so no text but this
    app.innerHTML = `<div class="empty-state" style="padding-top:30vh"><p>Meal Planner needs a connection the first time it opens.</p><button class="primary" onclick="location.reload()">↻</button></div>`;
    return;
  }
  buildCatalog();
  try { me = (await api("GET", "/api/me")).user; await useAccountLang(me.lang); await Promise.all([loadState(), loadPremium()]); render(); }
  catch (e) { me = null; renderAuth(); }
  backgroundUpdate();
})();
})();
