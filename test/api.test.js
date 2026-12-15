// End-to-end API tests against a real Postgres. Set TEST_DATABASE_URL to run them
// (the database is wiped). Claude is replaced by a local fake so no credits are spent.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { readFileSync } from "node:fs";

const DB = process.env.TEST_DATABASE_URL;
const skip = !DB && "set TEST_DATABASE_URL to run API tests";

let base, server, fake, site, sql;
let fakeReply = () => ({});
const fakeCalls = [];
const JPEG = Buffer.from("/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AKp//2Q==", "base64");

// Model lists as the providers return them, with entries the app must leave out of the menu.
const FAKE_MODELS = {
  "/v1/models": { data: ["claude-nova-6", "claude-sonnet-5-5", "claude-opus-5-5", "claude-haiku-5-5"].map((id) => ({ id, type: "model" })) },
  "/oa/models": { object: "list", data: [
    ["gpt-6.5-nova", 300], ["gpt-6.2-sol", 200], ["gpt-6.2-sol-2026-09-01", 210], ["gpt-6.1-terra", 100], ["text-embedding-4-large", 250],
    ["tts-2", 260], ["gpt-image-2", 270], ["o5-mini", 150], ["whisper-2", 50], ["gpt-realtime-2", 280], ["omni-moderation-latest", 290],
  ].map(([id, created]) => ({ id, created, object: "model" })) },
  "/xai/models": { data: [["grok-4.7", 200], ["grok-5", 300], ["grok-imagine-image", 400], ["grok-4.6", 100]].map(([id, created]) => ({ id, created })) },
};
// A fake MP4 (bytes only need to be served back in ranges) and the fake premium service (see docs/premium-api.md).
const CLIP = Buffer.from(Array.from({ length: 1000 }, (_, i) => i % 256));
const SUB_KEY = "sub_test_0123456789";
let premiumMode = "active"; // active | invalid | inactive | limit | images-only
const premiumCalls = [];
let videoChecks = 0;
function fakePremium(req, res, body) {
  const path = req.url.replace(/^\/premium/, "");
  const json = (code, obj) => { res.writeHead(code, { "content-type": "application/json" }); res.end(JSON.stringify(obj)); };
  premiumCalls.push({ method: req.method, path, auth: req.headers.authorization, body: body ? JSON.parse(body) : null });
  if (req.headers.authorization !== `Bearer ${SUB_KEY}` || premiumMode === "invalid") return json(401, { error: { code: "invalid_key" } });
  if (premiumMode === "inactive") return json(402, { error: { code: "inactive" } });
  if (path === "/v1/subscription") return json(200, { active: true, plan: "Premium", features: premiumMode === "images-only" ? ["images"] : ["images", "video"],
    usage: { images: { used: 3, limit: 100 }, videos: { used: 0, limit: 5 } }, renewsAt: "2027-01-15T00:00:00Z", manageUrl: "https://example.com/manage" });
  if (premiumMode === "limit") return json(429, { error: { code: "limit_reached" } });
  if (path === "/v1/images") return json(200, { image: JPEG.toString("base64"), mime: "image/jpeg" });
  if (path === "/v1/videos" && req.method === "POST") return json(200, { id: "job_42" });
  if (path === "/v1/videos/job_42") { videoChecks++; return json(200, videoChecks < 2 ? { status: "pending" } : { status: "done", url: `http://127.0.0.1:${req.socket.localPort}/media/clip.mp4` }); }
  return json(404, { error: { code: "not_found" } });
}
function fakeModels(req, res) {
  const bearer = (req.headers.authorization || "").replace(/^Bearer /, "");
  const path = req.url.split("?")[0];
  if (req.headers["x-api-key"] === "sk-ant-bad-key-000000000000000000000") { res.writeHead(401); return res.end("{}"); }
  if (bearer === "sk-noquota-00000000000000000000") { res.writeHead(429); return res.end(JSON.stringify({ error: { message: "You exceeded your current quota", code: "insufficient_quota" } })); }
  if (!FAKE_MODELS[path]) { res.writeHead(404); return res.end("{}"); }
  res.writeHead(200, { "content-type": "application/json" });
  res.end(JSON.stringify(FAKE_MODELS[path]));
}

function listen(srv) { return new Promise((r) => srv.listen(0, "127.0.0.1", () => r(srv.address().port))); }

