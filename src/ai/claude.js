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
  if (!key) throw new HttpError(400, "ai_not_configured", "Add your Anthropic API key in Settings to use Claude features.");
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
  throw new HttpError(502, "ai_bad_reply", "Claude's answer couldn't be read. Try again.");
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
    throw new HttpError(502, "ai_unavailable", "Couldn't reach Claude. Try again in a moment.");
  }
  let data = null;
  try { data = await res.json(); } catch { /* ignore */ }
  if (!res.ok) {
    const msg = (data && data.error && data.error.message) || "";
    if (res.status === 401 || res.status === 403) throw new HttpError(400, "ai_key_invalid", "Your Anthropic API key was rejected. Check it in Settings.");
    if (res.status === 429) throw new HttpError(429, "ai_rate_limited", "Claude is busy or your API limit was reached. Wait a minute and try again.");
    if (/credit balance/i.test(msg)) throw new HttpError(402, "ai_no_credit", "Your Anthropic account is out of credit. Top it up in the Claude Console.");
    if (res.status === 404 || /model/i.test(msg)) throw new HttpError(400, "ai_model_unavailable", "That Claude model isn't available to your key. Pick another in Settings.");
    if (res.status === 413) throw new HttpError(413, "too_large", "That was too much to send. Use fewer or smaller photos.");
    throw new HttpError(502, "ai_unavailable", "Claude couldn't answer right now. Try again.");
  }
  const text = (data.content || []).filter((b) => b.type === "text").map((b) => b.text).join("");
  if (data.stop_reason === "max_tokens") {
    try { return parseJsonReply(text); } catch { throw new HttpError(502, "ai_truncated", "Claude's answer was cut off. Try asking for less."); }
  }
  return parseJsonReply(text);
}
