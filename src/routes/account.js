import { sql } from "../db.js";
import { config } from "../config.js";
import { HttpError, readJson, str } from "../lib/http.js";
import { hashPassword, verifyPassword, encryptSecret, rateLimiter } from "../lib/security.js";
import { createSession, destroySession, requireUser, clientIp } from "../auth.js";
import { seedExamples, relocalizeExamples, releasePhoto } from "./recipes.js";
import { refreshGravatar } from "../gravatar.js";
import { isLang } from "../packs.js";
import { PROVIDERS, isProvider, providerOf, aiSummary, keyFor, modelsFor } from "../ai/llm.js";
import { listModels, pickModel, probeModels } from "../ai/models.js";

const loginLimit = rateLimiter({ windowMs: 15 * 60 * 1000, max: 10 });
const signupLimit = rateLimiter({ windowMs: 60 * 60 * 1000, max: 10 });
const aiTestLimit = rateLimiter({ windowMs: 60 * 1000, max: 10 });

export function publicUser(u) {
  return {
    id: u.id,
    email: u.email,
    name: u.name,
    lang: u.lang,
    isAdmin: u.is_admin,
    // The picture to show: your own photo, else your Gravatar (if you allow it and have one), else none (initials).
    avatar: {
      photo: u.avatar_photo_id || (u.gravatar && config.gravatar ? u.gravatar_photo_id : null) || null,
      source: u.avatar_photo_id ? "photo" : u.gravatar && config.gravatar && u.gravatar_photo_id ? "gravatar" : null,
      gravatar: !!u.gravatar,
      gravatarAvailable: config.gravatar,
    },
    meals: u.meals || ["breakfast", "lunch", "dinner"],
    ai: aiSummary(u),
  };
}

// The meals the plan shows: any of breakfast, lunch, dinner (at least one), plus "sides" for side dishes.
const MEAL_CHOICES = ["breakfast", "lunch", "dinner", "sides"];
function validMeals(v) {
  if (!Array.isArray(v)) throw new HttpError(400, "invalid", "err_meals_need_one");
  const set = new Set(v.filter((m) => MEAL_CHOICES.includes(m)));
  if (!["breakfast", "lunch", "dinner"].some((m) => set.has(m))) throw new HttpError(400, "invalid", "err_meals_need_one");
  return MEAL_CHOICES.filter((m) => set.has(m));
}

function validEmail(v) {
  const e = str(v, { max: 254, required: true, field: "field_email" }).toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e)) throw new HttpError(400, "invalid_email", "err_invalid_email");
  return e;
}
function validPassword(v) {
  if (typeof v !== "string" || v.length < 8) throw new HttpError(400, "weak_password", "err_weak_password");
  if (v.length > 200) throw new HttpError(400, "invalid", "err_password_too_long");
  return v;
}

