import crypto from "node:crypto";
import { sql } from "../db.js";
import { HttpError, readJson, str, int, strList, isDay } from "../lib/http.js";
import { requireUser } from "../auth.js";
import { EXAMPLES, EXAMPLE_PLAN } from "../seed.js";

export const KINDS = ["pasta", "rice", "soup", "salad", "fish", "meat", "egg", "dessert", "bread", "breakfast", "other"];
const MEALS = ["breakfast", "lunch", "dinner"];
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function recipeOut(r) {
  return {
    id: r.id, name: r.name, kind: r.kind || undefined, time: r.time_min || "", servings: r.servings || "",
    ingredients: r.ingredients || [], steps: r.steps || [], source: r.source || "",
    photo: r.photo_id || undefined, example: r.example || undefined,
  };
}

export function safeUrl(u) {
  try { const x = new URL(String(u || "")); return /^https?:$/.test(x.protocol) ? x.href.slice(0, 2000) : null; } catch { return null; }
}

// Normalises a recipe from the client or from Claude into database columns.
export function cleanRecipeInput(b) {
  return {
    name: str(b.name, { max: 200, required: true, field: "Name" }),
    kind: KINDS.includes(b.kind) ? b.kind : null,
    time_min: int(b.time, { min: 1, max: 10000 }),
    servings: int(b.servings, { min: 1, max: 500 }),
    ingredients: strList(b.ingredients, { maxItems: 150, maxLen: 300 }),
    steps: strList(b.steps, { maxItems: 100, maxLen: 3000 }),
    source: safeUrl(b.source),
  };
}

export async function seedExamples(tx, userId, lang) {
  for (const e of EXAMPLES[lang] || EXAMPLES.en) {
    await tx`insert into recipes (id, user_id, name, time_min, servings, ingredients, steps, example)
             values (${e.id}, ${userId}, ${e.name}, ${e.time}, ${e.servings}, ${tx.json(e.ingredients)}, ${tx.json(e.steps)}, true)`;
  }
  const today = new Date().toISOString().slice(0, 10);
  for (const [meal, id] of Object.entries(EXAMPLE_PLAN)) {
    await tx`insert into plan_entries (user_id, day, meal, recipe_id) values (${userId}, ${today}, ${meal}, ${id})`;
  }
}

// When the language changes, untouched example recipes follow it.
export async function relocalizeExamples(userId, lang) {
  for (const e of EXAMPLES[lang] || []) {
    await sql`update recipes set name = ${e.name}, ingredients = ${sql.json(e.ingredients)}, steps = ${sql.json(e.steps)}
              where user_id = ${userId} and id = ${e.id} and example = true`;
  }
}

async function ownPhoto(userId, photoId) {
  if (!photoId) return null;
  if (!UUID.test(String(photoId))) throw new HttpError(400, "invalid_photo", "Unknown photo.");
  const rows = await sql`select id from photos where id = ${photoId} and user_id = ${userId}`;
  if (!rows.length) throw new HttpError(400, "invalid_photo", "Unknown photo.");
  return photoId;
}

// Deletes a photo once no recipe points at it.
export async function releasePhoto(userId, photoId) {
  if (!photoId) return;
  await sql`delete from photos p where p.id = ${photoId} and p.user_id = ${userId}
            and not exists (select 1 from recipes r where r.photo_id = p.id)`;
}

