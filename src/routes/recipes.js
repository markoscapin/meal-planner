import crypto from "node:crypto";
import { sql } from "../db.js";
import { HttpError, readJson, str, int, strList, isDay } from "../lib/http.js";
import { requireUser } from "../auth.js";
import { examplesFor } from "../packs.js";

export const KINDS = ["pasta", "rice", "soup", "salad", "fish", "meat", "egg", "dessert", "bread", "breakfast", "other"];
// Plan slots. The side-dish slots are shown only to accounts that turn side dishes on.
const MEALS = ["breakfast", "lunch", "lunch_side", "dinner", "dinner_side"];
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function recipeOut(r) {
  return {
    id: r.id, name: r.name, kind: r.kind || undefined, time: r.time_min || "", servings: r.servings || "",
    ingredients: r.ingredients || [], steps: r.steps || [], source: r.source || "",
    photo: r.photo_id || undefined, example: r.example || undefined,
    stepPhotos: Array.isArray(r.step_photos) && r.step_photos.some(Boolean) ? r.step_photos : undefined,
    video: r.video ? { status: r.video.status, id: r.video.id || undefined } : undefined,
  };
}

export function safeUrl(u) {
  try { const x = new URL(String(u || "")); return /^https?:$/.test(x.protocol) ? x.href.slice(0, 2000) : null; } catch { return null; }
}

// Normalises a recipe from the client or from Claude into database columns.
export function cleanRecipeInput(b) {
  return {
    name: str(b.name, { max: 200, required: true, field: "field_name" }),
    kind: KINDS.includes(b.kind) ? b.kind : null,
    time_min: int(b.time, { min: 1, max: 10000 }),
    servings: int(b.servings, { min: 1, max: 500 }),
    ingredients: strList(b.ingredients, { maxItems: 150, maxLen: 300 }),
    steps: strList(b.steps, { maxItems: 100, maxLen: 3000 }),
    source: safeUrl(b.source),
  };
}

export async function seedExamples(tx, userId, lang) {
  const ex = examplesFor(lang);
  for (const e of ex.recipes) {
    await tx`insert into recipes (id, user_id, name, time_min, servings, ingredients, steps, example)
             values (${e.id}, ${userId}, ${e.name}, ${e.time}, ${e.servings}, ${tx.json(e.ingredients)}, ${tx.json(e.steps)}, true)`;
  }
  const today = new Date().toISOString().slice(0, 10);
  for (const [meal, id] of Object.entries(ex.plan || {})) {
    await tx`insert into plan_entries (user_id, day, meal, recipe_id) values (${userId}, ${today}, ${meal}, ${id})`;
  }
}

// When the language changes, untouched example recipes follow it.
export async function relocalizeExamples(userId, lang) {
  const ex = examplesFor(lang, { fallback: false });
  for (const e of ex.recipes) {
    await sql`update recipes set name = ${e.name}, ingredients = ${sql.json(e.ingredients)}, steps = ${sql.json(e.steps)}
              where user_id = ${userId} and id = ${e.id} and example = true`;
  }
}

async function ownPhoto(userId, photoId) {
  if (!photoId) return null;
  if (!UUID.test(String(photoId))) throw new HttpError(400, "invalid_photo", "err_unknown_photo");
  const rows = await sql`select id from photos where id = ${photoId} and user_id = ${userId}`;
  if (!rows.length) throw new HttpError(400, "invalid_photo", "err_unknown_photo");
  return photoId;
}

// Deletes a photo once no recipe, shopping item or account picture points at it.
export async function releasePhoto(userId, photoId) {
  if (!photoId) return;
  await sql`delete from photos p where p.id = ${photoId} and p.user_id = ${userId}
            and not exists (select 1 from recipes r where r.photo_id = p.id or r.step_photos ? p.id::text)
            and not exists (select 1 from shopping_photos sp where sp.photo_id = p.id)
            and not exists (select 1 from users u where u.avatar_photo_id = p.id or u.gravatar_photo_id = p.id)`;
}

