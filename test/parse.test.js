import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { parseRecipe, isoMinutes, metaImage, decodeEntities } from "../src/import/parse.js";
import { isPrivateIp } from "../src/import/fetch.js";

const html = readFileSync(new URL("./fixtures/recipe-page.html", import.meta.url), "utf8");

test("reads a schema.org Recipe nested in @graph", () => {
  const r = parseRecipe(html, "https://example.com/ricette/carbonara");
  assert.equal(r.name, "Spaghetti alla carbonara & pepe");
  assert.equal(r.time, 25);
  assert.equal(r.servings, 4);
  assert.equal(r.ingredients.length, 5);
  assert.deepEqual(r.steps, [
    "Taglia il guanciale a listarelle e rosolalo in padella.",
    "Sbatti i tuorli con il pecorino e il pepe.",
    "Cuoci la pasta, scolala e mantecala fuori dal fuoco con le uova.",
  ]);
  assert.equal(r.image, "https://example.com/img/carbonara.jpg");
});

test("returns null when a page has no recipe", () => {
  assert.equal(parseRecipe("<html><body>hello</body></html>", "https://example.com"), null);
});

test("falls back to og:image", () => {
  assert.equal(metaImage(html, "https://example.com/a/b"), "https://example.com/img/og-fallback.jpg");
});

test("ISO 8601 durations", () => {
  assert.equal(isoMinutes("PT1H20M"), 80);
  assert.equal(isoMinutes("PT45M"), 45);
  assert.equal(isoMinutes("P1DT2H"), 1560);
  assert.equal(isoMinutes("soon"), null);
});

test("HTML entities", () => {
  assert.equal(decodeEntities("Tom &amp; Jerry&#39;s &#x1F35D;"), "Tom & Jerry's 🍝");
});

test("private addresses are refused for link import", () => {
  for (const ip of ["127.0.0.1", "10.1.2.3", "192.168.1.10", "172.20.0.5", "169.254.169.254", "100.64.0.1", "::1", "fd00::1", "::ffff:127.0.0.1", "0.0.0.0"]) {
    assert.equal(isPrivateIp(ip), true, ip);
  }
  for (const ip of ["93.184.216.34", "8.8.8.8", "2606:4700:4700::1111"]) assert.equal(isPrivateIp(ip), false, ip);
});
