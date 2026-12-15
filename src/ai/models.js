// The models each provider offers, read live from its API with the key an account uses, so new models show up in
// Settings without a change here. Lists are kept for 6 hours per provider and key. When a provider can't be asked
// (no key, an error, or a fixed list in CLAUDE_MODELS / OPENAI_MODELS / XAI_MODELS) the configured list is used.
import { createHash } from "node:crypto";
import { config } from "../config.js";
import { HttpError } from "../lib/http.js";
import { failure } from "./errors.js";

const TTL = 6 * 60 * 60 * 1000, RETRY = 5 * 60 * 1000;
const cache = new Map(); // provider + key hash → { at, ttl, list | null }

// OpenAI lists every model on the account: keep the chat models, not images, audio, embeddings, moderation,
// fine-tune bases or dated snapshots (gpt-6.2-sol-2026-09-01 is the same model as gpt-6.2-sol).
const OPENAI_SKIP = /embed|tts|whisper|transcribe|audio|realtime|speech|dall-e|image|sora|moderation|search|computer|codex|instruct|babbage|davinci|-\d{4}-\d{2}-\d{2}$|-\d{4}$/i;
// xAI: text models only (not grok-imagine, voice or video).
const XAI_SKIP = /imagine|image|voice|video|vision-beta/i;

const byNewest = (a, b) => (b.created || 0) - (a.created || 0);

async function getJson(url, headers) {
  let res;
  try { res = await fetch(url, { headers, signal: AbortSignal.timeout(8000) }); }
  catch { throw new HttpError(502, "ai_unavailable", "err_ai_unreachable"); }
  let data = null;
  try { data = await res.json(); } catch { /* ignore */ }
  if (!res.ok) failure(res, data);
  if (!data) throw new HttpError(502, "ai_unavailable", "err_ai_unavailable");
  return data;
}

const FETCH = {
  async anthropic(key) {
    const d = await getJson(`${config.ai.anthropic.baseUrl}/v1/models?limit=100`, { "x-api-key": key, "anthropic-version": "2023-06-01" });
    return (d.data || []).map((m) => m.id).filter((id) => /^claude-/.test(id)); // already newest first
  },
  async openai(key) {
    const d = await getJson(`${config.ai.openai.baseUrl}/models`, { authorization: `Bearer ${key}` });
    return (d.data || []).filter((m) => /^(gpt-|o\d|chatgpt-)/.test(m.id) && !OPENAI_SKIP.test(m.id)).sort(byNewest).map((m) => m.id);
  },
  async xai(key) {
    const d = await getJson(`${config.ai.xai.baseUrl}/models`, { authorization: `Bearer ${key}` });
    return (d.data || []).filter((m) => /^grok-/.test(m.id) && !XAI_SKIP.test(m.id)).sort(byNewest).map((m) => m.id);
  },
};

const slot = (provider, key) => provider + ":" + createHash("sha256").update(key).digest("hex").slice(0, 16);

// What's known right now without asking the provider: a fresh cached live list, else the configured one.
export function cachedModels(provider, key) {
  if (!key) return { models: [], live: false };
  const c = !config.ai[provider].fixed && cache.get(slot(provider, key));
  return c && c.list && Date.now() - c.at < c.ttl ? { models: c.list, live: true } : { models: config.ai[provider].models, live: false };
}

/** The models to offer for `provider` with this key: { models, live }. No key: none. Never throws. */
export async function listModels(provider, key) {
  const p = config.ai[provider];
  if (!key) return { models: [], live: false };
  if (p.fixed) return { models: p.models, live: false };
  const k = slot(provider, key), c = cache.get(k);
  if (c && Date.now() - c.at < c.ttl) return c.list ? { models: c.list, live: true } : { models: p.models, live: false };
  let list = null;
  try { list = await FETCH[provider](key); } catch { list = null; }
  if (list && !list.length) list = null;
  cache.set(k, { at: Date.now(), ttl: list ? TTL : RETRY, list });
  if (cache.size > 500) cache.delete(cache.keys().next().value);
  return list ? { models: list, live: true } : { models: p.models, live: false };
}

/**
 * Connection test: asks the provider for its model list with this key, which checks the key without spending
 * tokens. Throws the same errors as a real request (key rejected, no credit, unreachable…). Returns the models.
 */
export async function probeModels(provider, key) {
  const list = await FETCH[provider](key);
  if (list.length) cache.set(slot(provider, key), { at: Date.now(), ttl: TTL, list });
  return list;
}

// The model to use from a list: the saved one if it's still offered, else the configured default, else the newest.
export function pickModel(provider, models, saved) {
  if (saved && models.includes(saved)) return saved;
  const d = config.ai[provider].model;
  return models.includes(d) ? d : models[0] || d;
}

export function clearModelCache() { cache.clear(); }
