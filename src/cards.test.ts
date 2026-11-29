import { test } from "node:test";
import assert from "node:assert/strict";
import { findingsCard, prCard, shorten, splitCard, type FindingsCard } from "./cards.ts";

test("splitCard takes the trailing card block and keeps the report", () => {
  const raw = 'Summary — it breaks.\n\nRoot cause — here.\n\n```card\n{"summary":"Pricing fails","severity":"low","fixable":true}\n```\n';
  const { text, card } = splitCard<FindingsCard>(raw);
  assert.equal(text, "Summary — it breaks.\n\nRoot cause — here.");
  assert.deepEqual(card, { summary: "Pricing fails", severity: "low", fixable: true });
  assert.deepEqual(splitCard("no card here"), { text: "no card here", card: null });
  assert.equal(splitCard('text\n```card\n{bad json}\n```').card, null);
});

test("findingsCard shows buttons only for a fixable finding", () => {
  const b = [{ id: "peer_fix" as const, label: "Fix it", value: "t" }];
  const c = findingsCard({ summary: "Pricing fails", severity: "low", cause: "Case mismatch", where: "src/a.ts:13", confidence: "high", fixable: true }, "https://r/s/1", b);
  assert.equal(c.title, "🟢 Low · Pricing fails");
  assert.deepEqual(c.lines, ["**Cause:** Case mismatch"]);
  assert.equal(c.note, "`src/a.ts:13` · confidence high");
  assert.equal(c.buttons?.length, 1);
  assert.equal(findingsCard({ summary: "x", fixable: false }, "https://r/s/1", b).buttons, undefined);
});

test("prCard lists at most three changes and links each PR", () => {
  const c = prCard({ title: "Fix pricing", changes: ["a", "b", "c", "d"], tests: "20 pass" }, [{ repo: "o/robin", url: "https://github.com/o/robin/pull/2" }], "", "https://r/s/1");
  assert.equal(c.title, "✅ Opened a PR · Fix pricing");
  assert.equal(c.lines?.length, 3);
  assert.equal(c.links?.[0].label, "View PR #2");
});

test("shorten cuts long replies at a paragraph and links the rest", () => {
  const long = `${"a".repeat(800)}\n\n${"b".repeat(800)}`;
  const out = shorten(long, 1000, "https://r/s/1");
  assert.ok(out.startsWith("a".repeat(800)) && !out.includes("bbb"));
  assert.ok(out.endsWith("(https://r/s/1)"));
  assert.equal(shorten("short", 1000, "x"), "short");
});
