import { test } from "node:test";
import assert from "node:assert/strict";
import { alertFingerprint, lineStats, parseDecision, parseMode, slackAlertText, splitCompleteLines } from "./events.ts";

test("same alert with different ids and counts has one fingerprint", () => {
  const a = alertFingerprint("C1", "[prod] TypeError in checkout (event 8f3a9c21d) — 12 users\nstack...");
  const b = alertFingerprint("C1", "[prod] TypeError in checkout (event 77be01f9a) — 340 users");
  const c = alertFingerprint("C1", "[prod] Timeout in billing worker");
  assert.equal(a, b);
  assert.notEqual(a, c);
  assert.notEqual(a, alertFingerprint("C2", "[prod] TypeError in checkout (event 8f3a9c21d)"));
});

test("mode and decision parsing", () => {
  assert.equal(parseMode("@robin fix this please"), "fix");
  assert.equal(parseMode("@robin can you explain how billing works"), "docs");
  assert.equal(parseMode("@robin look at this"), "triage");
  assert.equal(parseMode("checkout returns 500 for EU customers"), "triage");
  assert.equal(parseMode("hey @robin"), "docs");
  assert.equal(parseMode("what does the repo do?"), "docs");
  assert.equal(parseDecision("yes"), "fix");
  assert.equal(parseDecision("Go ahead"), "fix");
  assert.equal(parseDecision("I'll fix it"), "self");
  assert.equal(parseDecision("what is the root cause?"), null);
});

test("splitCompleteLines keeps the partial tail and counts bytes", () => {
  const r = splitCompleteLines('{"a":"é"}\n{"b":1}\n{"c":');
  assert.deepEqual(r.lines, ['{"a":"é"}', '{"b":1}']);
  assert.equal(r.consumedBytes, new TextEncoder().encode('{"a":"é"}\n{"b":1}\n').length);
  assert.deepEqual(splitCompleteLines('{"partial"'), { lines: [], consumedBytes: 0 });
});

test("lineStats counts added and removed lines", () => {
  assert.deepEqual(lineStats("a\nb\nc\n", "a\nB\nc\nd\n"), { additions: 2, deletions: 1 });
  assert.deepEqual(lineStats("", "x\ny"), { additions: 2, deletions: 0 });
  assert.deepEqual(lineStats("x\ny\n", ""), { additions: 0, deletions: 2 });
  assert.deepEqual(lineStats("same\n", "same\n"), { additions: 0, deletions: 0 });
});

test("slackAlertText keeps every part of a Sentry alert once", () => {
  const raw = {
    attachments: [{ title: "TypeError: x is undefined", title_link: "https://sentry.io/issues/1", text: "checkout.ts in createCheckout", fields: [{ title: "environment", value: "production" }] }],
    blocks: [{ type: "section", text: { type: "mrkdwn", text: "TypeError: x is undefined" } }, { type: "context", elements: [{ type: "mrkdwn", text: "Events: 12" }] }],
  };
  assert.equal(
    slackAlertText(raw, "New issue"),
    "New issue\nTypeError: x is undefined\nhttps://sentry.io/issues/1\ncheckout.ts in createCheckout\nenvironment: production\nEvents: 12",
  );
});
