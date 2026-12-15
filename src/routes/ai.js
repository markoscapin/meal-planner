import { sql } from "../db.js";
import { HttpError, readJson, str, isDay } from "../lib/http.js";
import { rateLimiter } from "../lib/security.js";
import { requireUser } from "../auth.js";
import { askJson, resolveAi } from "../ai/llm.js";
import * as P from "../ai/prompts.js";
import { KINDS, safeUrl, releasePhoto, recipeOut } from "./recipes.js";
import { fetchUrl, decodeHtml } from "../import/fetch.js";
import { parseRecipe, pageText, metaImage } from "../import/parse.js";
import { storePhoto } from "./photos.js";
import { liveSession } from "../ai/media.js";
import { premiumStatus, premiumImage, premiumStartVideo, premiumVideoStatus, premiumDownload } from "../premium.js";

const MEALS = ["breakfast", "lunch", "dinner"];
const aiLimit = rateLimiter({ windowMs: 60_000, max: 20 });
const importLimit = rateLimiter({ windowMs: 60_000, max: 15 });
const IMAGE_TYPES = ["image/jpeg", "image/png", "image/webp", "image/gif"];
const BIG = 30 * 1024 * 1024;

const imageLimit = rateLimiter({ windowMs: 60_000, max: 30 });
const VIDEO_GIVE_UP = 20 * 60 * 1000; // a video still not done after this is reported as failed

async function ownRecipe(u, id) {
  const [rec] = await sql`select * from recipes where user_id = ${u.id} and id = ${String(id || "")}`;
  if (!rec) throw new HttpError(404, "not_found", "err_recipe_gone");
  return rec;
}

function limitAi(u) {
  if (!aiLimit(u.id)) throw new HttpError(429, "rate_limited", "err_rate_claude");
}

function images(list) {
  if (!Array.isArray(list)) return [];
  if (list.length > 5) throw new HttpError(400, "too_many_images", "err_too_many_images", 5);
  return list.map((im) => {
    if (!im || !IMAGE_TYPES.includes(im.type) || typeof im.data !== "string" || !/^[A-Za-z0-9+/=]+$/.test(im.data)) {
      throw new HttpError(400, "invalid_image", "err_invalid_image");
    }
    if (im.data.length > 7_000_000) throw new HttpError(413, "too_large", "err_one_photo_too_large");
    return { type: im.type, data: im.data };
  });
}

const arr = (a, max = 150, len = 3000) => (Array.isArray(a) ? a.slice(0, max).map((x) => String(x ?? "").trim().slice(0, len)).filter(Boolean) : []);

// Shapes a recipe from Claude into what the app expects.
function draft(r, extra = {}) {
  if (!r || typeof r !== "object" || !r.name) return null;
  const n = (v, max) => { const x = Math.round(Number(v)); return x > 0 && x <= max ? x : ""; };
  return {
    name: String(r.name).trim().slice(0, 200),
    kind: KINDS.includes(r.kind) ? r.kind : undefined,
    time: n(r.time, 10000),
    servings: n(r.servings, 500),
    ingredients: arr(r.ingredients, 150, 300),
    steps: arr(r.steps, 100, 3000),
    pitch: r.pitch ? String(r.pitch).slice(0, 300) : undefined,
    ...extra,
  };
}

async function loadRecipes(userId) {
  return sql`select id, name, kind, time_min, servings, ingredients, steps from recipes where user_id = ${userId} order by created_at`;
}

// Downloads a recipe's main image and stores it as the user's photo. Best effort.
async function importImage(userId, url) {
  if (!url) return null;
  try {
    const r = await fetchUrl(url, { maxBytes: 8_000_000, accept: "image/avif,image/webp,image/jpeg,image/png,image/*;q=0.8" });
    return await storePhoto(userId, r.body);
  } catch {
    return null;
  }
}