before(async () => {
  if (skip) return;
  // Fake Anthropic Messages API.
  fake = http.createServer(async (req, res) => {
    let body = ""; for await (const c of req) body += c;
    if (req.url.startsWith("/premium/")) return fakePremium(req, res, body);
    if (req.method === "GET" && req.url === "/media/clip.mp4") { res.writeHead(200, { "content-type": "video/mp4" }); return res.end(CLIP); }
    if (req.method === "GET") return fakeModels(req, res);
    const parsed = JSON.parse(body);
    // One fake for all providers: Anthropic's /v1/messages, and the Responses API (/oa/responses, /xai/responses).
    const bearer = (req.headers.authorization || "").replace(/^Bearer /, "");
    fakeCalls.push({ path: req.url, key: req.headers["x-api-key"] || bearer, body: parsed });
    if (req.headers["x-api-key"] === "sk-ant-bad-key-000000000000000000000") { res.writeHead(401); return res.end(JSON.stringify({ error: { message: "invalid x-api-key" } })); }
    if (bearer === "sk-noquota-00000000000000000000") { res.writeHead(429); return res.end(JSON.stringify({ error: { message: "You exceeded your current quota", code: "insufficient_quota" } })); }
    res.writeHead(200, { "content-type": "application/json" });
    if (req.url === "/oa/realtime/client_secrets") return res.end(JSON.stringify({ value: "ek_test", expires_at: 1900000000, session: parsed.session }));
    const text = JSON.stringify(fakeReply(parsed));
    if (req.url.endsWith("/responses")) {
      return res.end(JSON.stringify({ status: "completed", output: [{ type: "reasoning", summary: [] }, { type: "message", role: "assistant", content: [{ type: "output_text", text }] }] }));
    }
    res.end(JSON.stringify({ content: [{ type: "text", text }], stop_reason: "end_turn" }));
  });
  // Fake recipe website for link import.
  const page = readFileSync(new URL("./fixtures/recipe-page.html", import.meta.url));
  site = http.createServer((req, res) => {
    if (req.url.startsWith("/img/")) { res.writeHead(200, { "content-type": "image/jpeg" }); return res.end(JPEG); }
    if (req.url === "/redirect") { res.writeHead(302, { location: "/ricetta" }); return res.end(); }
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" }); res.end(req.url === "/plain" ? "<html><body><p>Pasta al pomodoro: 200 g pasta, passata. Cuoci.</p></body></html>" : page);
  });
  const fakePort = await listen(fake), sitePort = await listen(site);
  Object.assign(process.env, {
    GRAVATAR: "off", // no requests to gravatar.com from the tests
    DATABASE_URL: DB, APP_SECRET: "api-test-secret-api-test-secret-0123456789", ALLOW_SIGNUP: "true",
    ANTHROPIC_BASE_URL: `http://127.0.0.1:${fakePort}`, ALLOW_PRIVATE_FETCH: "true", ANTHROPIC_API_KEY: "",
    OPENAI_BASE_URL: `http://127.0.0.1:${fakePort}/oa`, OPENAI_API_KEY: "", XAI_BASE_URL: `http://127.0.0.1:${fakePort}/xai`, XAI_API_KEY: "",
    SUBSCRIPTION_KEY: SUB_KEY, SUBSCRIPTION_API_URL: `http://127.0.0.1:${fakePort}/premium`,
  });
  process.env.SITE = `http://127.0.0.1:${sitePort}`;
  const db = await import("../src/db.js");
  sql = db.sql;
  await sql.unsafe("drop schema public cascade; create schema public;");
  await db.migrate();
  const { createServer } = await import("../src/server.js");
  server = createServer();
  base = `http://127.0.0.1:${await listen(server)}`;
});

after(async () => {
  if (skip) return;
  server.close(); fake.close(); site.close();
  await sql.end();
});

// Tiny client that keeps the session cookie.
function client() {
  let cookie = "";
  return async (method, path, body, { raw, type, headers = {} } = {}) => {
    const h = { "x-requested-with": "meal-planner", ...headers };
    if (cookie) h.cookie = cookie;
    let payload;
    if (raw) { payload = raw; h["content-type"] = type; } else if (body !== undefined) { payload = JSON.stringify(body); h["content-type"] = "application/json"; }
    const res = await fetch(base + path, { method, headers: h, body: payload });
    const set = res.headers.get("set-cookie");
    if (set) cookie = set.split(";")[0];
    const ct = res.headers.get("content-type") || "";
    return { status: res.status, body: ct.includes("json") ? await res.json() : Buffer.from(await res.arrayBuffer()), headers: res.headers };
  };
}

test("accounts: first user is admin, sign-in, wrong password", { skip }, async () => {
  const a = client();
  let r = await a("GET", "/api/auth/options");
  assert.deepEqual(r.body, { signupOpen: true, firstUser: true });
  r = await a("POST", "/api/auth/register", { email: "Ann@Example.com", password: "password1", name: "Ann", lang: "it" });
  assert.equal(r.status, 200);
  assert.equal(r.body.user.isAdmin, true);
  assert.equal(r.body.user.email, "ann@example.com");
  r = await a("GET", "/api/state");
  assert.equal(r.body.recipes.length, 4, "example recipes seeded");
  assert.equal(r.body.recipes[0].name, "Pasta aglio e limone", "examples in the chosen language");
  const b = client();
  r = await b("POST", "/api/auth/register", { email: "ann@example.com", password: "password1" });
  assert.equal(r.body.error.code, "email_taken");
  r = await b("POST", "/api/auth/login", { email: "ann@example.com", password: "nope-nope" });
  assert.equal(r.status, 401);
  r = await b("POST", "/api/auth/login", { email: "ANN@example.com", password: "password1" });
  assert.equal(r.status, 200);
  r = await b("POST", "/api/auth/logout", {});
  r = await b("GET", "/api/me");
  assert.equal(r.status, 401);
});

