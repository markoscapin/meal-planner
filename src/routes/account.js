import { sql } from "../db.js";
import { config } from "../config.js";
import { HttpError, readJson, str } from "../lib/http.js";
import { hashPassword, verifyPassword, encryptSecret, rateLimiter } from "../lib/security.js";
import { createSession, destroySession, requireUser, clientIp } from "../auth.js";
import { seedExamples, relocalizeExamples, releasePhoto } from "./recipes.js";
import { refreshGravatar } from "../gravatar.js";
import { isLang } from "../packs.js";

const loginLimit = rateLimiter({ windowMs: 15 * 60 * 1000, max: 10 });
const signupLimit = rateLimiter({ windowMs: 60 * 60 * 1000, max: 10 });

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
    const [nu] = await sql`update users set name = ${name}, lang = ${lang} where id = ${u.id} returning *`;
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

  // Claude settings for this user: their own Anthropic API key and preferred model.
  r.put("/api/me/ai", async (ctx) => {
    const u = requireUser(ctx);
    const body = await readJson(ctx.req);
    let model = u.ai_model;
    if (body.model !== undefined) {
      if (!config.models.includes(body.model)) throw new HttpError(400, "invalid_model", "err_invalid_model");
      model = body.model;
    }
    let enc = u.ai_key_enc, last4 = u.ai_key_last4;
    if (body.apiKey !== undefined && body.apiKey !== "") {
      const key = str(body.apiKey, { max: 300, required: true, field: "field_api_key" });
      if (!/^sk-ant-[A-Za-z0-9_\-]{20,}$/.test(key)) throw new HttpError(400, "invalid_key_format", "err_invalid_key_format");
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
    if (!(await verifyPassword(String(body.password || ""), u.password_hash))) throw new HttpError(400, "bad_credentials", "err_wrong_password");
    await sql`delete from users where id = ${u.id}`;
    await destroySession(ctx.req, ctx.res);
    return { ok: true };
  });
}
