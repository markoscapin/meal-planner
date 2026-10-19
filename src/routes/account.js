import { sql } from "../db.js";
import { config } from "../config.js";
import { HttpError, readJson, str } from "../lib/http.js";
import { hashPassword, verifyPassword, encryptSecret, rateLimiter } from "../lib/security.js";
import { createSession, destroySession, requireUser, clientIp } from "../auth.js";
import { seedExamples, relocalizeExamples } from "./recipes.js";

const LANGS = ["en", "it", "ja"];
const loginLimit = rateLimiter({ windowMs: 15 * 60 * 1000, max: 10 });
const signupLimit = rateLimiter({ windowMs: 60 * 60 * 1000, max: 10 });

export function publicUser(u) {
  return {
    id: u.id,
    email: u.email,
    name: u.name,
    lang: u.lang,
    isAdmin: u.is_admin,
    ai: {
      hasOwnKey: !!u.ai_key_enc,
      last4: u.ai_key_last4 || null,
      model: u.ai_model || config.defaultModel,
      householdKey: !!config.anthropicApiKey,
      ready: !!u.ai_key_enc || !!config.anthropicApiKey,
    },
    models: config.models,
  };
}

function validEmail(v) {
  const e = str(v, { max: 254, required: true, field: "Email" }).toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e)) throw new HttpError(400, "invalid_email", "Enter a valid email address.");
  return e;
}
function validPassword(v) {
  if (typeof v !== "string" || v.length < 8) throw new HttpError(400, "weak_password", "Use at least 8 characters for the password.");
  if (v.length > 200) throw new HttpError(400, "invalid", "Password is too long.");
  return v;
}

export function registerAccountRoutes(r) {
  // Tells the sign-in screen whether to offer "Create account".
  r.get("/api/auth/options", async () => {
    const [{ count }] = await sql`select count(*)::int as count from users`;
    return { signupOpen: config.allowSignup || count === 0, firstUser: count === 0 };
  });

  r.post("/api/auth/register", async (ctx) => {
    if (!signupLimit(clientIp(ctx.req))) throw new HttpError(429, "rate_limited", "Too many attempts. Try again later.");
    const body = await readJson(ctx.req);
    const email = validEmail(body.email);
    const password = validPassword(body.password);
    const name = str(body.name, { max: 80 }) || "";
    const lang = LANGS.includes(body.lang) ? body.lang : "en";
    const hash = await hashPassword(password);
    const user = await sql.begin(async (tx) => {
      // Serialise sign-ups so "first user becomes admin" can't race.
      await tx`lock table users in share row exclusive mode`;
      const [{ count }] = await tx`select count(*)::int as count from users`;
      if (count > 0 && !config.allowSignup) throw new HttpError(403, "signup_closed", "Sign-up is closed on this server. Ask the owner to create your account.");
      const exists = await tx`select 1 from users where lower(email) = ${email}`;
      if (exists.length) throw new HttpError(409, "email_taken", "An account with this email already exists.");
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
    if (!loginLimit(clientIp(ctx.req) + "|" + email)) throw new HttpError(429, "rate_limited", "Too many attempts. Wait 15 minutes and try again.");
    const [u] = await sql`select * from users where lower(email) = ${email}`;
    const ok = u && typeof body.password === "string" && (await verifyPassword(body.password, u.password_hash));
    if (!ok) throw new HttpError(401, "bad_credentials", "Email or password is wrong.");
    await createSession(ctx.req, ctx.res, u.id);
    return { user: publicUser(u) };
  });

  r.post("/api/auth/logout", async (ctx) => {
    await destroySession(ctx.req, ctx.res);
    return { ok: true };
  });

  r.get("/api/me", async (ctx) => ({ user: publicUser(requireUser(ctx)) }));

  r.patch("/api/me", async (ctx) => {
    const u = requireUser(ctx);
    const body = await readJson(ctx.req);
    const name = body.name !== undefined ? str(body.name, { max: 80 }) || "" : u.name;
    const lang = LANGS.includes(body.lang) ? body.lang : u.lang;
    const [nu] = await sql`update users set name = ${name}, lang = ${lang} where id = ${u.id} returning *`;
    if (lang !== u.lang) await relocalizeExamples(u.id, lang);
    return { user: publicUser(nu) };
  });

  r.put("/api/me/password", async (ctx) => {
    const u = requireUser(ctx);
    const body = await readJson(ctx.req);
    if (!(await verifyPassword(String(body.current || ""), u.password_hash))) throw new HttpError(400, "bad_credentials", "Current password is wrong.");
    const hash = await hashPassword(validPassword(body.password));
    await sql`update users set password_hash = ${hash} where id = ${u.id}`;
    return { ok: true };
  });

  // Claude settings for this user: their own Anthropic API key and preferred model.
  r.put("/api/me/ai", async (ctx) => {
    const u = requireUser(ctx);
    const body = await readJson(ctx.req);
    let model = u.ai_model;
    if (body.model !== undefined) {
      if (!config.models.includes(body.model)) throw new HttpError(400, "invalid_model", "Pick one of the listed models.");
      model = body.model;
    }
    let enc = u.ai_key_enc, last4 = u.ai_key_last4;
    if (body.apiKey !== undefined && body.apiKey !== "") {
      const key = str(body.apiKey, { max: 300, required: true, field: "API key" });
      if (!/^sk-ant-[A-Za-z0-9_\-]{20,}$/.test(key)) throw new HttpError(400, "invalid_key_format", "That doesn't look like an Anthropic API key (it starts with sk-ant-).");
      enc = encryptSecret(key);
      last4 = key.slice(-4);
    }
    const [nu] = await sql`update users set ai_key_enc = ${enc}, ai_key_last4 = ${last4}, ai_model = ${model} where id = ${u.id} returning *`;
    return { user: publicUser(nu) };
  });

  r.delete("/api/me/ai", async (ctx) => {
    const u = requireUser(ctx);
    const [nu] = await sql`update users set ai_key_enc = null, ai_key_last4 = null where id = ${u.id} returning *`;
    return { user: publicUser(nu) };
  });

  r.delete("/api/me", async (ctx) => {
    const u = requireUser(ctx);
    const body = await readJson(ctx.req);
    if (!(await verifyPassword(String(body.password || ""), u.password_hash))) throw new HttpError(400, "bad_credentials", "Password is wrong.");
    await sql`delete from users where id = ${u.id}`;
    await destroySession(ctx.req, ctx.res);
    return { ok: true };
  });
}