test("security: CSRF header required, data isolated between users", { skip }, async () => {
  const a = client(), b = client();
  await a("POST", "/api/auth/register", { email: "csrf-a@example.com", password: "password1" });
  await b("POST", "/api/auth/register", { email: "csrf-b@example.com", password: "password1" });
  let r = await a("POST", "/api/recipes", { name: "x" }, { headers: { "x-requested-with": "" } });
  assert.equal(r.status, 403);
  r = await a("POST", "/api/recipes", { name: "x" }, { headers: { origin: "https://evil.example" } });
  assert.equal(r.status, 403);
  r = await a("POST", "/api/photos", undefined, { raw: JPEG, type: "image/jpeg" });
  const photo = r.body.id;
  r = await a("POST", "/api/recipes", { name: "Private dish", ingredients: ["salt"], photo });
  const id = r.body.recipe.id;
  r = await b("GET", `/api/photos/${photo}`);
  assert.equal(r.status, 404, "another user can't read the photo");
  r = await b("PUT", `/api/recipes/${id}`, { name: "hijack" });
  assert.equal(r.status, 404);
  r = await b("POST", "/api/recipes", { name: "steal photo", photo });
  assert.equal(r.body.error.code, "invalid_photo");
  r = await a("GET", `/api/photos/${photo}`);
  assert.equal(r.status, 200);
  assert.equal(r.headers.get("content-type"), "image/jpeg");
});

test("recipes, plan, shopping ticks and photo clean-up", { skip }, async () => {
  const a = client();
  await a("POST", "/api/auth/register", { email: "cook@example.com", password: "password1" });
  let r = await a("POST", "/api/photos", undefined, { raw: JPEG, type: "image/jpeg" });
  const p1 = r.body.id;
  r = await a("POST", "/api/recipes", { name: "Miso soup", time: "10", servings: 2, ingredients: ["miso", "tofu"], steps: ["Heat"], photo: p1, planDay: "2026-10-20", planMeal: "dinner" });
  assert.equal(r.status, 200);
  const rec = r.body.recipe;
  assert.equal(rec.time, 10);
  r = await a("GET", "/api/state");
  assert.equal(r.body.plan["2026-10-20"].dinner, rec.id);
  await a("PUT", "/api/plan/2026-10-21/lunch", { recipeId: rec.id });
  await a("POST", "/api/plan/bulk", { entries: [{ day: "2026-10-22", meal: "breakfast", recipeId: rec.id }, { day: "bad", meal: "x", recipeId: rec.id }] });
  await a("PUT", "/api/checks", { key: "2026-10-19|miso", on: true });
  r = await a("GET", "/api/state");
  assert.equal(r.body.plan["2026-10-21"].lunch, rec.id);
  assert.equal(r.body.plan["2026-10-22"].breakfast, rec.id);
  assert.equal(r.body.checked["2026-10-19|miso"], true);
  // Meals: chosen on the account (breakfast, lunch, dinner, and side dishes), with their own side-dish slots.
  r = await a("GET", "/api/me");
  assert.deepEqual(r.body.user.meals, ["breakfast", "lunch", "dinner"]);
  r = await a("PATCH", "/api/me", { meals: ["sides", "dinner", "lunch", "lunch", "brunch"] });
  assert.deepEqual(r.body.user.meals, ["lunch", "dinner", "sides"], "known meals, in order, once each");
  r = await a("PATCH", "/api/me", { name: "Still on" });
  assert.deepEqual(r.body.user.meals, ["lunch", "dinner", "sides"], "other changes keep the meals");
  r = await a("PATCH", "/api/me", { meals: ["sides"] });
  assert.equal(r.status, 400, "at least one main meal stays on");
  assert.equal(r.body.error.code, "invalid");
  assert.equal((await a("PUT", "/api/plan/2026-10-21/lunch_side", { recipeId: rec.id })).status, 200);
  assert.equal((await a("PUT", "/api/plan/2026-10-21/brunch", { recipeId: rec.id })).status, 400);
  r = await a("GET", "/api/state");
  assert.equal(r.body.plan["2026-10-21"].lunch_side, rec.id);
  assert.equal(r.body.plan["2026-10-21"].lunch, rec.id, "the side doesn't replace the main dish");
  await a("DELETE", "/api/plan/2026-10-21/lunch_side");
  await a("PATCH", "/api/me", { meals: ["breakfast", "lunch", "dinner"] });
  await a("POST", "/api/checks/clear", { prefix: "2026-10-19|" });
  // Replacing the photo deletes the old one.
  r = await a("POST", "/api/photos", undefined, { raw: JPEG, type: "image/jpeg" });
  const p2 = r.body.id;
  r = await a("PUT", `/api/recipes/${rec.id}`, { ...rec, photo: p2 });
  assert.equal(r.body.recipe.photo, p2);
  r = await a("GET", `/api/photos/${p1}`);
  assert.equal(r.status, 404);
  // Deleting the recipe removes it from the plan and deletes its photo.
  await a("DELETE", `/api/recipes/${rec.id}`);
  r = await a("GET", "/api/state");
  assert.equal(r.body.plan["2026-10-21"], undefined);
  assert.equal((await a("GET", `/api/photos/${p2}`)).status, 404);
  assert.deepEqual(r.body.checked, {});
  // Non-images are refused.
  r = await a("POST", "/api/photos", undefined, { raw: Buffer.from("<svg onload=alert(1)>"), type: "image/png" });
  assert.equal(r.status, 415);
});

