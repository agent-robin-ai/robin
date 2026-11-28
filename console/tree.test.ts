import { test } from "node:test";
import assert from "node:assert/strict";
import { buildTree, logLines } from "./tree.ts";

test("nests subagent events under the Task call that started them", () => {
  const ev = (id: number, event: any) => ({ id, at: "", stage: "triage", event });
  const rows = [
    ev(1, { type: "system", subtype: "init", session_id: "s" }),
    ev(2, { type: "assistant", parent_tool_use_id: null, message: { content: [{ type: "tool_use", id: "t1", name: "Task", input: { subagent_type: "triager", description: "triage alert" } }] } }),
    ev(3, { type: "assistant", parent_tool_use_id: "t1", message: { content: [{ type: "tool_use", id: "g1", name: "Grep", input: { pattern: "x" } }] } }),
    ev(4, { type: "assistant", parent_tool_use_id: "t1", message: { content: [{ type: "tool_use", id: "t2", name: "Agent", input: { subagent_type: "investigator" } }] } }),
    ev(5, { type: "user", parent_tool_use_id: null, message: { content: [{ type: "tool_result", tool_use_id: "t1", content: "done" }] } }),
    ev(6, { type: "result", parent_tool_use_id: null, result: "ok" }),
  ];
  const { nodes, roots } = buildTree(rows);
  assert.deepEqual(roots, ["stage:triage"]);
  assert.deepEqual(nodes.get("stage:triage")!.children, ["t1"]);
  assert.deepEqual(nodes.get("t1")!.children, ["t2"]);
  assert.equal(nodes.get("t1")!.label, "triager · triage alert");
  assert.equal(nodes.get("t1")!.status, "done");
  assert.equal(nodes.get("t2")!.status, "running");
  assert.equal(nodes.get("stage:triage")!.status, "done");
  assert.deepEqual(nodes.get("t1")!.rows, [3, 4]);
});

test("logLines folds tool results into their calls and filters to a focused subtree", () => {
  const ev = (id: number, stage: string, event: any) => ({ id, at: `t${id}`, stage, event });
  const rows = [
    ev(1, "user", { type: "user_message", text: "hi" }),
    ev(2, "triage", { type: "assistant", parent_tool_use_id: null, message: { content: [{ type: "text", text: "looking" }, { type: "tool_use", id: "t1", name: "Task", input: { subagent_type: "triager", description: "scope it" } }] } }),
    ev(3, "triage", { type: "assistant", parent_tool_use_id: "t1", message: { content: [{ type: "tool_use", id: "g1", name: "Read", input: { file_path: "/home/user/work/robin/src/a.ts" } }] } }),
    ev(4, "triage", { type: "user", parent_tool_use_id: "t1", message: { content: [{ type: "tool_result", tool_use_id: "g1", content: "no such file", is_error: true }] } }),
    ev(5, "peer", { type: "peer_say", text: "posted" }),
  ];
  const { nodes } = buildTree(rows.filter((r) => r.stage !== "peer" && r.stage !== "user"));

  const all = logLines(rows, nodes, null);
  assert.deepEqual(all.map((l) => [l.key, l.kind, l.depth, l.text]), [
    ["2-0", "text", 0, "looking"],
    ["2-1", "delegate", 0, "triager · scope it"],
    ["3-0", "tool", 1, "robin/src/a.ts"],
  ]);
  assert.equal(all[2].detail, "no such file");
  assert.equal(all[2].error, true);

  const focused = logLines(rows, nodes, "t1");
  assert.deepEqual(focused.map((l) => [l.key, l.tool, l.at]), [["3-0", "Read", "t3"]]);
});
