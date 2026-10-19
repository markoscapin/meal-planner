import { test } from "node:test";
import assert from "node:assert/strict";

process.env.APP_SECRET ||= "test-secret-test-secret-test-secret-0123456789";
const { hashPassword, verifyPassword, encryptSecret, decryptSecret } = await import("../src/lib/security.js");
const { parseJsonReply } = await import("../src/ai/claude.js");

test("password hashing round trip", async () => {
  const h = await hashPassword("correct horse battery");
  assert.match(h, /^scrypt\$/);
  assert.equal(await verifyPassword("correct horse battery", h), true);
  assert.equal(await verifyPassword("wrong", h), false);
});

test("API keys are encrypted and authenticated", () => {
  const blob = encryptSecret("sk-ant-api03-secret");
  assert.ok(!blob.includes("secret"));
  assert.equal(decryptSecret(blob), "sk-ant-api03-secret");
  assert.throws(() => decryptSecret(blob, "a-different-secret-a-different-secret"));
  const parts = blob.split(".");
  parts[3] = Buffer.from("tampered").toString("base64");
  assert.throws(() => decryptSecret(parts.join(".")));
});

test("JSON replies are read tolerantly", () => {
  assert.deepEqual(parseJsonReply('{"a":1}'), { a: 1 });
  assert.deepEqual(parseJsonReply('Sure!\n```json\n{"a":2}\n```'), { a: 2 });
  assert.deepEqual(parseJsonReply('Here: {"a":3} done'), { a: 3 });
  assert.throws(() => parseJsonReply("no json here"));
});