export function registerAiRoutes(r) {
  // Paste a link: read the page's structured recipe (no Claude needed), fall back to Claude.
  r.post("/api/import/url", async (ctx) => {
    const u = requireUser(ctx);
    if (!importLimit(u.id)) throw new HttpError(429, "rate_limited", "err_rate_imports");
    const body = await readJson(ctx.req);
    const url = safeUrl(str(body.url, { max: 2000, required: true, field: "field_link" }));
    if (!url) throw new HttpError(400, "bad_url", "err_not_a_link");
    const page = await fetchUrl(url);
    if (!/html|xml|text\/plain/i.test(page.type)) throw new HttpError(400, "not_a_page", "err_not_a_page");
    const html = decodeHtml(page.body, page.type);
    let rec = parseRecipe(html, page.url);
    let via = "structured";
    if (!rec) {
      try { await resolveAi(u); } catch { throw new HttpError(422, "no_structured_recipe", "err_no_structured"); }
      limitAi(u);
      const out = await askJson(u, P.extractPrompt({ text: pageText(html), url }));
      if (!out || out.error || !out.name) throw new HttpError(422, "no_recipe", "err_no_recipe_page");
      rec = { ...out, image: metaImage(html, page.url) };
      via = "ai";
    }
    const photo = await importImage(u.id, rec.image);
    return { draft: draft(rec, { source: url }), photo, via };
  });

  // Pasted text and/or screenshots.
  r.post("/api/ai/extract", async (ctx) => {
    const u = requireUser(ctx); limitAi(u);
    const body = await readJson(ctx.req, BIG);
    const text = str(body.text, { max: 80000 }) || "";
    const shots = images(body.images);
    if (!text && !shots.length) throw new HttpError(400, "nothing_to_read", "err_paste_first");
    const out = await askJson(u, P.extractPrompt({ text, url: safeUrl(body.url), shots: shots.length > 0 }), { images: shots });
    if (!out || out.error || !out.name) throw new HttpError(422, "no_recipe", "no_recipe_found");
    let image = null;
    if (out.image && Array.isArray(out.image.box) && out.image.box.length === 4 && out.image.box.every((x) => Number.isFinite(Number(x)))) {
      image = { shot: Math.max(0, Math.min(shots.length - 1, parseInt(out.image.shot, 10) || 0)), box: out.image.box.map(Number) };
    }
    return { draft: draft(out, { source: safeUrl(body.url) || "" }), image };
  });

  r.post("/api/ai/transform", async (ctx) => {
    const u = requireUser(ctx); limitAi(u);
    const body = await readJson(ctx.req);
    if (body.mode !== "translate") throw new HttpError(400, "invalid", "err_unknown_action");
    const value = str(body.value, { max: 300, required: true, field: "field_option" });
    const [rec] = await sql`select * from recipes where user_id = ${u.id} and id = ${String(body.recipeId || "")}`;
    if (!rec) throw new HttpError(404, "not_found", "err_recipe_gone");
    const out = draft(await askJson(u, P.transformPrompt(rec, body.mode, value), { maxTokens: 6000 }));
    if (!out || !out.ingredients.length) throw new HttpError(502, "ai_bad_reply", "err_garbled");
    if (!out.kind && rec.kind) out.kind = rec.kind;
    return { draft: out };
  });

  // Ask about a recipe. { recipeId, question, history: [{q, a}] } → { answer, draft? } (draft: a changed recipe).
  r.post("/api/ai/ask", async (ctx) => {
    const u = requireUser(ctx); limitAi(u);
    const body = await readJson(ctx.req);
    const question = str(body.question, { max: 1000, required: true, field: "field_question" });
    const history = (Array.isArray(body.history) ? body.history : []).slice(-6)
      .filter((h) => h && typeof h.q === "string" && typeof h.a === "string").map((h) => ({ q: h.q.slice(0, 1000), a: h.a.slice(0, 3000) }));
    const [rec] = await sql`select * from recipes where user_id = ${u.id} and id = ${String(body.recipeId || "")}`;
    if (!rec) throw new HttpError(404, "not_found", "err_recipe_gone");
    const out = await askJson(u, P.askPrompt({ recipe: rec, question, history, lang: u.lang }), { maxTokens: 6000 });
    const answer = out && typeof out.answer === "string" ? out.answer.trim().slice(0, 4000) : "";
    if (!answer) throw new HttpError(502, "ai_bad_reply", "err_garbled");
    const d = out.recipe ? draft(out.recipe) : null;
    if (d && d.ingredients.length && !d.kind && rec.kind) d.kind = rec.kind;
    return { answer, draft: d && d.ingredients.length ? d : null };
  });

  // What this server's premium subscription includes (step pictures, recipe videos).
  r.get("/api/premium", async (ctx) => { requireUser(ctx); return await premiumStatus({ fresh: ctx.url.searchParams.get("fresh") === "1" }); });

  // A picture for one step (premium): { recipeId, step } → { photo, stepPhotos }. One request per step, so each answers in time.
  r.post("/api/ai/step-image", async (ctx) => {
    const u = requireUser(ctx);
    if (!imageLimit(u.id)) throw new HttpError(429, "rate_limited", "err_rate_claude");
    const body = await readJson(ctx.req);
    const rec = await ownRecipe(u, body.recipeId);
    const i = Number(body.step), steps = rec.steps || [];
    if (!Number.isInteger(i) || i < 0 || i >= steps.length) throw new HttpError(400, "invalid", "err_unknown_action");
    const { buf } = await premiumImage(P.stepImagePrompt(rec, i));
    const photo = await storePhoto(u.id, buf);
    // Re-read: another step may have finished meanwhile. Only keep it if the steps are still the same.
    const [cur] = await sql`select steps, step_photos from recipes where user_id = ${u.id} and id = ${rec.id}`;
    if (!cur || JSON.stringify(cur.steps) !== JSON.stringify(steps)) { await releasePhoto(u.id, photo); throw new HttpError(409, "conflict", "err_recipe_changed"); }
    const list = Array.from({ length: steps.length }, (_, k) => (cur.step_photos || [])[k] || null), old = list[i];
    list[i] = photo;
    const [row] = await sql`update recipes set step_photos = ${sql.json(list)} where user_id = ${u.id} and id = ${rec.id} returning *`;
    if (old) await releasePhoto(u.id, old);
    return { photo, recipe: recipeOut(row) };
  });

  // Recipe video (premium): POST starts one (or returns the one in progress); GET checks on it and stores it when it's ready.
  r.post("/api/ai/video", async (ctx) => {
    const u = requireUser(ctx); limitAi(u);
    const body = await readJson(ctx.req);
    const rec = await ownRecipe(u, body.recipeId);
    if (rec.video && rec.video.status === "pending" && Date.now() - Date.parse(rec.video.at) < VIDEO_GIVE_UP) return { recipe: recipeOut(rec) };
    const job = await premiumStartVideo(P.videoPrompt(rec));
    const [row] = await sql`update recipes set video = ${sql.json({ status: "pending", job, at: new Date().toISOString(), id: rec.video && rec.video.id || null })}
      where user_id = ${u.id} and id = ${rec.id} returning *`;
    return { recipe: recipeOut(row) };
  });
  r.get("/api/ai/video/:id", async (ctx) => {
    const u = requireUser(ctx);
    const rec = await ownRecipe(u, ctx.params.id);
    const v = rec.video;
    if (!v || v.status !== "pending") return { recipe: recipeOut(rec) };
    let next;
    if (Date.now() - Date.parse(v.at) > VIDEO_GIVE_UP) next = { ...v, status: "failed", error: "timeout" };
    else {
      const st = await premiumVideoStatus(v.job);
      if (st.status === "pending") return { recipe: recipeOut(rec) };
      if (st.status === "failed") next = { ...v, status: "failed" };
      else {
        const { buf, mime } = await premiumDownload(st.url);
        const [vid] = await sql`insert into videos (user_id, mime, data) values (${u.id}, ${mime}, ${buf}) returning id`;
        if (v.id) await sql`delete from videos where id = ${v.id} and user_id = ${u.id}`;
        next = { status: "done", id: vid.id, at: v.at };
      }
    }
    const [row] = await sql`update recipes set video = ${sql.json(next)} where user_id = ${u.id} and id = ${rec.id} returning *`;
    return { recipe: recipeOut(row) };
  });

  // Live cooking session: a short-lived key the browser uses to connect to the provider directly.
  r.post("/api/ai/live", async (ctx) => {
    const u = requireUser(ctx); limitAi(u);
    const body = await readJson(ctx.req);
    const rec = await ownRecipe(u, body.recipeId);
    const step = Math.max(0, Math.min((rec.steps || []).length - 1, Number(body.step) || 0));
    return await liveSession(u, P.livePrompt({ recipe: rec, step, lang: u.lang }));
  });

  r.post("/api/ai/autoplan", async (ctx) => {
    const u = requireUser(ctx); limitAi(u);
    const body = await readJson(ctx.req);
    const slots = (Array.isArray(body.slots) ? body.slots : []).slice(0, 21)
      .filter((s) => s && isDay(s.date) && MEALS.includes(s.meal))
      .map((s) => ({ date: s.date, weekday: String(s.weekday || "").slice(0, 3), meal: s.meal }));
    if (!slots.length) throw new HttpError(400, "nothing_to_plan", "err_already_planned");
    const recipes = (await loadRecipes(u.id)).map((x) => ({ id: x.id, name: x.name, time: x.time_min, servings: x.servings, ingredients: (x.ingredients || []).slice(0, 8) }));
    if (!recipes.length) throw new HttpError(400, "no_recipes", "err_no_recipes");
    const ids = new Set(recipes.map((x) => x.id));
    const out = await askJson(u, P.autoplanPrompt({ recipes, slots, already: arr(body.already, 30, 200), notes: str(body.notes, { max: 500 }) || "", lang: u.lang }));
    const plan = (Array.isArray(out && out.plan) ? out.plan : []).filter((x) => x && slots.some((s) => s.date === x.date && s.meal === x.meal) && ids.has(x.id))
      .map((x) => ({ date: x.date, meal: x.meal, id: x.id }));
    if (!plan.length) throw new HttpError(502, "ai_bad_reply", "err_garbled");
    return { plan, note: out.note ? String(out.note).slice(0, 300) : "" };
  });

  r.post("/api/ai/tidy", async (ctx) => {
    const u = requireUser(ctx); limitAi(u);
    const body = await readJson(ctx.req);
    if (!isDay(body.week)) throw new HttpError(400, "invalid", "err_unknown_week");
    const items = (Array.isArray(body.items) ? body.items : []).slice(0, 300).map((i) => ({
      text: String(i.text || "").slice(0, 300), times: Math.max(1, parseInt(i.times, 10) || 1), from: arr(i.from, 20, 200),
    })).filter((i) => i.text);
    if (!items.length) throw new HttpError(400, "nothing_to_tidy", "err_list_empty");
    const out = await askJson(u, P.tidyPrompt({ items, lang: u.lang }), { maxTokens: 6000 });
    const groups = (Array.isArray(out && out.groups) ? out.groups : []).map((g) => ({
      aisle: String((g && g.aisle) || "—").slice(0, 80),
      items: (Array.isArray(g && g.items) ? g.items : []).filter((i) => i && i.text).map((i) => ({ text: String(i.text).slice(0, 300), from: arr(i.from, 20, 200) })),
    })).filter((g) => g.items.length);
    if (!groups.length) throw new HttpError(502, "ai_bad_reply", "err_garbled");
    const sig = str(body.sig, { max: 20000 }) || "";
    await sql`insert into smart_lists (user_id, week, sig, groups) values (${u.id}, ${body.week}, ${sig}, ${sql.json(groups)})
              on conflict (user_id, week) do update set sig = excluded.sig, groups = excluded.groups`;
    return { groups, sig };
  });

  r.post("/api/ai/suggest", async (ctx) => {
    const u = requireUser(ctx); limitAi(u);
    const body = await readJson(ctx.req);
    const have = (await loadRecipes(u.id)).map((x) => x.name).slice(0, 80);
    const out = await askJson(u, P.suggestPrompt({ pref: str(body.pref, { max: 300 }) || "", have, skipped: (u.skipped || []).slice(-60), lang: u.lang }), { maxTokens: 8000 });
    const recipes = (Array.isArray(out && out.recipes) ? out.recipes : []).map((x) => draft(x)).filter((x) => x && x.ingredients.length && x.steps.length);
    if (!recipes.length) throw new HttpError(502, "ai_bad_reply", "err_garbled");
    return { recipes };
  });

  r.post("/api/ai/fridge", async (ctx) => {
    const u = requireUser(ctx); limitAi(u);
    const body = await readJson(ctx.req, BIG);
    const have = str(body.have, { max: 2000 }) || "";
    const shots = images(body.images);
    if (!have && !shots.length) throw new HttpError(400, "nothing_to_read", "err_have_first");
    const rows = await loadRecipes(u.id);
    const ids = new Set(rows.map((x) => x.id));
    const out = await askJson(u, P.fridgePrompt({ have, hasImages: shots.length > 0, recipes: rows.map((x) => ({ id: x.id, name: x.name, ingredients: x.ingredients })), lang: u.lang }), { images: shots, maxTokens: 6000 });
    return {
      seen: shots.length ? arr(out && out.seen, 60, 100) : [],
      matches: (Array.isArray(out && out.matches) ? out.matches : []).filter((m) => m && ids.has(m.id)).slice(0, 4).map((m) => ({ id: m.id, uses: arr(m.uses, 30, 100), missing: arr(m.missing, 30, 100) })),
      ideas: (Array.isArray(out && out.ideas) ? out.ideas : []).map((x) => draft(x)).filter((x) => x && x.ingredients.length).slice(0, 3),
    };
  });
}
