import { test } from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { handleGithubHook, parseClosedPr, verifySignature, withoutClosedPrs } from "./githubhook.ts";

const SECRET = "shh-github";
const sign = (body: string, secret = SECRET) => `sha256=${createHmac("sha256", secret).update(body).digest("hex")}`;
const URL1 = "https://github.com/acme/api/pull/7";
const closed = (merged: boolean) => JSON.stringify({ action: "closed", pull_request: { html_url: URL1, merged } });

test("accepts GitHub's signature and rejects a wrong, missing, or unsigned one", async () => {
  const body = closed(true);
  assert.equal(await verifySignature(SECRET, body, sign(body)), true);
  assert.equal(await verifySignature(SECRET, body, sign(body, "other")), false);
  assert.equal(await verifySignature(SECRET, `${body} `, sign(body)), false);
  assert.equal(await verifySignature(SECRET, body, null), false);
  assert.equal(await verifySignature("", body, sign(body, "")), false); // no secret configured
});

test("parses a closed or merged pull_request event and ignores everything else", () => {
  assert.deepEqual(parseClosedPr("pull_request", closed(true)), { url: URL1, merged: true });
  assert.deepEqual(parseClosedPr("pull_request", closed(false)), { url: URL1, merged: false });
  assert.equal(parseClosedPr("pull_request", JSON.stringify({ action: "opened", pull_request: { html_url: URL1 } })), null);
  assert.equal(parseClosedPr("push", closed(true)), null);
  assert.equal(parseClosedPr("ping", JSON.stringify({ zen: "hi" })), null);
  assert.equal(parseClosedPr("pull_request", "not json"), null);
});

test("a closed PR ends 'PR open', and a stale copy of prs cannot bring it back", () => {
  // The workflow's later rest step still carries the closed PR and pr_open.
  const stale = { status: "pr_open" as const, prs: { "acme/api": URL1 }, prUrl: URL1, closedPrs: [URL1] };
  assert.deepEqual(withoutClosedPrs(stale), { status: "done", prs: {}, prUrl: undefined, closedPrs: [URL1] });
  // Another PR is still open: it becomes primary and the status stays.
  const two = { ...stale, prs: { "acme/api": URL1, "acme/web": "https://github.com/acme/web/pull/3" } };
  assert.deepEqual(withoutClosedPrs(two), { ...two, prs: { "acme/web": "https://github.com/acme/web/pull/3" }, prUrl: "https://github.com/acme/web/pull/3" });
  // Work in progress keeps its status.
  assert.equal(withoutClosedPrs({ ...stale, status: "fixing" as const }).status, "fixing");
});

test("the webhook rejects unsigned requests and ignores events it does not use", async () => {
  const env = { GITHUB_WEBHOOK_SECRET: SECRET, DB: { prepare: () => ({ bind: () => ({ first: async () => null }) }) } } as any;
  const post = (body: string, headers: Record<string, string>) => handleGithubHook(new Request("https://robin.test/webhooks/github", { method: "POST", body, headers }), env);
  const body = closed(true);
  assert.equal((await post(body, { "X-GitHub-Event": "pull_request" })).status, 401);
  assert.equal((await post(body, { "X-GitHub-Event": "pull_request", "X-Hub-Signature-256": sign(body, "other") })).status, 401);
  assert.equal((await handleGithubHook(new Request("https://robin.test/webhooks/github", { method: "POST", body, headers: { "X-Hub-Signature-256": sign(body) } }), { ...env, GITHUB_WEBHOOK_SECRET: "" })).status, 401);
  const ping = JSON.stringify({ zen: "hi" });
  assert.equal((await post(ping, { "X-GitHub-Event": "ping", "X-Hub-Signature-256": sign(ping) })).status, 204);
  // A PR no session knows about.
  assert.equal((await post(body, { "X-GitHub-Event": "pull_request", "X-Hub-Signature-256": sign(body) })).status, 204);
});
