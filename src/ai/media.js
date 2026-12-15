// Live cooking with the camera: a voice session the browser opens directly with OpenAI (Realtime API over WebRTC,
// with camera frames sent as images), using the account's own OpenAI key.
// Step pictures and recipe videos are premium; see src/premium.js.
import { config } from "../config.js";
import { HttpError } from "../lib/http.js";
import { failure } from "./errors.js";
import { resolveAi } from "./llm.js";

async function call(url, key, body, { method = "POST", timeout = 180_000 } = {}) {
  let res;
  try {
    res = await fetch(url, { method, headers: { authorization: `Bearer ${key}`, ...(body ? { "content-type": "application/json" } : {}) }, body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(timeout) });
  } catch { throw new HttpError(502, "ai_unavailable", "err_ai_unreachable"); }
  let data = null;
  try { data = await res.json(); } catch { /* ignore */ }
  if (!res.ok) failure(res, data);
  if (!data) throw new HttpError(502, "ai_unavailable", "err_ai_unavailable");
  return data;
}

/**
 * A short-lived key for a live session that the browser opens directly with the provider (WebRTC).
 * The account's API key never leaves the server. Returns { secret, expiresAt, callUrl, model }.
 */
export async function liveSession(user, instructions) {
  const { provider, key } = await resolveAi(user);
  if (provider !== "openai") throw new HttpError(400, "ai_no_live", "err_ai_no_live");
  const base = config.ai[provider].baseUrl, model = config.media.openaiRealtimeModel;
  const data = await call(`${base}/realtime/client_secrets`, key, {
    expires_after: { anchor: "created_at", seconds: 120 },
    session: { type: "realtime", model, instructions, audio: { output: { voice: "marin" } } },
  }, { timeout: 20_000 });
  if (!data.value) throw new HttpError(502, "ai_bad_reply", "err_garbled");
  return { secret: data.value, expiresAt: data.expires_at || null, callUrl: `${base}/realtime/calls`, model };
}
