import { test } from "node:test";
import assert from "node:assert/strict";
import { currentUser, hashPassword, normalizeEmail, sealSession, verifyPassword } from "./auth.ts";

const users = new Map<string, { email: string; name: string; password: string; verified_at: string | null }>();
// Answers only the one query currentUser makes: SELECT * FROM users WHERE email = ?
const DB = { prepare: () => ({ bind: (email: string) => ({ first: async () => users.get(email) ?? null }) }) };
const env = { ENCRYPTION_KEY: Buffer.alloc(32, 7).toString("base64"), ALLOWED_EMAIL_DOMAINS: "example.com", DB } as any;
const req = (cookie?: string, url = "https://robin.example.com/api/me") => new Request(url, { headers: cookie ? { Cookie: cookie } : {} });

test("passwords hash with a salt and verify", async () => {
  const a = await hashPassword("correct horse battery");
  const b = await hashPassword("correct horse battery");
  assert.notEqual(a, b);
  assert.equal(await verifyPassword("correct horse battery", a), true);
  assert.equal(await verifyPassword("correct horse batterY", a), false);
});

test("only @example.com addresses can sign up", () => {
  assert.equal(normalizeEmail(env, "  Ana@Example.com "), "ana@example.com");
  assert.throws(() => normalizeEmail(env, "ana@gmail.com"), /@example\.com/);
  assert.throws(() => normalizeEmail(env, "ana@evil-example.com"), /@example\.com/);
  assert.throws(() => normalizeEmail(env, "ana@example.com.evil.com"), /@example\.com/);
  assert.throws(() => normalizeEmail(env, "not-an-email"), /valid email/);
});

test("a session works for a verified user and stops after a password change", async () => {
  const hash = await hashPassword("first password 123");
  users.set("ana@example.com", { email: "ana@example.com", name: "Ana", password: hash, verified_at: "2026-01-01" });
  const s = await sealSession(env, "ana@example.com", hash);
  assert.equal((await currentUser(req(`robin_session=${s}`), env))?.name, "Ana");

  users.get("ana@example.com")!.password = await hashPassword("second password 456");
  assert.equal(await currentUser(req(`robin_session=${s}`), env), null);
});

test("forged, unverified, and deleted sessions are rejected", async () => {
  const hash = await hashPassword("password for bob");
  users.set("bob@example.com", { email: "bob@example.com", name: "Bob", password: hash, verified_at: null });
  const s = await sealSession(env, "bob@example.com", hash);
  assert.equal(await currentUser(req(`robin_session=${s}`), env), null, "unverified");

  users.get("bob@example.com")!.verified_at = "2026-01-01";
  const [body, sig] = s.split(".");
  const forged = Buffer.from(JSON.stringify({ email: "ana@example.com", pwv: "x", exp: Date.now() + 1e9 })).toString("base64url");
  assert.equal(await currentUser(req(`robin_session=${forged}.${sig}`), env), null, "forged body");
  assert.equal(await currentUser(req(`robin_session=${body}.AAAA`), env), null, "bad signature");

  users.delete("bob@example.com");
  assert.equal(await currentUser(req(`robin_session=${s}`), env), null, "deleted user");
});

test("dev mode signs in only on localhost", async () => {
  const dev = { ...env, DEV_MODE: "true" };
  assert.equal((await currentUser(req(undefined, "http://localhost:5173/api/me"), dev))?.email, "dev@localhost");
  assert.equal(await currentUser(req(undefined, "https://abc.trycloudflare.com/api/me"), dev), null);
  assert.equal(await currentUser(req(undefined, "http://localhost:5173/api/me"), env), null);
});

test("without ALLOWED_EMAIL_DOMAINS nobody can sign up", () => {
  assert.throws(() => normalizeEmail({ ...env, ALLOWED_EMAIL_DOMAINS: undefined }, "ana@example.com"), /ALLOWED_EMAIL_DOMAINS/);
  assert.throws(() => normalizeEmail({ ...env, ALLOWED_EMAIL_DOMAINS: " , " }, "ana@example.com"), /ALLOWED_EMAIL_DOMAINS/);
});
