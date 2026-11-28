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

export type LogLine = {
  key: string;
  at: string;
  depth: number;
  kind: "text" | "think" | "tool" | "delegate" | "result" | "sys";
  tool?: string; // tool name, for the icon
  text: string; // one-line summary
  detail?: string; // the tool's output, shown on request
  error?: boolean;
};

// VM paths are long and the same in every row; show them relative to the workspace.
const rel = (p: unknown) => String(p ?? "").replace(/^(\/home\/[^/]+|~)\/work\//, "");
const firstLine = (t: string) => t.split("\n").find((l) => l.trim())?.trim() ?? "";
const resultText = (c: any) => (typeof c.content === "string" ? c.content : (c.content ?? []).map((x: any) => x.text ?? "").join("\n"));

export function toolSummary(name: string, input: any = {}): string {
  switch (name) {
    case "Bash": return firstLine(String(input.command ?? "")).slice(0, 200);
    case "Read": case "Edit": case "Write": case "NotebookEdit": return rel(input.file_path);
    case "Grep": return `"${input.pattern ?? ""}"${input.path ? ` in ${rel(input.path)}` : ""}`;
    case "Glob": return String(input.pattern ?? "");
    case "Task": case "Agent": return `${input.subagent_type ?? "subagent"}${input.description ? ` · ${input.description}` : ""}`;
    case "TodoWrite": return "Updated the checklist";
    case "WebFetch": return String(input.url ?? "");
    case "WebSearch": return String(input.query ?? "");
    default: {
      const arg = Object.values(input).find((v) => typeof v === "string");
      return arg ? firstLine(String(arg)).slice(0, 200) : "";
    }
  }
}

// The Investigation log: one row per step. A tool call carries its own output and error state,
// so raw tool results never show as rows. Optionally only one agent's subtree.
export function logLines(rows: Row[], nodes: Map<string, AgentNode>, focus: string | null): LogLine[] {
  const keep = focus ? subtree(nodes, focus) : null;
  const own = rows.filter((r) => r.stage !== "peer" && r.stage !== "user");
  const results = new Map<string, { text: string; error: boolean }>();
  for (const r of own) {
    for (const c of r.event?.message?.content ?? []) {
      if (c.type === "tool_result") results.set(c.tool_use_id, { text: resultText(c), error: !!c.is_error });
    }
  }
  return own
    .filter((r) => !keep || keep.has(nodeOf(r)))
    .flatMap((r) => {
      const depth = depthOf(nodes, nodeOf(r));
      const e = r.event;
      const line = (i: number, l: Omit<LogLine, "key" | "at" | "depth">): LogLine => ({ key: `${r.id}-${i}`, at: r.at, depth, ...l });
      if (e.type === "system" && e.subtype === "init") return [line(0, { kind: "sys", text: `Started${e.model ? ` · ${e.model}` : ""}` })];
      if (e.type === "result") {
        const cost = e.total_cost_usd != null ? ` · $${e.total_cost_usd.toFixed(2)}` : "";
        return [line(0, { kind: "result", error: !!e.is_error, text: `${e.is_error ? "Stopped" : "Finished"} in ${Math.round((e.duration_ms ?? 0) / 1000)}s · ${e.num_turns ?? "?"} turns${cost}` })];
      }
      if (e.type === "raw") return e.text?.trim() ? [line(0, { kind: "sys", text: e.text })] : [];
      if (e.type !== "assistant") return [];
      return (e.message?.content ?? []).flatMap((c: any, i: number): LogLine[] => {
        if (c.type === "text" && c.text?.trim()) return [line(i, { kind: "text", text: c.text.trim() })];
        if (c.type === "thinking" && c.thinking?.trim()) return [line(i, { kind: "think", text: c.thinking.trim() })];
        if (c.type !== "tool_use") return [];
        const res = results.get(c.id);
        return [line(i, { kind: DELEGATE.has(c.name) ? "delegate" : "tool", tool: c.name, text: toolSummary(c.name, c.input), detail: res?.text.slice(0, 4000), error: res?.error })];
      });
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
