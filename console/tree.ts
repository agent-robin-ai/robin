// Builds the delegation tree from Claude Code stream-json events.
// A subagent's messages carry parent_tool_use_id = the id of the Task/Agent tool call that started it.

export type Row = { id: number; at: string; stage: string; event: any };

export type AgentNode = {
  id: string;
  label: string;
  parent: string | null;
  children: string[];
  status: "running" | "done" | "error";
  rows: number[];
};

const DELEGATE = new Set(["Task", "Agent"]);

export const nodeOf = (r: Row) => r.event?.parent_tool_use_id ?? `stage:${r.stage}`;

export function buildTree(rows: Row[]) {
  const nodes = new Map<string, AgentNode>();
  const roots: string[] = [];
  const ensure = (id: string, label: string, parent: string | null) => {
    let n = nodes.get(id);
    if (!n) {
      n = { id, label, parent, children: [], status: "running", rows: [] };
      nodes.set(id, n);
      if (parent) nodes.get(parent)?.children.push(id);
      else roots.push(id);
    }
    return n;
  };

  for (const r of rows) {
    const e = r.event;
    const owner = nodeOf(r);
    if (owner.startsWith("stage:")) ensure(owner, r.stage === "peer" ? "Robin → thread" : `orchestrator · ${r.stage}`, null);
    nodes.get(owner)?.rows.push(r.id);

    for (const c of e?.message?.content ?? []) {
      if (e.type === "assistant" && c.type === "tool_use" && DELEGATE.has(c.name)) {
        const who = c.input?.subagent_type ?? "subagent";
        ensure(c.id, `${who}${c.input?.description ? ` · ${c.input.description}` : ""}`, owner);
      }
      if (e.type === "user" && c.type === "tool_result" && nodes.has(c.tool_use_id)) {
        nodes.get(c.tool_use_id)!.status = c.is_error ? "error" : "done";
      }
    }
    if (e?.type === "result" && owner.startsWith("stage:")) {
      nodes.get(owner)!.status = e.is_error ? "error" : "done";
    }
  }
  return { nodes, roots };
}

// The node and every node delegated from it, at any depth.
export function subtree(nodes: Map<string, AgentNode>, id: string, out = new Set<string>()) {
  out.add(id);
  for (const c of nodes.get(id)?.children ?? []) subtree(nodes, c, out);
  return out;
}

export function depthOf(nodes: Map<string, AgentNode>, id: string) {
  let d = 0;
  for (let n = nodes.get(id); n?.parent; n = nodes.get(n.parent)) d++;
  return d;
}

export type LogLine = { key: string; at: string; first: boolean; depth: number; kind: string; text: string };

// The Investigation log: Robin's own steps (not the thread), optionally only one agent's subtree.
export function logLines(rows: Row[], nodes: Map<string, AgentNode>, focus: string | null): LogLine[] {
  const keep = focus ? subtree(nodes, focus) : null;
  return rows
    .filter((r) => r.stage !== "peer" && r.stage !== "user" && (!keep || keep.has(nodeOf(r))))
    .flatMap((r) => {
      const depth = depthOf(nodes, nodeOf(r));
      return describe(r.event).map((l, i) => ({ key: `${r.id}-${i}`, at: r.at, first: i === 0, depth, ...l }));
    });
}

// One line per event for the log view.
export function describe(e: any): { kind: string; text: string }[] {
  if (e.type === "system" && e.subtype === "init") return [{ kind: "sys", text: `session started · ${e.model ?? ""}` }];
  if (e.type === "result") {
    const cost = e.total_cost_usd != null ? ` · $${e.total_cost_usd.toFixed(2)}` : "";
    return [{ kind: e.is_error ? "err" : "result", text: `finished in ${Math.round((e.duration_ms ?? 0) / 1000)}s · ${e.num_turns ?? "?"} turns${cost}` }];
  }
  if (e.type === "raw") return [{ kind: "sys", text: e.text }];
  if (e.type === "peer_say") return [{ kind: "say", text: e.text }];
  const out: { kind: string; text: string }[] = [];
  for (const c of e.message?.content ?? []) {
    if (c.type === "text" && c.text?.trim()) out.push({ kind: "text", text: c.text });
    else if (c.type === "thinking" && c.thinking) out.push({ kind: "think", text: c.thinking });
    else if (c.type === "tool_use") {
      const arg = c.input?.command ?? c.input?.file_path ?? c.input?.pattern ?? c.input?.description ?? "";
      out.push({ kind: DELEGATE.has(c.name) ? "delegate" : "tool", text: `${c.name}${arg ? ` ${String(arg).slice(0, 200)}` : ""}` });
    } else if (c.type === "tool_result") {
      const body = typeof c.content === "string" ? c.content : (c.content ?? []).map((x: any) => x.text ?? "").join("\n");
      out.push({ kind: c.is_error ? "err" : "out", text: body.slice(0, 600) });
    }
  }
  return out;
}
