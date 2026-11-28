import { test } from "node:test";
import assert from "node:assert/strict";
import { buildTree } from "./tree.ts";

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