test("language switch relocalises untouched examples", { skip }, async () => {
  const a = client();
  await a("POST", "/api/auth/register", { email: "lang@example.com", password: "password1", lang: "en" });
  let r = await a("PATCH", "/api/me", { lang: "ja" });
  assert.equal(r.body.user.lang, "ja");
  r = await a("GET", "/api/state");
  assert.ok(r.body.recipes.some((x) => x.name === "レモンガーリックパスタ"));
  await a("POST", "/api/recipes/clear-examples", {});
  r = await a("GET", "/api/state");
  assert.equal(r.body.recipes.length, 0);
});

test("Claude: needs a key, uses the user's own encrypted key", { skip }, async () => {
  const a = client();
  await a("POST", "/api/auth/register", { email: "ai@example.com", password: "password1", lang: "it" });
  let r = await a("POST", "/api/ai/suggest", { pref: "" });
  assert.equal(r.body.error.code, "ai_not_configured");
  r = await a("PUT", "/api/me/ai", { apiKey: "not-a-key" });
  assert.equal(r.body.error.code, "invalid_key_format");
  r = await a("PUT", "/api/me/ai", { apiKey: "sk-ant-api03-userkey-userkey-userkey-1234", model: "claude-haiku-5-5" });
  assert.equal(r.body.user.ai.hasOwnKey, true);
  assert.equal(r.body.user.ai.last4, "1234");
  assert.ok(!JSON.stringify(r.body).includes("userkey"), "key never returned");
  assert.equal(r.body.user.ai.provider, "anthropic");
  const [row] = await sql`select ai_creds from users where email = 'ai@example.com'`;
  assert.ok(row.ai_creds.anthropic.enc && !JSON.stringify(row.ai_creds).includes("userkey"), "key encrypted at rest");

  fakeReply = () => ({ recipes: [{ name: "Risotto ai funghi", kind: "rice", pitch: "Cremoso.", time: 35, servings: 2, ingredients: ["160 g riso", "funghi"], steps: ["Tosta il riso.", "Aggiungi brodo."] }, { name: "bad" }] });
  r = await a("POST", "/api/ai/suggest", { pref: "autunno" });
  assert.equal(r.status, 200);
  assert.equal(r.body.recipes.length, 1, "incomplete suggestions dropped");
  const call = fakeCalls.at(-1);
  assert.equal(call.key, "sk-ant-api03-userkey-userkey-userkey-1234");
  assert.equal(call.body.model, "claude-haiku-5-5");
  assert.match(call.body.messages[0].content.at(-1).text, /Italian/);

  // Transform an owned recipe.
  const st = await a("GET", "/api/state");
  const ex = st.body.recipes[0];
  fakeReply = () => ({ name: "Lemon garlic pasta", kind: "pasta", time: 20, servings: 2, ingredients: ["200 g spaghetti"], steps: ["Boil."] });
  r = await a("POST", "/api/ai/transform", { recipeId: ex.id, mode: "translate", value: "English" });
  assert.equal(r.body.draft.name, "Lemon garlic pasta");

  // Auto-plan ignores invented recipe ids.
  fakeReply = () => ({ plan: [{ date: "2026-10-23", meal: "dinner", id: ex.id }, { date: "2026-10-23", meal: "lunch", id: "made-up" }], note: "Ok" });
  r = await a("POST", "/api/ai/autoplan", { slots: [{ date: "2026-10-23", weekday: "Fri", meal: "dinner" }, { date: "2026-10-23", weekday: "Fri", meal: "lunch" }] });
  assert.deepEqual(r.body.plan, [{ date: "2026-10-23", meal: "dinner", id: ex.id }]);

  // Smart list is stored per week.
  fakeReply = () => ({ groups: [{ aisle: "Ortofrutta", items: [{ text: "3 cipolle", from: ["Zuppa"] }] }] });
  r = await a("POST", "/api/ai/tidy", { week: "2026-10-19", sig: "abc", items: [{ text: "1 cipolla", times: 1, from: ["Zuppa"] }] });
  assert.equal(r.body.groups[0].aisle, "Ortofrutta");
  r = await a("GET", "/api/state");
  assert.equal(r.body.smart["2026-10-19"].sig, "abc");

  // Fridge photos are passed to Claude as images; unknown recipe ids are dropped.
  fakeReply = () => ({ seen: ["uova"], matches: [{ id: ex.id, uses: ["uova"], missing: [] }, { id: "nope", uses: [], missing: [] }], ideas: [] });
  r = await a("POST", "/api/ai/fridge", { have: "", images: [{ type: "image/jpeg", data: JPEG.toString("base64") }] });
  assert.equal(r.body.matches.length, 1);
  assert.equal(fakeCalls.at(-1).body.messages[0].content[0].type, "image");

  // A rejected key gives a clear error.
  await a("PUT", "/api/me/ai", { apiKey: "sk-ant-bad-key-000000000000000000000" });
  r = await a("POST", "/api/ai/suggest", {});
  assert.equal(r.body.error.code, "ai_key_invalid");
  // A key the provider rejects can't list models: the configured list is offered instead.
  r = await a("GET", "/api/me/ai/models");
  assert.equal(r.body.live, false);
  assert.deepEqual(r.body.models, ["claude-sonnet-5-5", "claude-opus-5-5", "claude-haiku-5-5"]);
});

