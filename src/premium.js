// Premium: step pictures and recipe videos, made by the Meal Planner premium service.
//
// The open-source app makes no pictures or videos itself. A server with a SUBSCRIPTION_KEY asks the premium service,
// which makes them with its own providers and counts them against the subscription. The hosted app uses the same
// service with its own key. The API is described in docs/premium-api.md.
import { config } from "./config.js";
import { HttpError } from "./lib/http.js";

const STATUS_TTL = 10 * 60 * 1000, STATUS_RETRY = 60 * 1000;
let cached = null; // { at, ttl, status }

const none = () => ({ state: "none", features: [], subscribeUrl: config.premium.subscribeUrl });

async function call(path, { method = "GET", body, timeout = 60_000 } = {}) {
  if (!config.premium.key) throw new HttpError(402, "premium_required", "err_premium_required");
  let res;
  try {
    res = await fetch(`${config.premium.url}${path}`, {
      method,
      headers: { authorization: `Bearer ${config.premium.key}`, accept: "application/json", ...(body ? { "content-type": "application/json" } : {}) },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(timeout),
    });
  } catch { throw new HttpError(502, "premium_unavailable", "err_premium_unreachable"); }
  let data = null;
  try { data = await res.json(); } catch { /* ignore */ }
  if (res.ok && data) return data;
  const code = data && data.error && data.error.code;
  if (res.status === 401) { forget(); throw new HttpError(402, "premium_invalid", "err_premium_invalid"); }
  if (res.status === 402) { forget(); throw new HttpError(402, "premium_inactive", "err_premium_inactive"); }
  if (res.status === 403) throw new HttpError(402, "premium_not_in_plan", "err_premium_not_in_plan");
  if (res.status === 429 && code === "limit_reached") { forget(); throw new HttpError(429, "premium_limit", "err_premium_limit"); }
  if (res.status === 429) throw new HttpError(429, "rate_limited", "err_premium_busy");
  if (res.status === 422) throw new HttpError(422, "premium_refused", "err_premium_refused");
  throw new HttpError(502, "premium_unavailable", "err_premium_unavailable");
}

function forget() { cached = null; }

const count = (u) => (u && Number.isFinite(u.used) && Number.isFinite(u.limit) ? { used: u.used, limit: u.limit } : null);

/**
 * What this server's subscription includes, for the app to show:
 * { state: "none" | "active" | "inactive" | "invalid" | "unreachable", plan?, features, usage?, renewsAt?, manageUrl?, subscribeUrl }.
 * Kept for 10 minutes (1 minute after a failure). Never throws.
 */
export async function premiumStatus({ fresh = false } = {}) {
  if (!config.premium.key) return none();
  if (!fresh && cached && Date.now() - cached.at < cached.ttl) return cached.status;
  let status;
  try {
    const d = await call("/v1/subscription", { timeout: 8_000 });
    const features = Array.isArray(d.features) ? d.features.filter((f) => f === "images" || f === "video") : [];
    status = {
      state: d.active ? "active" : "inactive",
      plan: typeof d.plan === "string" ? d.plan.slice(0, 60) : "",
      features: d.active ? features : [],
      usage: { images: count(d.usage && d.usage.images), videos: count(d.usage && d.usage.videos) },
      renewsAt: typeof d.renewsAt === "string" ? d.renewsAt : null,
      manageUrl: /^https:\/\//.test(d.manageUrl || "") ? d.manageUrl : null,
      subscribeUrl: config.premium.subscribeUrl,
    };
  } catch (e) {
    status = { state: e.code === "premium_invalid" ? "invalid" : e.code === "premium_inactive" ? "inactive" : "unreachable", features: [], subscribeUrl: config.premium.subscribeUrl };
  }
  cached = { at: Date.now(), ttl: status.state === "active" ? STATUS_TTL : STATUS_RETRY, status };
  return status;
}

/** Throws a clear error unless the subscription includes this feature ("images" or "video"). */
export async function requirePremium(feature) {
  const s = await premiumStatus();
  if (s.state === "none") throw new HttpError(402, "premium_required", "err_premium_required");
  if (s.state === "invalid") throw new HttpError(402, "premium_invalid", "err_premium_invalid");
  if (s.state === "inactive") throw new HttpError(402, "premium_inactive", "err_premium_inactive");
  if (s.state === "unreachable") throw new HttpError(502, "premium_unavailable", "err_premium_unreachable");
  if (!s.features.includes(feature)) throw new HttpError(402, "premium_not_in_plan", "err_premium_not_in_plan");
}

/** One picture for a prompt (landscape, about 3:2), as { buf, mime }. */
export async function premiumImage(prompt) {
  await requirePremium("images");
  const d = await call("/v1/images", { method: "POST", body: { prompt, aspect: "3:2" }, timeout: 180_000 });
  if (!d.image) throw new HttpError(502, "premium_unavailable", "err_premium_unavailable");
  forget(); // usage changed
  return { buf: Buffer.from(d.image, "base64"), mime: /^image\/(jpeg|png|webp)$/.test(d.mime || "") ? d.mime : "image/jpeg" };
}

/** Starts a recipe video; returns the service's job id. */
export async function premiumStartVideo(prompt) {
  await requirePremium("video");
  const d = await call("/v1/videos", { method: "POST", body: { prompt, aspect: "16:9" }, timeout: 30_000 });
  if (!d.id) throw new HttpError(502, "premium_unavailable", "err_premium_unavailable");
  forget();
  return String(d.id);
}

/** A video job's state: { status: "pending" | "done" | "failed", url? }. */
export async function premiumVideoStatus(job) {
  const d = await call(`/v1/videos/${encodeURIComponent(job)}`, { timeout: 20_000 });
  if (d.status === "done" && typeof d.url === "string") return { status: "done", url: d.url };
  if (d.status === "failed") return { status: "failed" };
  return { status: "pending" };
}

/** Downloads a finished video from the service's temporary link, up to 80 MB. */
export async function premiumDownload(url) {
  if (!/^https:\/\//.test(url) && !(config.allowPrivateFetch && /^http:\/\//.test(url))) throw new HttpError(502, "premium_unavailable", "err_premium_unavailable");
  let res;
  try { res = await fetch(url, { signal: AbortSignal.timeout(120_000) }); } catch { throw new HttpError(502, "premium_unavailable", "err_premium_unreachable"); }
  if (!res.ok) throw new HttpError(502, "premium_unavailable", "err_premium_unavailable");
  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.length > 80 * 1024 * 1024) throw new HttpError(413, "too_large", "err_too_much");
  return { buf, mime: (res.headers.get("content-type") || "video/mp4").split(";")[0] };
}
