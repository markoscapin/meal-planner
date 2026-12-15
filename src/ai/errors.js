// Provider errors in the app's own terms, whichever provider answered (Anthropic, OpenAI or xAI).
import { HttpError } from "../lib/http.js";

// The same failures, whichever provider answered.
export function failure(res, data) {
  const e = (data && data.error) || {}, msg = String(e.message || ""), code = String(e.code || e.type || "");
  if (res.status === 401 || res.status === 403) throw new HttpError(400, "ai_key_invalid", "err_ai_key_invalid");
  if (/credit balance|insufficient_quota|billing|exceeded your current quota/i.test(msg + " " + code)) throw new HttpError(402, "ai_no_credit", "err_ai_no_credit");
  if (res.status === 429) throw new HttpError(429, "ai_rate_limited", "err_ai_rate");
  if (res.status === 404 || /model/i.test(msg) || /model/i.test(code)) throw new HttpError(400, "ai_model_unavailable", "err_ai_model");
  if (res.status === 413) throw new HttpError(413, "too_large", "err_too_much");
  throw new HttpError(502, "ai_unavailable", "err_ai_unavailable");
}

