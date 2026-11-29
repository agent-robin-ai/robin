import { test } from "node:test";
import assert from "node:assert/strict";
import { digestWindow, quote } from "./demo-bugs.ts";
import { HttpError } from "./http-error.ts";

test("quote looks up plans case-insensitively", () => {
  assert.deepEqual(quote("Team", 5), { plan: "Team", seats: 5, monthly: 75 });
  assert.deepEqual(quote("enterprise", 5), { plan: "Enterprise", seats: 20, monthly: 640 });
});

test("quote rejects unknown plans and bad seat counts with a 400", () => {
  for (const [plan, seats] of [["Gold", 5], ["Team", NaN], ["Team", 0]] as const) {
    assert.throws(() => quote(plan, seats), (err) => err instanceof HttpError && err.status === 400);
  }
});

test("digestWindow returns the window from since for the given days", () => {
  assert.deepEqual(digestWindow("2026-11-21", 7), { from: "2026-11-21T00:00:00.000Z", to: "2026-11-28T00:00:00.000Z" });
});

test("digestWindow rejects bad since and days with a 400", () => {
  for (const [since, days] of [["", 7], ["not-a-date", 7], ["2026-11-21", NaN], ["2026-11-21", 1e12]] as const) {
    assert.throws(() => digestWindow(since, days), (err) => err instanceof HttpError && err.status === 400);
  }
});