test("AI providers: OpenAI and Grok through the Responses API, each with its own key", { skip }, async () => {
  const a = client();
  // Signs in as the account from the Claude test (the tests stay under the sign-up limit of 10 an hour).
  let r = await a("POST", "/api/auth/login", { email: "ai@example.com", password: "password1" });
  assert.equal(r.status, 200);
  r = await a("PUT", "/api/me/ai", { provider: "nope" });
  assert.equal(r.body.error.code, "invalid_provider");
  // Switching provider: no key yet, so AI features are off for it.
  r = await a("PUT", "/api/me/ai", { provider: "openai" });
  assert.equal(r.body.user.ai.provider, "openai");
  assert.equal(r.body.user.ai.ready, false);
  assert.deepEqual(r.body.user.ai.providers.find((p) => p.id === "openai").models, [], "no models before a key is saved");
  r = await a("POST", "/api/ai/suggest", {});
  assert.equal(r.body.error.code, "ai_not_configured");
  // Connection test: needs a key; checks a typed key without saving it; reports a rejected key.
  r = await a("POST", "/api/me/ai/test", { provider: "openai" });
  assert.equal(r.body.error.key, "test_need_key");
  r = await a("POST", "/api/me/ai/test", { provider: "openai", apiKey: "xai-wrong-provider-000000000000" });
  assert.equal(r.body.error.code, "invalid_key_format");
  r = await a("POST", "/api/me/ai/test", { provider: "openai", apiKey: "sk-proj-typedkey-typedkey-9999" });
  assert.deepEqual(r.body, { ok: true, provider: "openai", models: 4 });
  assert.equal((await a("GET", "/api/me")).body.user.ai.hasOwnKey, false, "testing a key doesn't save it");
  r = await a("POST", "/api/me/ai/test", { provider: "openai", apiKey: "sk-noquota-00000000000000000000" });
  assert.equal(r.body.error.code, "ai_no_credit");
  r = await a("POST", "/api/me/ai/test", { provider: "anthropic", apiKey: "sk-ant-bad-key-000000000000000000000" });
  assert.equal(r.body.error.code, "ai_key_invalid");
  // Key formats are checked per provider (an Anthropic key is not an OpenAI key).
  r = await a("PUT", "/api/me/ai", { apiKey: "sk-ant-api03-wrongprovider-0000000000" });
  assert.equal(r.body.error.code, "invalid_key_format");
  assert.deepEqual(r.body.error.params, ["OpenAI", "sk-"]);
  r = await a("PUT", "/api/me/ai", { apiKey: "sk-proj-openaikey-openaikey-1111", model: "gpt-6.1-terra" });
  assert.equal(r.body.user.ai.ready, true);
  assert.equal(r.body.user.ai.last4, "1111");
  // Models come live from the provider, newest first, without images, audio, embeddings or dated snapshots.
  const oaModels = ["gpt-6.5-nova", "gpt-6.2-sol", "o5-mini", "gpt-6.1-terra"];
  assert.deepEqual(r.body.user.ai.providers.find((p) => p.id === "openai").models, oaModels, "saving a key returns the live list");
  r = await a("GET", "/api/me/ai/models?provider=openai");
  assert.deepEqual(r.body, { provider: "openai", models: oaModels, live: true, model: "gpt-6.1-terra" });
  r = await a("PUT", "/api/me/ai", { model: "gpt-6.5-nova" });
  assert.equal(r.body.user.ai.model, "gpt-6.5-nova", "a model that isn't in the configured list but is live is accepted");
  r = await a("PUT", "/api/me/ai", { model: "gpt-6.1-terra" });
  r = await a("PUT", "/api/me/ai", { model: "tts-2" });
  assert.equal(r.body.error.code, "invalid_model");
  r = await a("PUT", "/api/me/ai", { model: "claude-opus-5-5" });
  assert.equal(r.body.error.code, "invalid_model", "models belong to their provider");

  fakeReply = () => ({ recipes: [{ name: "Shakshuka", kind: "egg", pitch: "Quick.", time: 20, servings: 2, ingredients: ["4 eggs", "tomatoes"], steps: ["Simmer.", "Add eggs."] }] });
  r = await a("POST", "/api/ai/suggest", { pref: "" });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.recipes[0].name, "Shakshuka");
  let call = fakeCalls.at(-1);
  assert.equal(call.path, "/oa/responses");
  assert.equal(call.key, "sk-proj-openaikey-openaikey-1111");
  assert.equal(call.body.model, "gpt-6.1-terra");
  assert.equal(call.body.input.at(-1).content.at(-1).type, "input_text");

  // Photos go as input_image data URLs.
  fakeReply = () => ({ seen: ["eggs"], matches: [], ideas: [] });
  r = await a("POST", "/api/ai/fridge", { have: "", images: [{ type: "image/jpeg", data: JPEG.toString("base64") }] });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.match(fakeCalls.at(-1).body.input.at(-1).content[0].image_url, /^data:image\/jpeg;base64,/);

  // Grok: its own key; the OpenAI key is kept for when you switch back.
  r = await a("PUT", "/api/me/ai", { provider: "xai", apiKey: "xai-grokkey-grokkey-grokkey-2222" });
  assert.equal(r.body.user.ai.provider, "xai");
  assert.equal(r.body.user.ai.model, "grok-4.7", "the configured default, while the provider still offers it");
  assert.deepEqual(r.body.user.ai.providers.find((p) => p.id === "xai").models, ["grok-5", "grok-4.7", "grok-4.6"]);
  fakeReply = () => ({ recipes: [] });
  await a("POST", "/api/ai/suggest", {});
  call = fakeCalls.at(-1);
  assert.equal(call.path, "/xai/responses");
  assert.equal(call.key, "xai-grokkey-grokkey-grokkey-2222");
  r = await a("PUT", "/api/me/ai", { provider: "openai" });
  assert.equal(r.body.user.ai.last4, "1111", "OpenAI key kept");
  assert.equal(r.body.user.ai.model, "gpt-6.1-terra", "OpenAI model kept");
  // Removing a key affects only that provider.
  r = await a("DELETE", "/api/me/ai", { provider: "xai" });
  const xai = r.body.user.ai.providers.find((p) => p.id === "xai"), oa = r.body.user.ai.providers.find((p) => p.id === "openai");
  assert.equal(xai.hasOwnKey, false);
  assert.equal(oa.hasOwnKey, true);
  assert.ok(!JSON.stringify(r.body).includes("grokkey") && !JSON.stringify(r.body).includes("openaikey"), "keys never returned");

  // Out of credit on OpenAI is reported as such.
  await a("PUT", "/api/me/ai", { apiKey: "sk-noquota-00000000000000000000" });
  r = await a("POST", "/api/ai/suggest", {});
  assert.equal(r.body.error.code, "ai_no_credit");
});

