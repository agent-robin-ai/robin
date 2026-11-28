import { test } from "node:test";
import assert from "node:assert/strict";
import { pickRepos, repoDir, repoMentions } from "./settings.ts";

const row = (name: string, slack: string[] = [], linear: string[] = []) => ({
  name, base_branch: "main", setup_command: "", slack_channels: JSON.stringify(slack), linear_teams: JSON.stringify(linear), snapshot: "s", snapshot_at: null, snapshot_job: null,
});
const envWith = (rows: unknown[]) => ({ DB: { prepare: () => ({ all: async () => ({ results: rows }) }) } }) as any;

const API = "supergrow/supergrow-ai-api";
const FE = "supergrow/supergrow-ai-fe";
const two = envWith([row(API, ["C_ALERTS", "C_BILLING"], ["ENG"]), row(FE, ["C_BILLING"])]);

test("every repo= mention counts, in order, and unknown names are reported", async () => {
  const r = await pickRepos(two, "C_ALERTS", `look at this\nrepo=${FE} and REPO=${API.toUpperCase()} repo=acme/nope`);
  assert.deepEqual(r.repos.map((x) => x.name), [FE, API]);
  assert.deepEqual(r.unknown, ["acme/nope"]);
});

test("without mentions, all repos mapped to the channel or team are used", async () => {
  assert.deepEqual((await pickRepos(two, "C_BILLING", "checkout is broken")).repos.map((x) => x.name), [API, FE]);
  assert.deepEqual((await pickRepos(two, "ENG", "x")).repos.map((x) => x.name), [API]);
  assert.deepEqual((await pickRepos(two, "C_OTHER", "x")).repos, []);
});

test("a single configured repo is the default", async () => {
  assert.deepEqual((await pickRepos(envWith([row(API)]), "C_OTHER", "x")).repos.map((x) => x.name), [API]);
});

test("repo helpers", () => {
  assert.deepEqual(repoMentions("repo=a/b, repo: c/d"), ["a/b", "c/d"]);
  assert.equal(repoDir(FE), "~/work/supergrow-ai-fe");
});