export async function purgeOrphanPhotos() {
  await sql`delete from photos p where p.created_at < now() - interval '1 day'
            and not exists (select 1 from recipes r where r.photo_id = p.id)`;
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
    const [recipes, plan, checks, smart] = await Promise.all([
      sql`select * from recipes where user_id = ${u.id} order by created_at`,
      sql`select to_char(day, 'YYYY-MM-DD') as day, meal, recipe_id from plan_entries where user_id = ${u.id} and day > now() - interval '120 days'`,
      sql`select item_key from shopping_checks where user_id = ${u.id}`,
      sql`select to_char(week, 'YYYY-MM-DD') as week, sig, groups from smart_lists where user_id = ${u.id} and week > now() - interval '70 days'`,
    ]);
    const planOut = {};
    for (const p of plan) (planOut[p.day] = planOut[p.day] || {})[p.meal] = p.recipe_id;
    const smartOut = {};
    for (const s of smart) smartOut[s.week] = { sig: s.sig, groups: s.groups };
    return {
      recipes: recipes.map(recipeOut),
      plan: planOut,
      checked: Object.fromEntries(checks.map((c) => [c.item_key, true])),
      smart: smartOut,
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
    const [old] = await sql`select photo_id from recipes where user_id = ${u.id} and id = ${ctx.params.id}`;
    if (!old) throw new HttpError(404, "not_found", "That recipe no longer exists.");
    const [row] = await sql`
      update recipes set name = ${data.name}, kind = ${data.kind}, time_min = ${data.time_min}, servings = ${data.servings},
        ingredients = ${sql.json(data.ingredients)}, steps = ${sql.json(data.steps)}, source = ${data.source},
        photo_id = ${photo}, example = false, updated_at = now()
      where user_id = ${u.id} and id = ${ctx.params.id} returning *`;
    if (old.photo_id && old.photo_id !== photo) await releasePhoto(u.id, old.photo_id);
    return { recipe: recipeOut(row) };
  });

  r.delete("/api/recipes/:id", async (ctx) => {
    const u = requireUser(ctx);
    const [old] = await sql`delete from recipes where user_id = ${u.id} and id = ${ctx.params.id} returning photo_id`;
    if (old) await releasePhoto(u.id, old.photo_id);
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
    if (!isDay(day) || !MEALS.includes(meal)) throw new HttpError(400, "invalid", "Unknown day or meal.");
    const body = await readJson(ctx.req);
    const rid = str(body.recipeId, { max: 100, required: true, field: "Recipe" });
    const ok = await sql`select 1 from recipes where user_id = ${u.id} and id = ${rid}`;
    if (!ok.length) throw new HttpError(404, "not_found", "That recipe no longer exists.");
    await sql`insert into plan_entries (user_id, day, meal, recipe_id) values (${u.id}, ${day}, ${meal}, ${rid})
              on conflict (user_id, day, meal) do update set recipe_id = excluded.recipe_id`;
    return { ok: true };
  });

  r.delete("/api/plan/:day/:meal", async (ctx) => {
    const u = requireUser(ctx);
    const { day, meal } = ctx.params;
    if (!isDay(day) || !MEALS.includes(meal)) throw new HttpError(400, "invalid", "Unknown day or meal.");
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
    const key = str(body.key, { max: 400, required: true, field: "Item" });
    if (body.on) await sql`insert into shopping_checks (user_id, item_key) values (${u.id}, ${key}) on conflict do nothing`;
    else await sql`delete from shopping_checks where user_id = ${u.id} and item_key = ${key}`;
    return { ok: true };
  });

  r.post("/api/checks/clear", async (ctx) => {
    const u = requireUser(ctx);
    const body = await readJson(ctx.req);
    const prefix = str(body.prefix, { max: 20, required: true, field: "Week" });
    if (!/^\d{4}-\d{2}-\d{2}\|$/.test(prefix)) throw new HttpError(400, "invalid", "Unknown week.");
    await sql`delete from shopping_checks where user_id = ${u.id} and starts_with(item_key, ${prefix})`;
    return { ok: true };
  });

  r.post("/api/skipped", async (ctx) => {
    const u = requireUser(ctx);
    const body = await readJson(ctx.req);
    const name = str(body.name, { max: 200, required: true, field: "Name" });
    const list = [...(u.skipped || []), name].slice(-150);
    await sql`update users set skipped = ${sql.json(list)} where id = ${u.id}`;
    return { ok: true };
  });
}