test("recipe AI: Ask and live follow the provider; pictures and video are premium", { skip }, async () => {
  const a = client();
  let r = await a("POST", "/api/auth/login", { email: "ai@example.com", password: "password1" });
  assert.equal(r.status, 200);
  const st = await a("GET", "/api/state");
  const rec = st.body.recipes.find((x) => x.steps.length >= 2);

  // Claude: Ask works; live needs OpenAI.
  await a("PUT", "/api/me/ai", { provider: "anthropic", apiKey: "sk-ant-api03-userkey-userkey-userkey-1234" });
  fakeReply = () => ({ answer: "Sure, use 300 g.", recipe: { ...rec, servings: 6, ingredients: ["300 g pasta"], steps: rec.steps } });
  r = await a("POST", "/api/ai/ask", { recipeId: rec.id, question: "For 6 people", history: [{ q: "hi", a: "hello" }] });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.answer, "Sure, use 300 g.");
  assert.equal(r.body.draft.servings, 6, "a change comes back as a draft to preview");
  assert.match(fakeCalls.at(-1).body.messages[0].content.at(-1).text, /Q: hi[\s\S]*Their question: For 6 people/);
  fakeReply = () => ({ answer: "About 10 minutes.", recipe: null });
  r = await a("POST", "/api/ai/ask", { recipeId: rec.id, question: "How long?" });
  assert.equal(r.body.draft, null);
  r = await a("POST", "/api/ai/live", { recipeId: rec.id });
  assert.equal(r.body.error.code, "ai_no_live");
  r = await a("POST", "/api/ai/transform", { recipeId: rec.id, mode: "scale", value: "4" });
  assert.equal(r.status, 400, "servings and swaps moved into Ask");

  // OpenAI: the live session, with a short-lived key only.
  await a("PUT", "/api/me/ai", { provider: "openai", apiKey: "sk-proj-openaikey-openaikey-1111" });
  r = await a("POST", "/api/ai/live", { recipeId: rec.id, step: 1 });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.secret, "ek_test");
  assert.match(r.body.callUrl, /\/oa\/realtime\/calls$/);
  assert.match(fakeCalls.at(-1).body.session.instructions, /step 2/);
  assert.ok(!JSON.stringify(r.body).includes("openaikey"), "the API key stays on the server");

  // Premium status, whatever the AI provider (back on Claude, which makes no pictures itself).
  await a("PUT", "/api/me/ai", { provider: "anthropic" });
  r = await a("GET", "/api/premium");
  assert.equal(r.body.state, "active");
  assert.deepEqual(r.body.features, ["images", "video"]);
  assert.deepEqual(r.body.usage.images, { used: 3, limit: 100 });
  assert.ok(!JSON.stringify(r.body).includes(SUB_KEY), "the subscription key stays on the server");

  // A step picture comes from the premium service, with the subscription key.
  const before = fakeCalls.length;
  r = await a("POST", "/api/ai/step-image", { recipeId: rec.id, step: 1 });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.recipe.stepPhotos[1], r.body.photo);
  assert.equal(r.body.recipe.stepPhotos[0], null);
  const img = premiumCalls.at(-1);
  assert.equal(img.path, "/v1/images");
  assert.equal(img.auth, `Bearer ${SUB_KEY}`);
  assert.match(img.body.prompt, /step 2 of/);
  assert.equal(fakeCalls.length, before, "no AI provider is asked for pictures");
  assert.equal((await a("GET", `/api/photos/${r.body.photo}`)).status, 200);
  r = await a("POST", "/api/ai/step-image", { recipeId: rec.id, step: 99 });
  assert.equal(r.status, 400);

  // Changing the steps clears their pictures (they'd no longer match).
  const cur = (await a("GET", "/api/state")).body.recipes.find((x) => x.id === rec.id);
  r = await a("PUT", `/api/recipes/${rec.id}`, { ...cur, steps: [...cur.steps, "Serve."] });
  assert.equal(r.body.recipe.stepPhotos, undefined);

  // A video that's ready on the second check, stored and served in byte ranges.
  r = await a("POST", "/api/ai/video", { recipeId: rec.id });
  assert.equal(r.body.recipe.video.status, "pending", JSON.stringify(r.body));
  assert.equal(premiumCalls.at(-1).path, "/v1/videos");
  r = await a("GET", `/api/ai/video/${rec.id}`);
  assert.equal(r.body.recipe.video.status, "pending");
  r = await a("GET", `/api/ai/video/${rec.id}`);
  assert.equal(r.body.recipe.video.status, "done", JSON.stringify(r.body));
  const vid = r.body.recipe.video.id;
  r = await a("GET", `/api/videos/${vid}`, undefined, { headers: { range: "bytes=10-19" } });
  assert.equal(r.status, 206);
  assert.equal(r.headers.get("content-range"), "bytes 10-19/1000");
  assert.deepEqual([...r.body], [...CLIP.subarray(10, 20)]);
  r = await a("GET", `/api/videos/${vid}`);
  assert.equal(r.body.length, 1000);

  // What the service says reaches the app as clear errors.
  premiumMode = "limit";
  r = await a("POST", "/api/ai/step-image", { recipeId: rec.id, step: 0 });
  assert.equal(r.body.error.code, "premium_limit");
  premiumMode = "images-only";
  assert.deepEqual((await a("GET", "/api/premium?fresh=1")).body.features, ["images"]);
  r = await a("POST", "/api/ai/video", { recipeId: rec.id });
  assert.equal(r.body.error.code, "premium_not_in_plan");
  premiumMode = "inactive";
  assert.equal((await a("GET", "/api/premium?fresh=1")).body.state, "inactive");
  r = await a("POST", "/api/ai/step-image", { recipeId: rec.id, step: 0 });
  assert.equal(r.body.error.code, "premium_inactive");
  premiumMode = "invalid";
  assert.equal((await a("GET", "/api/premium?fresh=1")).body.state, "invalid");
  premiumMode = "active";
  assert.equal((await a("GET", "/api/premium?fresh=1")).body.state, "active");

  // Deleting the recipe deletes its video.
  await a("DELETE", `/api/recipes/${rec.id}`);
  assert.equal((await a("GET", `/api/videos/${vid}`)).status, 404);
});