export async function purgeOrphanPhotos() {
  await sql`delete from videos v where v.created_at < now() - interval '1 day'
            and not exists (select 1 from recipes r where r.video->>'id' = v.id::text)`;
  await sql`delete from photos p where p.created_at < now() - interval '1 day'
            and not exists (select 1 from recipes r where r.photo_id = p.id or r.step_photos ? p.id::text)
            and not exists (select 1 from shopping_photos sp where sp.photo_id = p.id)
            and not exists (select 1 from users u where u.avatar_photo_id = p.id or u.gravatar_photo_id = p.id)`;
}

export async function createRecipe(userId, data, photoId) {
  const id = "r" + crypto.randomBytes(6).toString("hex");
  const [row] = await sql`
    insert into recipes (id, user_id, name, kind, time_min, servings, ingredients, steps, source, photo_id)
    values (${id}, ${userId}, ${data.name}, ${data.kind}, ${data.time_min}, ${data.servings},
            ${sql.json(data.ingredients)}, ${sql.json(data.steps)}, ${data.source}, ${photoId})
    returning *`;
  return row;
}

export function registerRecipeRoutes(r) {
  // Everything the app needs on start-up, in one request.
  r.get("/api/state", async (ctx) => {
    const u = requireUser(ctx);
    const [recipes, plan, checks, smart, extras, overrides, itemPhotos] = await Promise.all([
      sql`select * from recipes where user_id = ${u.id} order by created_at`,
      sql`select to_char(day, 'YYYY-MM-DD') as day, meal, recipe_id from plan_entries where user_id = ${u.id} and day > now() - interval '120 days'`,
      sql`select item_key from shopping_checks where user_id = ${u.id}`,
      sql`select to_char(week, 'YYYY-MM-DD') as week, sig, groups from smart_lists where user_id = ${u.id} and week > now() - interval '70 days'`,
      sql`select id, to_char(week, 'YYYY-MM-DD') as week, text from shopping_extras where user_id = ${u.id} and week > now() - interval '70 days' order by created_at`,
      sql`select item_key, text, hidden from shopping_overrides where user_id = ${u.id}`,
      sql`select name_key, photo_id from shopping_photos where user_id = ${u.id}`,
    ]);
    const extrasOut = {};
    for (const x of extras) (extrasOut[x.week] = extrasOut[x.week] || []).push({ id: x.id, text: x.text });
    const planOut = {};
    for (const p of plan) (planOut[p.day] = planOut[p.day] || {})[p.meal] = p.recipe_id;
    const smartOut = {};
    for (const s of smart) smartOut[s.week] = { sig: s.sig, groups: s.groups };
    return {
      recipes: recipes.map(recipeOut),
      plan: planOut,
      checked: Object.fromEntries(checks.map((c) => [c.item_key, true])),
      smart: smartOut,
      extras: extrasOut,
      overrides: Object.fromEntries(overrides.map((o) => [o.item_key, { text: o.text, hidden: o.hidden }])),
      itemPhotos: Object.fromEntries(itemPhotos.map((p) => [p.name_key, p.photo_id])),
      skipped: u.skipped || [],
    };
  });

  r.post("/api/recipes", async (ctx) => {
    const u = requireUser(ctx);
    const body = await readJson(ctx.req);
    const data = cleanRecipeInput(body);
    const photo = await ownPhoto(u.id, body.photo);
    const row = await createRecipe(u.id, data, photo);
    if (isDay(body.planDay) && MEALS.includes(body.planMeal)) {
      await sql`insert into plan_entries (user_id, day, meal, recipe_id) values (${u.id}, ${body.planDay}, ${body.planMeal}, ${row.id})
                on conflict (user_id, day, meal) do update set recipe_id = excluded.recipe_id`;
    }
    return { recipe: recipeOut(row) };
  });

  r.put("/api/recipes/:id", async (ctx) => {
    const u = requireUser(ctx);
    const body = await readJson(ctx.req);
    const data = cleanRecipeInput(body);
    const photo = await ownPhoto(u.id, body.photo);
    const [old] = await sql`select photo_id, steps, step_photos from recipes where user_id = ${u.id} and id = ${ctx.params.id}`;
    if (!old) throw new HttpError(404, "not_found", "err_recipe_gone");
    // Step pictures belong to the steps they were made for: new steps, no pictures.
    const stepsChanged = JSON.stringify(old.steps || []) !== JSON.stringify(data.steps);
    const [row] = await sql`
      update recipes set name = ${data.name}, kind = ${data.kind}, time_min = ${data.time_min}, servings = ${data.servings},
        ingredients = ${sql.json(data.ingredients)}, steps = ${sql.json(data.steps)}, source = ${data.source},
        photo_id = ${photo}, example = false, updated_at = now()${stepsChanged ? sql`, step_photos = '[]'::jsonb` : sql``}
      where user_id = ${u.id} and id = ${ctx.params.id} returning *`;
    if (old.photo_id && old.photo_id !== photo) await releasePhoto(u.id, old.photo_id);
    if (stepsChanged) for (const id of old.step_photos || []) await releasePhoto(u.id, id);
    return { recipe: recipeOut(row) };
  });

  r.delete("/api/recipes/:id", async (ctx) => {
    const u = requireUser(ctx);
    const [old] = await sql`delete from recipes where user_id = ${u.id} and id = ${ctx.params.id} returning photo_id, step_photos, video`;
    if (old) {
      await releasePhoto(u.id, old.photo_id);
      for (const id of old.step_photos || []) await releasePhoto(u.id, id);
      if (old.video && old.video.id) await sql`delete from videos where id = ${old.video.id} and user_id = ${u.id}`;
    }
    return { ok: true };
  });

  r.post("/api/recipes/clear-examples", async (ctx) => {
    const u = requireUser(ctx);
    await sql`delete from recipes where user_id = ${u.id} and example = true`;
    return { ok: true };
  });

  // Week plan
  r.put("/api/plan/:day/:meal", async (ctx) => {
    const u = requireUser(ctx);
    const { day, meal } = ctx.params;
    if (!isDay(day) || !MEALS.includes(meal)) throw new HttpError(400, "invalid", "err_unknown_slot");
    const body = await readJson(ctx.req);
    const rid = str(body.recipeId, { max: 100, required: true, field: "field_recipe" });
    const ok = await sql`select 1 from recipes where user_id = ${u.id} and id = ${rid}`;
    if (!ok.length) throw new HttpError(404, "not_found", "err_recipe_gone");
    await sql`insert into plan_entries (user_id, day, meal, recipe_id) values (${u.id}, ${day}, ${meal}, ${rid})
              on conflict (user_id, day, meal) do update set recipe_id = excluded.recipe_id`;
    return { ok: true };
  });

  r.delete("/api/plan/:day/:meal", async (ctx) => {
    const u = requireUser(ctx);
    const { day, meal } = ctx.params;
    if (!isDay(day) || !MEALS.includes(meal)) throw new HttpError(400, "invalid", "err_unknown_slot");
    await sql`delete from plan_entries where user_id = ${u.id} and day = ${day} and meal = ${meal}`;
    return { ok: true };
  });

  // Several slots at once (used by Auto-plan).
  r.post("/api/plan/bulk", async (ctx) => {
    const u = requireUser(ctx);
    const body = await readJson(ctx.req);
    const entries = Array.isArray(body.entries) ? body.entries.slice(0, 50) : [];
    await sql.begin(async (tx) => {
      for (const e of entries) {
        if (!isDay(e.day) || !MEALS.includes(e.meal) || typeof e.recipeId !== "string") continue;
        const ok = await tx`select 1 from recipes where user_id = ${u.id} and id = ${e.recipeId}`;
        if (!ok.length) continue;
        await tx`insert into plan_entries (user_id, day, meal, recipe_id) values (${u.id}, ${e.day}, ${e.meal}, ${e.recipeId})
                 on conflict (user_id, day, meal) do update set recipe_id = excluded.recipe_id`;
      }
    });
    return { ok: true };
  });

  // Shopping list ticks
  r.put("/api/checks", async (ctx) => {
    const u = requireUser(ctx);
    const body = await readJson(ctx.req);
    const key = str(body.key, { max: 400, required: true, field: "field_item" });
    if (body.on) await sql`insert into shopping_checks (user_id, item_key) values (${u.id}, ${key}) on conflict do nothing`;
    else await sql`delete from shopping_checks where user_id = ${u.id} and item_key = ${key}`;
    return { ok: true };
  });

  // Items added by hand to a week's shopping list.
  r.post("/api/shop/extras", async (ctx) => {
    const u = requireUser(ctx);
    const body = await readJson(ctx.req);
    if (!isDay(body.week)) throw new HttpError(400, "invalid", "err_unknown_week");
    const text = str(body.text, { max: 200, required: true, field: "field_item" });
    const [{ count }] = await sql`select count(*)::int as count from shopping_extras where user_id = ${u.id} and week = ${body.week}`;
    if (count >= 300) throw new HttpError(400, "too_many", "err_list_full");
    const [row] = await sql`insert into shopping_extras (user_id, week, text) values (${u.id}, ${body.week}, ${text}) returning id`;
    return { id: row.id };
  });
  r.patch("/api/shop/extras/:id", async (ctx) => {
    const u = requireUser(ctx);
    const body = await readJson(ctx.req);
    const text = str(body.text, { max: 200, required: true, field: "field_item" });
    const rows = await sql`update shopping_extras set text = ${text} where user_id = ${u.id} and id::text = ${ctx.params.id} returning id`;
    if (!rows.length) throw new HttpError(404, "not_found", "err_item_gone");
    return { ok: true };
  });
  r.delete("/api/shop/extras/:id", async (ctx) => {
    const u = requireUser(ctx);
    await sql`delete from shopping_extras where user_id = ${u.id} and id::text = ${ctx.params.id}`;
    await sql`delete from shopping_checks where user_id = ${u.id} and item_key like ${"%|x|" + ctx.params.id}`;
    return { ok: true };
  });

  // Edit or remove an item that comes from a planned recipe. text null + hidden false = back to original.
  r.put("/api/shop/overrides", async (ctx) => {
    const u = requireUser(ctx);
    const body = await readJson(ctx.req);
    const key = str(body.key, { max: 400, required: true, field: "field_item" });
    const text = str(body.text, { max: 200 }) || null;
    const hidden = body.hidden === true;
    if (!text && !hidden) await sql`delete from shopping_overrides where user_id = ${u.id} and item_key = ${key}`;
    else await sql`insert into shopping_overrides (user_id, item_key, text, hidden) values (${u.id}, ${key}, ${text}, ${hidden})
      on conflict (user_id, item_key) do update set text = excluded.text, hidden = excluded.hidden`;
    return { ok: true };
  });

  // Photo for an item name, e.g. your usual brand of milk. photo null removes it.
  r.put("/api/shop/photos", async (ctx) => {
    const u = requireUser(ctx);
    const body = await readJson(ctx.req);
    const name = (str(body.name, { max: 160, required: true, field: "field_item" }) || "").trim().toLowerCase();
    if (body.photo == null) {
      await sql`delete from shopping_photos where user_id = ${u.id} and name_key = ${name}`;
      return { ok: true };
    }
    const photo = String(body.photo);
    const [own] = await sql`select 1 from photos where user_id = ${u.id} and id::text = ${photo}`;
    if (!own) throw new HttpError(400, "invalid", "err_unknown_photo");
    await sql`insert into shopping_photos (user_id, name_key, photo_id) values (${u.id}, ${name}, ${photo})
      on conflict (user_id, name_key) do update set photo_id = excluded.photo_id`;
    return { ok: true };
  });

  r.post("/api/checks/clear", async (ctx) => {
    const u = requireUser(ctx);
    const body = await readJson(ctx.req);
    const prefix = str(body.prefix, { max: 20, required: true, field: "field_week" });
    if (!/^\d{4}-\d{2}-\d{2}\|$/.test(prefix)) throw new HttpError(400, "invalid", "err_unknown_week");
    await sql`delete from shopping_checks where user_id = ${u.id} and starts_with(item_key, ${prefix})`;
    return { ok: true };
  });

  r.post("/api/skipped", async (ctx) => {
    const u = requireUser(ctx);
    const body = await readJson(ctx.req);
    const name = str(body.name, { max: 200, required: true, field: "field_name" });
    const list = [...(u.skipped || []), name].slice(-150);
    await sql`update users set skipped = ${sql.json(list)} where id = ${u.id}`;
    return { ok: true };
  });
}
