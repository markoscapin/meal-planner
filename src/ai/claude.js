// Minimal Anthropic Messages API client. Each user's own API key is used when set,
// otherwise the optional household key from ANTHROPIC_API_KEY.
import { config } from "../config.js";
import { HttpError } from "../lib/http.js";
import { decryptSecret } from "../lib/security.js";

export function resolveAi(user) {
  let key = null;
  if (user.ai_key_enc) {
    try { key = decryptSecret(user.ai_key_enc); } catch { key = null; }
  }
  if (!key) key = config.anthropicApiKey || null;
  if (!key) throw new HttpError(400, "ai_not_configured", "need_claude");
  const model = config.models.includes(user.ai_model) ? user.ai_model : config.defaultModel;
  return { key, model };
}

// Pulls one JSON value out of a reply: the whole reply, a fenced block, or first {/[ to last }/].
export function parseJsonReply(text) {
  const tries = [text.trim()];
  const fence = /```(?:json)?\s*([\s\S]*?)```/i.exec(text);
  if (fence) tries.push(fence[1].trim());
  const first = text.search(/[\[{]/);
  const last = Math.max(text.lastIndexOf("}"), text.lastIndexOf("]"));
  if (first >= 0 && last > first) tries.push(text.slice(first, last + 1));
  for (const t of tries) {
    try { return JSON.parse(t); } catch { /* next */ }
  }
  throw new HttpError(502, "ai_bad_reply", "err_garbled");
}

/**
 * Ask Claude for a JSON answer.
 * @param {object} user  users row
 * @param {string} prompt
 * @param {{images?: {type:string,data:string}[], maxTokens?: number}} opts
 */
export async function askJson(user, prompt, { images = [], maxTokens = 4096 } = {}) {
  const { key, model } = resolveAi(user);
  const content = [
    ...images.map((im) => ({ type: "image", source: { type: "base64", media_type: im.type, data: im.data } })),
    { type: "text", text: prompt },
  ];
  let res;
  try {
    res = await fetch(`${config.anthropicBaseUrl}/v1/messages`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-api-key": key, "anthropic-version": "2023-06-01" },
      body: JSON.stringify({
        model,
        max_tokens: maxTokens,
        system: "You are the assistant inside a home-cooking app. Your reply is parsed by a program: reply with only valid JSON, no prose and no code fences.",
        messages: [{ role: "user", content }],
      }),
      signal: AbortSignal.timeout(120_000),
    });
  } catch {
    throw new HttpError(502, "ai_unavailable", "err_ai_unreachable");
  }
  let data = null;
  try { data = await res.json(); } catch { /* ignore */ }
  if (!res.ok) {
    const msg = (data && data.error && data.error.message) || "";
    if (res.status === 401 || res.status === 403) throw new HttpError(400, "ai_key_invalid", "err_ai_key_invalid");
    if (res.status === 429) throw new HttpError(429, "ai_rate_limited", "err_ai_rate");
    if (/credit balance/i.test(msg)) throw new HttpError(402, "ai_no_credit", "err_ai_no_credit");
    if (res.status === 404 || /model/i.test(msg)) throw new HttpError(400, "ai_model_unavailable", "err_ai_model");
    if (res.status === 413) throw new HttpError(413, "too_large", "err_too_much");
    throw new HttpError(502, "ai_unavailable", "err_ai_unavailable");
  }
  const text = (data.content || []).filter((b) => b.type === "text").map((b) => b.text).join("");
  if (data.stop_reason === "max_tokens") {
    try { return parseJsonReply(text); } catch { throw new HttpError(502, "ai_truncated", "err_ai_truncated"); }
  }
  return parseJsonReply(text);
}