test("link import: structured recipe + main photo, Claude fallback", { skip }, async () => {
  const a = client();
  await a("POST", "/api/auth/register", { email: "import@example.com", password: "password1" });
  let r = await a("POST", "/api/import/url", { url: process.env.SITE + "/redirect" });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.via, "structured");
  assert.equal(r.body.draft.name, "Spaghetti alla carbonara & pepe");
  assert.equal(r.body.draft.time, 25);
  assert.ok(r.body.photo, "main photo stored");
  assert.equal((await a("GET", `/api/photos/${r.body.photo}`)).status, 200);
  // Page without structured data and no key: helpful error.
  r = await a("POST", "/api/import/url", { url: process.env.SITE + "/plain" });
  assert.equal(r.body.error.code, "no_structured_recipe");
  // With a key, Claude reads the page text.
  await a("PUT", "/api/me/ai", { apiKey: "sk-ant-api03-importkey-importkey-0000" });
  fakeReply = () => ({ name: "Pasta al pomodoro", kind: "pasta", time: 15, servings: 2, ingredients: ["200 g pasta", "passata"], steps: ["Cuoci."] });
  r = await a("POST", "/api/import/url", { url: process.env.SITE + "/plain" });
  assert.equal(r.body.via, "ai");
  assert.equal(r.body.draft.name, "Pasta al pomodoro");
  r = await a("POST", "/api/import/url", { url: "file:///etc/passwd" });
  assert.equal(r.status, 400);
});