export function registerAccountRoutes(r) {
  // Tells the sign-in screen whether to offer "Create account".
  r.get("/api/auth/options", async () => {
    const [{ count }] = await sql`select count(*)::int as count from users`;
    return { signupOpen: config.allowSignup || count === 0, firstUser: count === 0 };
  });

  r.post("/api/auth/register", async (ctx) => {
    if (!signupLimit(clientIp(ctx.req))) throw new HttpError(429, "rate_limited", "err_rate_later");
    const body = await readJson(ctx.req);
    const email = validEmail(body.email);
    const password = validPassword(body.password);
    const name = str(body.name, { max: 80 }) || "";
    const lang = isLang(body.lang) ? body.lang : "en";
    const hash = await hashPassword(password);
    const user = await sql.begin(async (tx) => {
      // Serialise sign-ups so "first user becomes admin" can't race.
      await tx`lock table users in share row exclusive mode`;
      const [{ count }] = await tx`select count(*)::int as count from users`;
      if (count > 0 && !config.allowSignup) throw new HttpError(403, "signup_closed", "err_signup_closed");
      const exists = await tx`select 1 from users where lower(email) = ${email}`;
      if (exists.length) throw new HttpError(409, "email_taken", "err_email_taken");
      const [u] = await tx`insert into users (email, name, password_hash, lang, is_admin) values (${email}, ${name}, ${hash}, ${lang}, ${count === 0}) returning *`;
      await seedExamples(tx, u.id, lang);
      return u;
    });
    await createSession(ctx.req, ctx.res, user.id);
    return { user: publicUser(user) };
  });

  r.post("/api/auth/login", async (ctx) => {
    const body = await readJson(ctx.req);
    const email = validEmail(body.email);
    if (!loginLimit(clientIp(ctx.req) + "|" + email)) throw new HttpError(429, "rate_limited", "err_rate_login");
    const [u] = await sql`select * from users where lower(email) = ${email}`;
    const ok = u && typeof body.password === "string" && (await verifyPassword(body.password, u.password_hash));
    if (!ok) throw new HttpError(401, "bad_credentials", "err_bad_credentials");
    await createSession(ctx.req, ctx.res, u.id);
    return { user: publicUser(u) };
  });

  r.post("/api/auth/logout", async (ctx) => {
    await destroySession(ctx.req, ctx.res);
    return { ok: true };
  });

  r.get("/api/me", async (ctx) => {
    const u = requireUser(ctx);
    refreshGravatar(u); // in the background: the new picture shows from the next load
    return { user: publicUser(u) };
  });

  // Account picture: { photo: id | null } sets or removes your own photo; { gravatar: true | false } allows Gravatar.
  r.put("/api/me/avatar", async (ctx) => {
    const u = requireUser(ctx);
    const body = await readJson(ctx.req);
    let photo = u.avatar_photo_id;
    if ("photo" in body) {
      photo = body.photo == null ? null : String(body.photo);
      if (photo) {
        const rows = await sql`select id from photos where id::text = ${photo} and user_id = ${u.id}`;
        if (!rows.length) throw new HttpError(400, "invalid_photo", "err_unknown_photo");
      }
    }
    const gravatar = typeof body.gravatar === "boolean" ? body.gravatar : u.gravatar;
    let [nu] = await sql`update users set avatar_photo_id = ${photo}, gravatar = ${gravatar} where id = ${u.id} returning *`;
    if (u.avatar_photo_id && u.avatar_photo_id !== photo) await releasePhoto(u.id, u.avatar_photo_id);
    if (gravatar && !u.gravatar) { await refreshGravatar(nu, { force: true }); [nu] = await sql`select * from users where id = ${u.id}`; }
    return { user: publicUser(nu) };
  });

  r.patch("/api/me", async (ctx) => {
    const u = requireUser(ctx);
    const body = await readJson(ctx.req);
    const name = body.name !== undefined ? str(body.name, { max: 80 }) || "" : u.name;
    const lang = isLang(body.lang) ? body.lang : u.lang;
    const meals = body.meals !== undefined ? validMeals(body.meals) : u.meals;
    const [nu] = await sql`update users set name = ${name}, lang = ${lang}, meals = ${meals} where id = ${u.id} returning *`;
    if (lang !== u.lang) await relocalizeExamples(u.id, lang);
    return { user: publicUser(nu) };
  });

  r.put("/api/me/password", async (ctx) => {
    const u = requireUser(ctx);
    const body = await readJson(ctx.req);
    if (!(await verifyPassword(String(body.current || ""), u.password_hash))) throw new HttpError(400, "bad_credentials", "err_wrong_current_password");
    const hash = await hashPassword(validPassword(body.password));
    await sql`update users set password_hash = ${hash} where id = ${u.id}`;
    return { ok: true };
  });

  // AI settings: which provider to use, and for any provider your own API key and preferred model.
  // { provider } switches; apiKey and model apply to `provider` if given, else to the active one.
  r.put("/api/me/ai", async (ctx) => {
    const u = requireUser(ctx);
    const body = await readJson(ctx.req);
    if (body.provider !== undefined && !isProvider(body.provider)) throw new HttpError(400, "invalid_provider", "err_invalid_provider");
    const p = body.provider || providerOf(u), creds = { ...(u.ai_creds || {}) }, c = { ...(creds[p] || {}) };
    let key = null;
    if (body.apiKey !== undefined && body.apiKey !== "") {
      key = str(body.apiKey, { max: 300, required: true, field: "field_api_key" }).trim();
      if (!PROVIDERS[p].validKey(key)) throw new HttpError(400, "invalid_key_format", "err_invalid_key_format", PROVIDERS[p].vendor, PROVIDERS[p].keyHint);
      c.enc = encryptSecret(key);
      c.last4 = key.slice(-4);
    }
    // Models are checked against what the provider offers this key (fetched now if not known yet).
    const { models } = await listModels(p, key || keyFor(u, p));
    if (body.model !== undefined) {
      if (!models.includes(body.model)) throw new HttpError(400, "invalid_model", "err_invalid_model");
      c.model = body.model;
    }
    creds[p] = c;
    const [nu] = await sql`update users set ai_provider = ${p}, ai_creds = ${sql.json(creds)} where id = ${u.id} returning *`;
    return { user: publicUser(nu) };
  });

  // Test the connection to a provider: { provider, apiKey? }. Uses the key typed in Settings (not saved) or else the
  // key the account would use. Asks the provider for its model list, which costs no tokens.
  r.post("/api/me/ai/test", async (ctx) => {
    const u = requireUser(ctx);
    if (!aiTestLimit(u.id)) throw new HttpError(429, "rate_limited", "err_rate_claude");
    const body = await readJson(ctx.req);
    if (body.provider !== undefined && !isProvider(body.provider)) throw new HttpError(400, "invalid_provider", "err_invalid_provider");
    const p = body.provider || providerOf(u);
    let key = typeof body.apiKey === "string" ? body.apiKey.trim() : "";
    if (key && !PROVIDERS[p].validKey(key)) throw new HttpError(400, "invalid_key_format", "err_invalid_key_format", PROVIDERS[p].vendor, PROVIDERS[p].keyHint);
    if (!key) key = keyFor(u, p);
    if (!key) throw new HttpError(400, "ai_not_configured", "test_need_key");
    let models;
    try { models = await probeModels(p, key); }
    catch (e) {
      // A missing model list means the address is wrong or the provider is down, not that a model is missing.
      if (e.code === "ai_model_unavailable") throw new HttpError(502, "ai_unavailable", "err_ai_unavailable");
      throw e;
    }
    return { ok: true, provider: p, models: models.length };
  });

  // The models a provider offers this account, live from the provider when it has a key.
  // ?provider= (default: the active one). { models, live, model }: `model` is the one that would be used.
  r.get("/api/me/ai/models", async (ctx) => {
    const u = requireUser(ctx);
    const q = ctx.url.searchParams.get("provider");
    if (q && !isProvider(q)) throw new HttpError(400, "invalid_provider", "err_invalid_provider");
    const p = q || providerOf(u);
    const { models, live } = await modelsFor(u, p);
    return { provider: p, models, live, model: pickModel(p, models, (u.ai_creds && u.ai_creds[p] || {}).model) };
  });

  // Forget your own key for a provider (the active one unless { provider } says otherwise).
  r.delete("/api/me/ai", async (ctx) => {
    const u = requireUser(ctx);
    const body = await readJson(ctx.req).catch(() => ({}));
    const p = isProvider(body && body.provider) ? body.provider : providerOf(u);
    const creds = { ...(u.ai_creds || {}) };
    if (creds[p]) { const { enc, last4, ...rest } = creds[p]; creds[p] = rest; }
    const [nu] = await sql`update users set ai_creds = ${sql.json(creds)} where id = ${u.id} returning *`;
    return { user: publicUser(nu) };
  });

  r.delete("/api/me", async (ctx) => {
    const u = requireUser(ctx);
    const body = await readJson(ctx.req);
    if (!(await verifyPassword(String(body.password || ""), u.password_hash))) throw new HttpError(400, "bad_credentials", "err_wrong_password");
    await sql`delete from users where id = ${u.id}`;
    await destroySession(ctx.req, ctx.res);
    return { ok: true };
  });
}
