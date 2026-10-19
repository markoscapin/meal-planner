import { sql } from "./db.js";
import { config } from "./config.js";
import { HttpError, parseCookies, cookie } from "./lib/http.js";
import { randomToken, sha256 } from "./lib/security.js";

export const SESSION_COOKIE = "pp_session";

export function isHttps(req) {
  if (req.socket.encrypted) return true;
  return config.trustProxy && String(req.headers["x-forwarded-proto"] || "").split(",")[0].trim() === "https";
}

export function clientIp(req) {
  if (config.trustProxy && req.headers["x-forwarded-for"]) return String(req.headers["x-forwarded-for"]).split(",")[0].trim();
  return req.socket.remoteAddress || "unknown";
}

function secureCookie(req) {
  if (config.cookieSecure === "auto") return isHttps(req);
  return config.cookieSecure === "true";
}

export async function createSession(req, res, userId) {
  const token = randomToken();
  const maxAge = config.sessionDays * 86400;
  await sql`insert into sessions (token_hash, user_id, expires_at) values (${sha256(token)}, ${userId}, now() + ${maxAge + " seconds"}::interval)`;
  res.setHeader("set-cookie", cookie(SESSION_COOKIE, token, { maxAge, secure: secureCookie(req) }));
}

export async function destroySession(req, res) {
  const token = parseCookies(req)[SESSION_COOKIE];
  if (token) await sql`delete from sessions where token_hash = ${sha256(token)}`;
  res.setHeader("set-cookie", cookie(SESSION_COOKIE, "", { maxAge: 0, secure: secureCookie(req) }));
}

// Returns the signed-in user row, or null.
export async function currentUser(req) {
  const token = parseCookies(req)[SESSION_COOKIE];
  if (!token) return null;
  const rows = await sql`
    select u.* from sessions s join users u on u.id = s.user_id
    where s.token_hash = ${sha256(token)} and s.expires_at > now()`;
  return rows[0] || null;
}

export function requireUser(ctx) {
  if (!ctx.user) throw new HttpError(401, "signed_out", "Please sign in.");
  return ctx.user;
}

export async function purgeExpiredSessions() {
  await sql`delete from sessions where expires_at < now()`;
}