test("shopping list: add, edit and remove items; edit and hide recipe items", { skip }, async () => {
  const a = client();
  await a("POST", "/api/auth/register", { email: "shopper@example.com", password: "password1" });
  const week = new Date().toISOString().slice(0, 10);
  let r = await a("POST", "/api/shop/extras", { week, text: "2 l milk" });
  assert.equal(r.status, 200);
  const id = r.body.id;
  r = await a("POST", "/api/shop/extras", { week: "nope", text: "x" });
  assert.equal(r.status, 400);
  r = await a("PATCH", `/api/shop/extras/${id}`, { text: "1 l oat milk" });
  assert.equal(r.status, 200);
  await a("PUT", "/api/shop/overrides", { key: `${week}|miso`, text: "200 g white miso" });
  await a("PUT", "/api/shop/overrides", { key: `${week}|tofu`, hidden: true });
  r = await a("GET", "/api/state");
  assert.deepEqual(r.body.extras[week], [{ id, text: "1 l oat milk" }]);
  assert.deepEqual(r.body.overrides[`${week}|miso`], { text: "200 g white miso", hidden: false });
  assert.equal(r.body.overrides[`${week}|tofu`].hidden, true);
  // Another user can't touch these.
  const b = client();
  await b("POST", "/api/auth/register", { email: "other@example.com", password: "password1" });
  r = await b("PATCH", `/api/shop/extras/${id}`, { text: "hijack" });
  assert.equal(r.status, 404);
  // Restore and delete.
  await a("PUT", "/api/shop/overrides", { key: `${week}|miso`, text: null });
  await a("DELETE", `/api/shop/extras/${id}`);
  r = await a("GET", "/api/state");
  assert.equal(r.body.extras[week], undefined);
  assert.equal(r.body.overrides[`${week}|miso`], undefined);
});

test("shopping list: item photos follow the item name and survive photo cleanup", { skip }, async () => {
  const a = client(), b = client();
  // Sign-ups are rate limited per address, so reuse the two accounts from the previous test.
  await a("POST", "/api/auth/login", { email: "shopper@example.com", password: "password1" });
  await b("POST", "/api/auth/login", { email: "other@example.com", password: "password1" });
  const mine = (await a("POST", "/api/photos", undefined, { raw: JPEG, type: "image/jpeg" })).body.id;
  const theirs = (await b("POST", "/api/photos", undefined, { raw: JPEG, type: "image/jpeg" })).body.id;
  let r = await a("PUT", "/api/shop/photos", { name: " Milk ", photo: mine });
  assert.equal(r.status, 200);
  r = await a("PUT", "/api/shop/photos", { name: "eggs", photo: theirs });
  assert.equal(r.status, 400);
  r = await a("GET", "/api/state");
  assert.deepEqual(r.body.itemPhotos, { milk: mine });
  // Old enough to be cleaned up, but in use: it must stay.
  await sql`update photos set created_at = now() - interval '3 days' where id = ${mine}`;
  const { purgeOrphanPhotos } = await import("../src/routes/recipes.js");
  await purgeOrphanPhotos();
  r = await a("GET", `/api/photos/${mine}`);
  assert.equal(r.status, 200);
  await a("PUT", "/api/shop/photos", { name: "milk", photo: null });
  r = await a("GET", "/api/state");
  assert.deepEqual(r.body.itemPhotos, {});
});

test("account picture: own photo, Gravatar setting, and cleanup keeps it", { skip }, async () => {
  const a = client(), b = client();
  await a("POST", "/api/auth/login", { email: "shopper@example.com", password: "password1" });
  await b("POST", "/api/auth/login", { email: "other@example.com", password: "password1" });
  let r = await a("GET", "/api/me");
  assert.deepEqual(r.body.user.avatar, { photo: null, source: null, gravatar: true, gravatarAvailable: false });
  const mine = (await a("POST", "/api/photos", undefined, { raw: JPEG, type: "image/jpeg" })).body.id;
  const theirs = (await b("POST", "/api/photos", undefined, { raw: JPEG, type: "image/jpeg" })).body.id;
  r = await a("PUT", "/api/me/avatar", { photo: theirs });
  assert.equal(r.status, 400);
  r = await a("PUT", "/api/me/avatar", { photo: mine, gravatar: false });
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.user.avatar, { photo: mine, source: "photo", gravatar: false, gravatarAvailable: false });
  await sql`update photos set created_at = now() - interval '3 days' where id = ${mine}`;
  const { purgeOrphanPhotos } = await import("../src/routes/recipes.js");
  await purgeOrphanPhotos();
  assert.equal((await a("GET", `/api/photos/${mine}`)).status, 200);
  // Removing the picture deletes the photo.
  r = await a("PUT", "/api/me/avatar", { photo: null, gravatar: true });
  assert.equal(r.body.user.avatar.photo, null);
  assert.equal((await a("GET", `/api/photos/${mine}`)).status, 404);
});
