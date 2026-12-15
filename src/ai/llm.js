// The AI behind the app's smart features: Claude (Anthropic Messages API), OpenAI or Grok (both through the Responses
// API: OpenAI's, which xAI serves too). Each account picks a provider and can keep its own key and model for each one;
// without its own key it uses the household key for that provider (ANTHROPIC_API_KEY, OPENAI_API_KEY, XAI_API_KEY).
import { config } from "../config.js";
import { HttpError } from "../lib/http.js";
import { decryptSecret } from "../lib/security.js";
import { cachedModels, listModels, pickModel } from "./models.js";
import { failure } from "./errors.js";

// name: what the app calls it; console: where keys are made; keyHint: how a key starts (shown in errors).
export const PROVIDERS = {
  anthropic: { name: "Claude", vendor: "Anthropic", console: "platform.claude.com", keyHint: "sk-ant-",
    validKey: (k) => /^sk-ant-[A-Za-z0-9_\-]{20,}$/.test(k) },
  openai: { name: "OpenAI", vendor: "OpenAI", console: "platform.openai.com", keyHint: "sk-",
    validKey: (k) => /^sk-[A-Za-z0-9_\-]{20,}$/.test(k) && !k.startsWith("sk-ant-") },
  xai: { name: "Grok", vendor: "xAI", console: "console.x.ai", keyHint: "xai-",
    validKey: (k) => /^[A-Za-z0-9_\-]{20,200}$/.test(k) && !k.startsWith("sk-") },
};
export const isProvider = (p) => Object.hasOwn(PROVIDERS, p);

export const providerOf = (user) => (isProvider(user.ai_provider) ? user.ai_provider : config.aiProvider);
const credsOf = (user, p) => (user.ai_creds && user.ai_creds[p]) || {};

// The key an account uses for a provider: its own (decrypted), else the household key, else null.
export function keyFor(user, p) {
  const c = credsOf(user, p);
  if (c.enc) { try { return decryptSecret(c.enc); } catch { /* APP_SECRET changed: fall through */ } }
  return config.ai[p].key || null;
}

/** Models offered to this account for a provider (live from the provider when possible): { models, live }. */
export const modelsFor = (user, p) => listModels(p, keyFor(user, p));

// What the settings page needs: the active provider, and for each one its key status and model. Never the key itself.
export function aiSummary(user) {
  const active = providerOf(user);
  const providers = Object.entries(PROVIDERS).map(([id, p]) => {
    const c = credsOf(user, id), house = !!config.ai[id].key;
    // No key, no models: the menu appears once a key is saved (yours or the server's).
    const { models, live } = c.enc || house ? cachedModels(id, keyFor(user, id)) : { models: [], live: false };
    return { id, name: p.name, vendor: p.vendor, console: p.console, keyHint: p.keyHint, hasOwnKey: !!c.enc, last4: c.last4 || null, householdKey: house,
      ready: !!c.enc || house, model: pickModel(id, models, c.model), models, live };
  });
  const cur = providers.find((p) => p.id === active);
  return { provider: active, name: cur.name, ready: cur.ready, hasOwnKey: cur.hasOwnKey, last4: cur.last4, householdKey: cur.householdKey, model: cur.model, providers };
}

export async function resolveAi(user) {
  const provider = providerOf(user), key = keyFor(user, provider);
  if (!key) throw new HttpError(400, "ai_not_configured", "need_claude");
  const { models } = await listModels(provider, key);
  return { provider, key, model: pickModel(provider, models, credsOf(user, provider).model) };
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

const SYSTEM = "You are the assistant inside a home-cooking app. Your reply is parsed by a program: reply with only valid JSON, no prose and no code fences.";

async function post(url, headers, body) {
  let res;
  try {
    res = await fetch(url, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body), signal: AbortSignal.timeout(120_000) });
  } catch {
    throw new HttpError(502, "ai_unavailable", "err_ai_unreachable");
  }
  let data = null;
  try { data = await res.json(); } catch { /* ignore */ }
  return { res, data };
}

async function askAnthropic(key, model, prompt, images, maxTokens) {
  const content = [
    ...images.map((im) => ({ type: "image", source: { type: "base64", media_type: im.type, data: im.data } })),
    { type: "text", text: prompt },
  ];
  const { res, data } = await post(`${config.ai.anthropic.baseUrl}/v1/messages`, { "x-api-key": key, "anthropic-version": "2023-06-01" },
    { model, max_tokens: maxTokens, system: SYSTEM, messages: [{ role: "user", content }] });
  if (!res.ok) failure(res, data);
  if (data.stop_reason === "refusal") throw new HttpError(422, "ai_refused", "err_ai_refused");
  const text = (data.content || []).filter((b) => b.type === "text").map((b) => b.text).join("");
  return { text, truncated: data.stop_reason === "max_tokens" };
}

// OpenAI and xAI: POST {base}/responses. Their newest models reason before answering, and that counts towards the
// output limit, so they get more room than the answer itself needs.
async function askResponses(provider, key, model, prompt, images, maxTokens) {
  const content = [
    ...images.map((im) => ({ type: "input_image", image_url: `data:${im.type};base64,${im.data}` })),
    { type: "input_text", text: prompt },
  ];
  const { res, data } = await post(`${config.ai[provider].baseUrl}/responses`, { authorization: `Bearer ${key}` }, {
    model, max_output_tokens: maxTokens * 4,
    input: [{ role: "system", content: [{ type: "input_text", text: SYSTEM }] }, { role: "user", content }],
  });
  if (!res.ok) failure(res, data);
  const parts = (data.output || []).filter((o) => o.type === "message").flatMap((o) => o.content || []);
  const reason = data.incomplete_details && data.incomplete_details.reason;
  if (reason === "content_filter" || (parts.some((p) => p.type === "refusal") && !parts.some((p) => p.type === "output_text"))) {
    throw new HttpError(422, "ai_refused", "err_ai_refused");
  }
  const text = parts.filter((p) => p.type === "output_text").map((p) => p.text).join("");
  return { text, truncated: reason === "max_output_tokens" };
}

/**
 * Ask the account's AI for a JSON answer.
 * @param {object} user  users row
 * @param {string} prompt
 * @param {{images?: {type:string,data:string}[], maxTokens?: number}} opts
 */
export async function askJson(user, prompt, { images = [], maxTokens = 4096 } = {}) {
  const { provider, key, model } = await resolveAi(user);
  const { text, truncated } = provider === "anthropic"
    ? await askAnthropic(key, model, prompt, images, maxTokens)
    : await askResponses(provider, key, model, prompt, images, maxTokens);
  if (truncated) {
    try { return parseJsonReply(text); } catch { throw new HttpError(502, "ai_truncated", "err_ai_truncated"); }
  }
  return parseJsonReply(text);
}
