import http from "node:http";
import { readFile, stat } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { config, assertConfig } from "./config.js";
import { sql, migrate } from "./db.js";
import { Router, HttpError, send } from "./lib/http.js";
import { currentUser, purgeExpiredSessions } from "./auth.js";
import { registerAccountRoutes } from "./routes/account.js";
import { registerRecipeRoutes, purgeOrphanPhotos } from "./routes/recipes.js";
import { registerPhotoRoutes } from "./routes/photos.js";
import { registerAiRoutes } from "./routes/ai.js";

const PUBLIC_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "public");
const MIME = {
  ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml", ".png": "image/png", ".ico": "image/x-icon", ".webmanifest": "application/manifest+json", ".json": "application/json", ".txt": "text/plain; charset=utf-8",
};
// The live cooking session connects the browser straight to OpenAI's Realtime API (WebRTC signalling over HTTPS).
const LIVE_ORIGIN = (() => { try { return new URL(config.ai.openai.baseUrl).origin; } catch { return ""; } })();
const SECURITY_HEADERS = {
  "content-security-policy": `default-src 'self'; img-src 'self' blob: data:; style-src 'self' 'unsafe-inline'; script-src 'self'; connect-src 'self' ${LIVE_ORIGIN}; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'`,
  "x-content-type-options": "nosniff",
  "referrer-policy": "same-origin",
  "x-frame-options": "DENY",
  "permissions-policy": "camera=(self), geolocation=(), microphone=(self)",
};

export function buildRouter() {
  const r = new Router();
  r.get("/api/health", async () => { await sql`select 1`; return { ok: true }; });
  registerAccountRoutes(r);
  registerRecipeRoutes(r);
  registerPhotoRoutes(r);
  registerAiRoutes(r);
  return r;
}

async function serveStatic(req, res, pathname) {
  let rel;
  try { rel = decodeURIComponent(pathname); } catch { return send(res, 400, { error: { code: "bad_path" } }); }
  if (rel === "/" || !path.extname(rel)) rel = "/index.html"; // single-page app
  const file = path.normalize(path.join(PUBLIC_DIR, rel));
  if (!file.startsWith(PUBLIC_DIR + path.sep)) return send(res, 404, { error: { code: "not_found" } });
  try {
    const st = await stat(file);
    if (!st.isFile()) throw new Error();
    const ext = path.extname(file);
    // Always revalidate (cheap 304s via ETag), so an update never pairs new HTML with old CSS/JS.
    const etag = `W/"${st.size.toString(36)}-${Math.floor(st.mtimeMs).toString(36)}"`;
    const headers = { ...SECURITY_HEADERS, "content-type": MIME[ext] || "application/octet-stream", "cache-control": "no-cache", etag };
    if (req.headers["if-none-match"] === etag) { res.writeHead(304, headers); return res.end(); }
    const body = await readFile(file);
    res.writeHead(200, headers);
    res.end(req.method === "HEAD" ? undefined : body);
  } catch {
    send(res, 404, { error: { code: "not_found", message: "Not found." } });
  }
}

export function createServer() {
  const router = buildRouter();
  return http.createServer(async (req, res) => {
    const url = new URL(req.url, "http://local");
    try {
      if (!url.pathname.startsWith("/api/")) {
        if (req.method !== "GET" && req.method !== "HEAD") throw new HttpError(405, "method_not_allowed", "err_method");
        return await serveStatic(req, res, url.pathname);
      }
      // CSRF protection: state-changing API calls must come from this app's own scripts.
      if (!["GET", "HEAD", "OPTIONS"].includes(req.method)) {
        if (req.headers["x-requested-with"] !== "meal-planner") throw new HttpError(403, "csrf", "err_blocked");
        const origin = req.headers.origin;
        if (origin) {
          const host = config.trustProxy && req.headers["x-forwarded-host"] ? req.headers["x-forwarded-host"] : req.headers.host;
          if (new URL(origin).host !== host) throw new HttpError(403, "csrf", "err_blocked");
        }
      }
      const m = router.match(req.method, url.pathname);
      if (!m) throw new HttpError(404, "not_found", "err_not_found");
      if (m.notAllowed) throw new HttpError(405, "method_not_allowed", "err_method");
      const ctx = { req, res, url, params: m.params, user: await currentUser(req) };
      const out = await m.handler(ctx);
      if (!res.headersSent) send(res, 200, out ?? { ok: true }, { "x-content-type-options": "nosniff" });
    } catch (err) {
      if (res.headersSent) { res.destroy(); return; }
      if (err instanceof HttpError) return send(res, err.status, { error: { code: err.code, key: err.key || undefined, params: err.params.length ? err.params : undefined, message: err.message } });
      console.error("[error]", req.method, url.pathname, err);
      send(res, 500, { error: { code: "server_error", message: "Something went wrong on the server." } });
    }
  });
}

async function main() {
  assertConfig();
  await migrate();
  const server = createServer();
  server.listen(config.port, () => console.log(`[meal-planner] listening on http://0.0.0.0:${config.port}`));
  const housekeeping = () => Promise.all([purgeExpiredSessions(), purgeOrphanPhotos()]).catch((e) => console.error("[housekeeping]", e.message));
  housekeeping();
  setInterval(housekeeping, 6 * 3600 * 1000).unref();
  const stop = () => server.close(() => sql.end().then(() => process.exit(0)));
  process.on("SIGTERM", stop);
  process.on("SIGINT", stop);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  main().catch((e) => { console.error(e.message || e); process.exit(1); });
}
