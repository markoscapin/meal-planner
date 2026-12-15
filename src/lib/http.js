import { packText } from "../packs.js";
// Small HTTP toolkit on top of node:http: routing, JSON bodies, cookies and errors.
// An error for the client. `key` names a string in the language packs (public/catalog/<lang>/strings.json) and
// `params` fill its {0}, {1}…; a param starting with "@" is itself a string key ("@field_name"). The app shows the
// text in the user's language; `message` is the English text, for logs and API clients.
export class HttpError extends Error {
  constructor(status, code, key, ...params) {
    super(key ? packText("en", key, params) : code);
    this.status = status;
    this.code = code;
    this.key = key || null;
    this.params = params.map(String);
  }
}

export function send(res, status, body, headers = {}) {
  const isBuf = Buffer.isBuffer(body);
  const payload = isBuf ? body : body === undefined ? "" : JSON.stringify(body);
  res.writeHead(status, {
    "content-type": isBuf ? headers["content-type"] || "application/octet-stream" : "application/json; charset=utf-8",
    "cache-control": "no-store",
    ...headers,
  });
  res.end(payload);
}

export async function readBody(req, limitBytes) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limitBytes) throw new HttpError(413, "too_large", "err_body_too_large");
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

export async function readJson(req, limitBytes = 1_000_000) {
  const type = req.headers["content-type"] || "";
  if (!type.startsWith("application/json")) throw new HttpError(415, "json_required", "err_json_required");
  const buf = await readBody(req, limitBytes);
  if (!buf.length) return {};
  try {
    const v = JSON.parse(buf.toString("utf8"));
    if (!v || typeof v !== "object" || Array.isArray(v)) throw new Error();
    return v;
  } catch {
    throw new HttpError(400, "bad_json", "err_bad_json");
  }
}

export function parseCookies(req) {
  const out = {};
  for (const part of (req.headers.cookie || "").split(";")) {
    const i = part.indexOf("=");
    if (i < 0) continue;
    out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}

export function cookie(name, value, { maxAge, secure }) {
  const parts = [`${name}=${encodeURIComponent(value)}`, "Path=/", "HttpOnly", "SameSite=Lax"];
  if (maxAge !== undefined) parts.push(`Max-Age=${maxAge}`);
  if (secure) parts.push("Secure");
  return parts.join("; ");
}

// Router with ":param" segments. Handlers receive (ctx) and return a value to send as JSON.
export class Router {
  constructor() { this.routes = []; }
  add(method, pattern, handler) {
    const keys = [];
    const rx = new RegExp("^" + pattern.replace(/:(\w+)/g, (_, k) => { keys.push(k); return "([^/]+)"; }) + "/?$");
    this.routes.push({ method, rx, keys, handler });
  }
  get(p, h) { this.add("GET", p, h); }
  post(p, h) { this.add("POST", p, h); }
  put(p, h) { this.add("PUT", p, h); }
  patch(p, h) { this.add("PATCH", p, h); }
  delete(p, h) { this.add("DELETE", p, h); }
  match(method, pathname) {
    let pathMatched = false;
    for (const r of this.routes) {
      const m = r.rx.exec(pathname);
      if (!m) continue;
      pathMatched = true;
      if (r.method !== method) continue;
      const params = {};
      r.keys.forEach((k, i) => { params[k] = decodeURIComponent(m[i + 1]); });
      return { handler: r.handler, params };
    }
    return pathMatched ? { notAllowed: true } : null;
  }
}

// Validation helpers.
export function str(v, { max = 500, required = false, field = "field_value" } = {}) {
  if (v === undefined || v === null || v === "") {
    if (required) throw new HttpError(400, "invalid", "err_required", "@" + field);
    return null;
  }
  if (typeof v !== "string") throw new HttpError(400, "invalid", "err_not_text", "@" + field);
  const s = v.trim();
  if (required && !s) throw new HttpError(400, "invalid", "err_required", "@" + field);
  if (s.length > max) throw new HttpError(400, "invalid", "err_too_long", "@" + field);
  return s;
}
export function int(v, { min = 1, max = 100000 } = {}) {
  if (v === undefined || v === null || v === "") return null;
  const n = Math.round(Number(v));
  if (!Number.isFinite(n) || n < min || n > max) return null;
  return n;
}
export function strList(v, { maxItems = 200, maxLen = 2000 } = {}) {
  if (!Array.isArray(v)) return [];
  return v.slice(0, maxItems).map((x) => String(x ?? "").trim().slice(0, maxLen)).filter(Boolean);
}
export const isDay = (s) => typeof s === "string" && /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(s + "T00:00:00Z"));
