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

function listen(srv) { return new Promise((r) => srv.listen(0, "127.0.0.1", () => r(srv.address().port))); }

before(async () => {
  if (skip) return;
  // Fake Anthropic Messages API.
  fake = http.createServer(async (req, res) => {
    let body = ""; for await (const c of req) body += c;
    const parsed = JSON.parse(body);
    fakeCalls.push({ key: req.headers["x-api-key"], body: parsed });
    if (req.headers["x-api-key"] === "sk-ant-bad-key-000000000000000000000") { res.writeHead(401); return res.end(JSON.stringify({ error: { message: "invalid x-api-key" } })); }
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ content: [{ type: "text", text: JSON.stringify(fakeReply(parsed)) }], stop_reason: "end_turn" }));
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
  const [row] = await sql`select ai_key_enc from users where email = 'ai@example.com'`;
  assert.ok(!row.ai_key_enc.includes("userkey"), "key encrypted at rest");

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
  assert.equal(r.body.via, "claude");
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
