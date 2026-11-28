import { test } from "node:test";
import assert from "node:assert/strict";
import { quote } from "./demo-bugs.ts";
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
