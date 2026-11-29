import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useAgent } from "agents/react";
import { DiffEditor, type DiffOnMount } from "@monaco-editor/react";
import { toast } from "sonner";
import {
  Check, ChevronRight, CircleDashed, Clock, Copy, ExternalLink, GitBranch, GitPullRequest, Loader2, MessageSquarePlus, Send, Wrench, X,
  UserRound, FolderGit2, CircleCheck, Circle, MoreHorizontal, Trash2, Info, ChevronDown,
  Terminal, FileText, Search, Pencil, Bot, ListChecks, Globe, CircleX, Brain, type LucideIcon,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Alert, AlertAction, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Textarea } from "@/components/ui/textarea";
import { Kbd } from "@/components/ui/kbd";
import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import { PageHeader, useShell } from "@/components/peer/shell";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Composer, Markdown } from "@/components/peer/composer";
import { RobinIcon, SourceIcon } from "@/components/peer/brand";
import { STATUS, StatusPill, isWorking } from "@/components/peer/status";
import { buildTree, describe, logLines, nodeOf, subtree, type AgentNode, type LogLine, type Row } from "@/tree";
import { useTheme } from "@/lib/theme";
import { ago, initials } from "@/lib/format";
import { cn } from "@/lib/utils";
import { navigate } from "@/lib/router";
import type { TaskState } from "@/lib/api";
import type { ChangedFile, ReviewComment } from "../../src/task";

type Agent = ReturnType<typeof useAgent<TaskState>>;
type Tab = "conversation" | "investigation" | "changes";
type LogStatus = "loading" | "ready" | { error: string };

// The last state and log of each visited session, so a revisit renders at once and then updates live.
const seen = new Map<string, { state?: TaskState; rows: Row[] }>();
// The first message of a session started from the home page, shown before the session exists.
export const firstMessage = new Map<string, { text: string; author: string; at: string }>();

export function SessionPage({ id }: { id: string }) {
  const [state, setState] = useState<TaskState | undefined>(() => seen.get(id)?.state);
  const [rows, setRows] = useState<Row[]>(() => seen.get(id)?.rows ?? []);
  useEffect(() => {
    seen.set(id, { state, rows });
  }, [id, state, rows]);
  // Robin's reply while it is being written; the final reply arrives as a log row.
  const [draft, setDraft] = useState<{ text: string; status: string } | null>(null);
  // "loading" until the first getLog answers (a cached log counts as ready); an error message if it fails.
  const [log, setLog] = useState<LogStatus>(() => (seen.get(id)?.rows.length ? "ready" : "loading"));
  // Card links in Slack open a tab directly: ?tab=investigation or ?tab=changes.
  const [tab, setTab] = useState<Tab>(() => {
    const t = new URLSearchParams(location.search).get("tab");
    return t === "investigation" || t === "changes" ? t : "conversation";
  });
  const { deleteSession, reloadSessions, sessions, user } = useShell();
  const agent = useAgent<TaskState>({
    agent: "task-agent",
    name: id,
    onStateUpdate: (s) => setState(s),
    onMessage: (m: MessageEvent) => {
      try {
        const msg = JSON.parse(m.data);
        if (msg.type === "log") setRows((r) => (r.some((x) => x.id === msg.row.id) ? r : [...r, msg.row]));
        if (msg.type === "draft") setDraft(msg.done ? null : { text: msg.text ?? "", status: msg.status ?? "" });
        if (msg.type === "deleted") {
          reloadSessions();
          navigate("/", true);
        }
      } catch {
        // Not a log broadcast.
      }
    },
  });
  const loadLog = () => {
    if (!seen.get(id)?.rows.length) setLog("loading");
    agent.ready
      .then(() => agent.call<Row[]>("getLog", [0]))
      .then((r) => { setRows(r); setLog("ready"); })
      .catch((e) => setLog({ error: String(e?.message ?? e) }));
  };
  useEffect(loadLog, [id]);

  const call = async (method: string, args: unknown[] = []) => {
    try {
      await agent.call(method, args);
    } catch (e) {
      toast.error((e as Error).message);
      throw e;
    }
  };

  useEffect(() => {
    document.title = state?.title ? `${state.title} · Robin` : "Robin";
  }, [state?.title]);

  if (!state?.id) {
    // Real content while the live state connects: the sidebar row's title and status, and the first message
    // of a session that was just started here.
    const row = sessions?.find((x) => x.id === id);
    const first = firstMessage.get(id);
    return (
      <div className="relative flex h-full min-h-0 flex-col">
        <PageHeader>
          <h1 className="min-w-0 truncate text-[14px] font-medium">{row?.title ?? first?.text ?? "Session"}</h1>
          {row && <StatusPill status={row.status} />}
        </PageHeader>
        <div className="mx-auto w-full max-w-3xl space-y-1 px-5 pt-6">
          {first && (
            <UserMsg who={first.author || user.name} at={first.at}>
              <Markdown>{first.text}</Markdown>
            </UserMsg>
          )}
          <Msg avatar={<RobinIcon className="size-7" />} who="Robin" at={first?.at ?? new Date().toISOString()}>
            <p className="flex items-center gap-2 text-sm text-muted-foreground"><Loader2 className="size-3.5 animate-spin" /> {first ? "Starting the session…" : "Loading…"}</p>
          </Msg>
        </div>
        <ComposerDock>
          <Composer className="pointer-events-auto mx-auto max-w-3xl [view-transition-name:composer]" placeholder="Ask a follow-up or ask for changes…" onSend={async () => { toast("Robin is starting the session. Send this again in a moment."); throw new Error("not ready"); }} />
        </ComposerDock>
      </div>
    );
  }

  const working = isWorking(state.status);
  const TABS: { key: Tab; label: string; disabled?: boolean }[] = [
    { key: "conversation", label: "Conversation" },
    { key: "investigation", label: "Investigation" },
    { key: "changes", label: state.diffFiles ? `Changes · ${state.diffFiles}` : "Changes", disabled: !state.vmId && !state.diffFiles },
  ];

  return (
    <div className="flex h-full min-h-0 flex-col">
      <PageHeader
        center={
        <div className="flex items-center rounded-lg bg-muted p-0.5" role="tablist">
          {TABS.map((t) => (
            <button
              key={t.key}
              role="tab"
              aria-selected={tab === t.key}
              disabled={t.disabled}
              onClick={() => setTab(t.key)}
              className={cn("rounded-md px-2.5 py-1 text-[12px] transition-colors disabled:opacity-40", tab === t.key ? "bg-background text-foreground shadow-sm" : "text-muted-foreground hover:text-foreground")}
            >
              {t.label}
            </button>
          ))}
        </div>
        }
        actions={
          <>
            {state.prUrl && (
              <Button size="sm" variant="outline" asChild>
                <a href={state.prUrl} target="_blank" rel="noreferrer"><GitPullRequest /> View PR</a>
              </Button>
            )}
            <Popover>
              <PopoverTrigger asChild>
                <Button size="icon-sm" variant="ghost" aria-label="Session details" title="Details"><Info /></Button>
              </PopoverTrigger>
              <PopoverContent align="end" className="w-80 p-0" onOpenAutoFocus={(e) => e.preventDefault()}>
                <Details state={state} rows={rows} onClose={() => confirm("Close this session and delete its VM?") && call("close")} />
              </PopoverContent>
            </Popover>
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button size="icon-sm" variant="ghost" aria-label="Session actions"><MoreHorizontal /></Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-44">
                <DropdownMenuItem variant="destructive" onSelect={() => deleteSession({ id: state.id, title: state.title })}><Trash2 /> Delete session…</DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </>
        }
      >
        <h1 className="min-w-0 truncate text-[14px] font-medium">{state.title}</h1>
        <StatusPill status={state.status} />
      </PageHeader>

      <div className="flex min-h-0 flex-1">
        <div className="relative flex min-w-0 flex-1 flex-col">
          {tab === "conversation" && <Conversation rows={rows} state={state} draft={draft} onDecide={(d) => call("decide", [d])} />}
          {tab === "investigation" && <Investigation rows={rows} state={state} log={log} onRetry={loadLog} />}
          {tab === "changes" && <Changes agent={agent} state={state} onSent={() => setTab("conversation")} />}
          {/* Floats over the conversation, like a chat input. Investigation is notes and logs; Changes has its own review bar. */}
          {tab === "conversation" && <div className="pointer-events-none absolute inset-x-0 bottom-0 bg-gradient-to-t from-background from-60% to-transparent px-5 pb-3 pt-10">
            <Composer
              className="pointer-events-auto mx-auto max-w-3xl [view-transition-name:composer]"
              placeholder={state.status === "awaiting_decision" ? "Ask a follow-up, or say “fix it”…" : "Ask a follow-up or ask for changes…"}
              onSend={(text) => call("send", [text])}
              hint={
                working ? <span className="inline-flex items-center gap-1.5"><Loader2 className="size-3 animate-spin" /> Robin is working. Your message runs when this step finishes.</span>
                : !state.live ? "Robin is not running in this session. A new message starts it again on the same branch."
                : `${repoList(state).map((r) => r.split("/").pop()).join(", ") || "no repo"} · ${state.branch}`
              }
            />
          </div>}
        </div>
      </div>
    </div>
  );
}

// ---------------- Conversation ----------------

type Item =
  | { kind: "user"; id: number; at: string; text: string; author: string; intent: string }
  | { kind: "peer"; id: number; at: string; text: string; ask: boolean }
  | { kind: "note"; id: number; at: string; text: string }
  | { kind: "tool"; id: number; at: string; text: string }
  | { kind: "delegate"; id: number; at: string; toolId: string; label: string }
  | { kind: "done"; id: number; at: string; text: string };

function toItems(rows: Row[]): Item[] {
  // Claude's final answer is also posted by Robin, so drop it from the narration.
  const finals = new Set(rows.filter((r) => r.event?.type === "result" && r.event.result).map((r) => String(r.event.result).trim()));
  const out: Item[] = [];
  for (const r of rows) {
    const e = r.event;
    if (e?.type === "user_message") out.push({ kind: "user", id: r.id, at: r.at, text: e.text, author: e.author, intent: e.intent });
    else if (e?.type === "peer_say") {
      if (e.text || e.buttons?.length) out.push({ kind: "peer", id: r.id, at: r.at, text: e.text, ask: !!e.buttons?.includes("peer_fix") });
    } else if (e?.parent_tool_use_id) continue; // inside a subagent: shown when its delegation is opened
    else if (e?.type === "assistant") {
      for (const c of e.message?.content ?? []) {
        if (c.type === "text" && c.text?.trim() && !finals.has(c.text.trim())) out.push({ kind: "note", id: r.id, at: r.at, text: c.text });
        else if (c.type === "tool_use" && (c.name === "Task" || c.name === "Agent")) {
          out.push({ kind: "delegate", id: r.id, at: r.at, toolId: c.id, label: `${c.input?.subagent_type ?? "subagent"}${c.input?.description ? ` · ${c.input.description}` : ""}` });
        } else if (c.type === "tool_use" && c.name !== "TodoWrite") {
          out.push({ kind: "tool", id: r.id, at: r.at, text: describe({ message: { content: [c] } })[0]?.text ?? c.name });
        }
      }
    } else if (e?.type === "result") {
      const cost = e.total_cost_usd != null ? ` · $${e.total_cost_usd.toFixed(2)}` : "";
      out.push({ kind: "done", id: r.id, at: r.at, text: `${e.is_error ? "Stopped" : "Finished"} in ${Math.round((e.duration_ms ?? 0) / 1000)}s · ${e.num_turns ?? "?"} turns${cost}` });
    }
  }
  return out;
}

function Conversation({ rows, state, draft, onDecide }: { rows: Row[]; state: TaskState; draft: { text: string; status: string } | null; onDecide: (d: "fix" | "self") => Promise<unknown> }) {
  const items = useMemo(() => toItems(rows), [rows]);
  const { nodes } = useMemo(() => buildTree(rows), [rows]);
  const end = useRef<HTMLDivElement>(null);
  // Braces matter: newer Chrome returns a Promise from scrollIntoView, and React would call it as cleanup.
  useEffect(() => {
    end.current?.scrollIntoView({ block: "end" });
  }, [items.length, draft?.text.length, draft?.status]);
  const lastAsk = [...items].reverse().find((i) => i.kind === "peer" && i.ask)?.id;

  return (
    <div className="min-h-0 flex-1 overflow-y-auto">
      <div className="mx-auto max-w-3xl space-y-1 px-5 pb-44 pt-6">
        {items.map((it) => {
          switch (it.kind) {
            case "user":
              return (
                <UserMsg key={`${it.id}-u`} who={it.author} at={it.at}>
                  {it.intent === "fix" ? <p className="text-sm">Asked Robin to fix it.</p>
                    : it.intent === "self" ? <p className="text-sm">Took this over.</p>
                    : it.intent === "close" ? <p className="text-sm">Closed the session.</p>
                    : <Markdown>{it.text}</Markdown>}
                </UserMsg>
              );
            case "peer": {
              const showAsk = it.ask && it.id === lastAsk && state.status === "awaiting_decision";
              // A buttons-only message has nothing to show once the decision is made.
              if (!it.text && !showAsk) return null;
              return (
                <Msg key={`${it.id}-p`} avatar={<RobinIcon className="size-7" />} who="Robin" at={it.at}>
                  {it.text && <Markdown>{it.text}</Markdown>}
                  {showAsk && (
                    <div className="mt-3 flex gap-2">
                      <Button size="sm" onClick={() => onDecide("fix")}><Wrench /> Shall I fix</Button>
                      <Button size="sm" variant="outline" onClick={() => onDecide("self")}><UserRound /> I will fix it</Button>
                    </div>
                  )}
                </Msg>
              );
            }
            case "note":
              return <div key={`${it.id}-n-${it.text.length}`} className="pl-10"><Markdown className="text-muted-foreground">{it.text}</Markdown></div>;
            case "tool":
              return <p key={`${it.id}-t-${it.text}`} className="truncate pl-10 font-mono text-[12px] text-muted-foreground">{it.text}</p>;
            case "delegate":
              return <Delegation key={it.toolId} label={it.label} node={nodes.get(it.toolId)} rows={rows} nodes={nodes} />;
            case "done":
              return <p key={`${it.id}-d`} className="pl-10 pt-1 text-[11px] text-muted-foreground/80">{it.text}</p>;
          }
        })}
        {draft && (
          <Msg avatar={<RobinIcon className="size-7" />} who="Robin" at={new Date().toISOString()}>
            {draft.text ? (
              <Markdown>{`${draft.text} ▍`}</Markdown>
            ) : (
              <p className="flex items-center gap-2 text-sm text-muted-foreground"><Loader2 className="size-3.5 animate-spin" /> {draft.status || "Thinking…"}</p>
            )}
          </Msg>
        )}
        {isWorking(state.status) && (
          <p className="flex items-center gap-2 pl-10 pt-2 text-[13px] text-muted-foreground"><Loader2 className="size-3.5 animate-spin" /> {STATUS[state.status].label}…</p>
        )}
        <div ref={end} />
      </div>
    </div>
  );
}

export function Msg({ avatar, who, at, children }: { avatar: ReactNode; who: string; at: string; children: ReactNode }) {
  return (
    <div className="flex gap-3 pb-2 pt-4">
      <div className="shrink-0">{avatar}</div>
      <div className="min-w-0 flex-1">
        <p className="mb-1 text-[12px] text-muted-foreground"><span className="font-medium text-foreground">{who}</span> · {ago(at)}</p>
        {children}
      </div>
    </div>
  );
}

// A person's message: a borderless tinted bubble on the right. The name stays, because sessions have several people.
export function UserMsg({ who, at, children }: { who: string; at: string; children: ReactNode }) {
  return (
    <div className="flex flex-col items-end pb-2 pt-4">
      <p className="mb-1 text-[12px] text-muted-foreground">{who} · {ago(at)}</p>
      <div className="max-w-[85%] rounded-2xl rounded-tr-md bg-brand/10 px-4 py-2.5 dark:bg-brand/15">{children}</div>
    </div>
  );
}

function Delegation({ label, node, rows, nodes }: { label: string; node?: AgentNode; rows: Row[]; nodes: Map<string, AgentNode> }) {
  const [open, setOpen] = useState(false);
  const inner = useMemo(() => (open && node ? rows.filter((r) => subtree(nodes, node.id).has(nodeOf(r))) : []), [open, rows, node]);
  const Icon = node?.status === "done" ? CircleCheck : node?.status === "error" ? X : Loader2;
  return (
    <div className="pl-10">
      <button onClick={() => setOpen(!open)} className="flex items-center gap-1.5 py-0.5 text-[13px] text-muted-foreground hover:text-foreground">
        <ChevronRight className={cn("size-3.5 transition-transform", open && "rotate-90")} />
        <Icon className={cn("size-3.5", node?.status === "running" && "animate-spin", node?.status === "done" && "text-st-done")} />
        Delegated to <span className="font-medium text-foreground">{label}</span>
        {node && <span className="text-[11px]">· {node.rows.length} steps</span>}
      </button>
      {open && (
        <div className="my-1 ml-1.5 border-l pl-4 font-mono text-[12px] leading-relaxed">
          {inner.flatMap((r) => describe(r.event).filter((l) => l.kind !== "out").map((l, i) => (
            <p key={`${r.id}-${i}`} className={cn("whitespace-pre-wrap break-words", l.kind === "text" ? "font-sans text-[13px] text-foreground" : "text-muted-foreground")}>{l.text}</p>
          )))}
          {!inner.length && <p className="text-muted-foreground">No steps yet.</p>}
        </div>
      )}
    </div>
  );
}

// ---------------- Investigation ----------------

// How each log line kind reads; see describe() in tree.ts.
const KIND: Record<string, string> = {
  text: "font-sans text-[13px] text-foreground",
  say: "font-sans text-[13px] text-foreground",
  think: "font-sans italic text-muted-foreground",
  tool: "text-foreground/80",
  delegate: "font-medium text-brand",
  out: "line-clamp-4 text-muted-foreground opacity-70",
  err: "text-destructive",
  result: "text-st-done",
  sys: "text-muted-foreground/70",
};

const NODE_STATUS = {
  running: { label: "Running", dot: "animate-pulse bg-st-progress" },
  done: { label: "Done", dot: "bg-st-done" },
  error: { label: "Failed", dot: "bg-st-failed" },
} as const;

// Tree and log indent by the same step, so a subagent's lines line up with its place in the tree.
const INDENT = 12;

function Investigation({ rows, state, log, onRetry }: { rows: Row[]; state: TaskState; log: LogStatus; onRetry: () => void }) {
  const { nodes, roots } = useMemo(() => buildTree(rows.filter((r) => r.stage !== "peer" && r.stage !== "user")), [rows]);
  const [focus, setFocus] = useState<string | null>(null);
  const lines = useMemo(() => logLines(rows, nodes, focus), [rows, nodes, focus]);
  const working = isWorking(state.status);
  const showNotes = !!state.findings || state.mode === "triage";
  const focusLabel = focus ? nodes.get(focus)?.label.replace("orchestrator · ", "") : null;
  return (
    // A work area, not a chat: the agent tree and the notes and log scroll on their own, edge to edge.
    <div className="flex min-h-0 flex-1 flex-col md:flex-row">
      <nav aria-label="Agents" className="max-h-44 shrink-0 overflow-y-auto border-b p-2 md:max-h-none md:w-64 md:border-r md:border-b-0">
        <p className="px-2 pb-1.5 pt-1 text-[11px] font-medium uppercase tracking-wide text-muted-foreground">Agents</p>
        {log === "loading" && !rows.length ? (
          <div className="space-y-1.5 p-2"><Skeleton className="h-4" /><Skeleton className="h-4 w-3/4" /><Skeleton className="h-4 w-2/3" /></div>
        ) : (
          <div className="space-y-px">
            <TreeButton active={!focus} onClick={() => setFocus(null)}>All steps</TreeButton>
            {roots.map((r) => <TreeNode key={r} id={r} nodes={nodes} focus={focus} setFocus={setFocus} depth={0} />)}
          </div>
        )}
      </nav>

      <div className="min-h-0 min-w-0 flex-1 overflow-y-auto">
        {showNotes && (
          <section className="border-b px-6 py-5">
            <h2 className="mb-2 text-[11px] font-medium uppercase tracking-wide text-muted-foreground">Findings</h2>
            {state.findings ? (
              <div className="max-w-4xl"><Markdown>{state.findings}</Markdown></div>
            ) : (
              <p className="text-[13px] text-muted-foreground">
                {working ? (
                  <span className="inline-flex items-center gap-2"><Loader2 className="size-3.5 animate-spin" /> Robin is still investigating.</span>
                ) : state.status === "failed" ? (
                  <span className="text-destructive">Robin stopped before reaching findings{state.error ? `: ${state.error}` : "."}</span>
                ) : (
                  "Robin did not record findings for this session."
                )}
              </p>
            )}
          </section>
        )}

        <section>
          <div className="sticky top-0 z-10 flex items-center gap-2 border-b bg-background/95 px-6 py-2 backdrop-blur">
            <h2 className="text-[11px] font-medium uppercase tracking-wide text-muted-foreground">Log</h2>
            <span className="text-[11px] tabular-nums text-muted-foreground/70">{lines.length} steps</span>
            {focusLabel && (
              <button onClick={() => setFocus(null)} className="ml-1 inline-flex items-center gap-1 rounded-md bg-muted px-1.5 py-0.5 text-[11px] text-foreground hover:bg-muted/70">
                {focusLabel} <X className="size-3" />
              </button>
            )}
            {working && <span className="ml-auto inline-flex items-center gap-1.5 text-[11px] text-muted-foreground"><Loader2 className="size-3 animate-spin" /> Live</span>}
          </div>
          {typeof log === "object" ? (
            <div className="p-6">
              <Alert variant="destructive">
                <AlertTitle>Could not load the steps</AlertTitle>
                <AlertDescription>{log.error}</AlertDescription>
                <AlertAction><Button size="xs" variant="outline" onClick={onRetry}>Retry</Button></AlertAction>
              </Alert>
            </div>
          ) : log === "loading" && !rows.length ? (
            <div className="space-y-2 p-6"><Skeleton className="h-4" /><Skeleton className="h-4 w-5/6" /><Skeleton className="h-4 w-2/3" /></div>
          ) : (
            <div className="py-2">
              {!lines.length && (
                <p className="flex items-center gap-2 px-6 py-4 text-[13px] text-muted-foreground">
                  {working ? <><Loader2 className="size-3.5 animate-spin" /> Waiting for Robin's first step…</> : "No steps recorded."}
                </p>
              )}
              {lines.map((l, i) => <Step key={l.key} line={l} showTime={i === 0 || minute(lines[i - 1].at) !== minute(l.at)} />)}
              {working && lines.length > 0 && (
                <p className="flex items-center gap-2 py-1.5 pl-[76px] text-[12px] text-muted-foreground"><Loader2 className="size-3 animate-spin" /> Working…</p>
              )}
            </div>
          )}
        </section>
      </div>
    </div>
  );
}

const TOOL_ICON: Record<string, LucideIcon> = {
  Bash: Terminal, Read: FileText, Grep: Search, Glob: Search, Edit: Pencil, Write: Pencil, NotebookEdit: Pencil,
  Task: Bot, Agent: Bot, TodoWrite: ListChecks, WebFetch: Globe, WebSearch: Globe,
};
// Robin stores the log in batches, so many rows share a time; show the time only when the minute changes.
const minute = (at: string) => (at ? new Date(at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", hour12: false }) : "");

function Step({ line: l, showTime }: { line: LogLine; showTime: boolean }) {
  const [open, setOpen] = useState(false);
  const Icon = l.kind === "result" ? (l.error ? CircleX : CircleCheck) : l.kind === "think" ? Brain : l.tool ? (TOOL_ICON[l.tool] ?? Wrench) : null;
  const expandable = !!l.detail?.trim();
  const prose = l.kind === "text" || l.kind === "think";
  const summary = (
    <span className="flex min-w-0 flex-1 items-start gap-2">
      <span className="mt-[3px] grid size-3.5 shrink-0 place-items-center">
        {Icon ? <Icon className={cn("size-3.5", l.error ? "text-destructive" : l.kind === "delegate" ? "text-brand" : l.kind === "result" ? "text-st-done" : "text-muted-foreground")} /> : <span className="size-1 rounded-full bg-muted-foreground/50" />}
      </span>
      {prose ? (
        <span className={cn("min-w-0 flex-1 text-[13px] leading-relaxed", l.kind === "think" ? "italic text-muted-foreground" : "text-foreground", !open && "line-clamp-3")}>{l.text}</span>
      ) : (
        <span className="flex min-w-0 flex-1 items-baseline gap-2">
          {l.tool && l.kind === "tool" && <span className="shrink-0 text-[12px] text-muted-foreground">{l.tool}</span>}
          <span className={cn("min-w-0 text-[12px]", open ? "whitespace-pre-wrap break-all" : "truncate", l.kind === "tool" ? "font-mono text-foreground/85" : l.kind === "delegate" ? "font-medium text-foreground" : "text-muted-foreground")}>{l.text}</span>
          {l.error && l.kind !== "result" && <span className="shrink-0 text-[11px] text-destructive">failed</span>}
        </span>
      )}
      {expandable && <ChevronRight className={cn("mt-[3px] size-3.5 shrink-0 text-muted-foreground/60 transition-transform", open && "rotate-90")} />}
    </span>
  );
  return (
    <div className="grid grid-cols-[44px_1fr] gap-2 pr-6 hover:bg-muted/30" style={{ paddingLeft: 24 + l.depth * INDENT }}>
      <time dateTime={l.at} title={l.at ? `${new Date(l.at).toLocaleString()} · ${ago(l.at)}` : undefined} className={cn("pt-[5px] text-[11px] tabular-nums text-muted-foreground/60", !showTime && "invisible")}>
        {minute(l.at)}
      </time>
      <div className="min-w-0 py-1">
        {expandable || prose ? (
          <button onClick={() => setOpen(!open)} aria-expanded={open} className="flex w-full min-w-0 text-left">{summary}</button>
        ) : (
          summary
        )}
        {open && expandable && (
          <pre className="ml-[22px] mt-1.5 max-h-96 overflow-auto rounded-md bg-muted/60 px-2.5 py-2 font-mono text-[11px] leading-relaxed whitespace-pre-wrap break-words text-muted-foreground">{l.detail}</pre>
        )}
      </div>
    </div>
  );
}

function TreeButton({ active, onClick, depth = 0, children }: { active: boolean; onClick: () => void; depth?: number; children: ReactNode }) {
  return (
    <button onClick={onClick} aria-pressed={active} style={{ paddingLeft: 8 + depth * INDENT }} className={cn("flex w-full items-center gap-2 rounded-md py-1 pr-2 text-left text-[12px]", active ? "bg-muted text-foreground" : "text-muted-foreground hover:bg-muted/60 hover:text-foreground")}>
      {children}
    </button>
  );
}

function TreeNode({ id, nodes, focus, setFocus, depth }: { id: string; nodes: Map<string, AgentNode>; focus: string | null; setFocus: (id: string) => void; depth: number }) {
  const n = nodes.get(id)!;
  const st = NODE_STATUS[n.status];
  const label = n.label.replace("orchestrator · ", "");
  return (
    <>
      <TreeButton active={focus === id} onClick={() => setFocus(id)} depth={depth}>
        <span className={cn("size-1.5 shrink-0 rounded-full", st.dot)} title={st.label} />
        <span className="min-w-0 flex-1 truncate" title={`${label} · ${st.label} · ${n.rows.length} steps`}>{label}</span>
        <span className="sr-only">, {st.label}</span>
        <span className="shrink-0 text-[10px] tabular-nums text-muted-foreground/70">{n.rows.length}</span>
      </TreeButton>
      {n.children.map((c) => <TreeNode key={c} id={c} nodes={nodes} focus={focus} setFocus={setFocus} depth={depth + 1} />)}
    </>
  );
}

// ---------------- Changes ----------------

const LANG: Record<string, string> = {
  ts: "typescript", tsx: "typescript", js: "javascript", jsx: "javascript", py: "python", go: "go", rs: "rust", rb: "ruby", java: "java",
  json: "json", md: "markdown", css: "css", html: "html", sql: "sql", yml: "yaml", yaml: "yaml", sh: "shell",
};

const STATUS_STYLE: Record<ChangedFile["status"], { label: string; cls: string }> = {
  A: { label: "A", cls: "text-st-done" },
  M: { label: "M", cls: "text-st-attention" },
  D: { label: "D", cls: "text-st-failed" },
};

const fileKey = (f: { repo: string; path: string }) => `${f.repo}\u0000${f.path}`;

type DiffEditorInstance = Parameters<DiffOnMount>[0];
type MonacoApi = Parameters<DiffOnMount>[1];
type Zone = { id: string; node: HTMLDivElement; comment?: ReviewComment; index?: number; line: number };

function Changes({ agent, state, onSent }: { agent: Agent; state: TaskState; onSent: () => void }) {
  const { resolvedTheme } = useTheme();
  const { user } = useShell();
  const [files, setFiles] = useState<ChangedFile[] | null>(null);
  const [current, setCurrent] = useState<ChangedFile | null>(null);
  // The key travels with the content, so the editor never pairs one file's path with another file's text.
  const [diff, setDiff] = useState<{ key: string; original: string; modified: string } | null>(null);
  const [viewed, setViewed] = useState<Set<string>>(new Set());
  const [split, setSplit] = useState(true);
  const [comments, setComments] = useState<ReviewComment[]>([]);
  const [pending, setPending] = useState<number | null>(null);
  const [zones, setZones] = useState<Zone[]>([]);
  // Zones are as wide as the longest code line; cards use the visible width instead.
  const [zoneWidth, setZoneWidth] = useState(560);
  const [ready, setReady] = useState(0);
  const [error, setError] = useState("");
  const editor = useRef<DiffEditorInstance | null>(null);
  const monaco = useRef<MonacoApi | null>(null);

  useEffect(() => {
    agent.call<ChangedFile[]>("changedFiles", []).then((f) => { setFiles(f); setCurrent(f[0] ?? null); }).catch((e) => setError(String(e.message ?? e)));
  }, []);
  useEffect(() => {
    if (!current) return;
    const key = fileKey(current);
    setPending(null);
    agent.call<{ original: string; modified: string }>("fileDiff", [current.repo, current.path]).then((d) => setDiff({ key, ...d })).catch((e) => setError(String(e.message ?? e)));
  }, [current && fileKey(current)]);

  const repos = useMemo(() => {
    const m = new Map<string, ChangedFile[]>();
    for (const f of files ?? []) m.set(f.repo, [...(m.get(f.repo) ?? []), f]);
    return [...m.entries()];
  }, [files]);
  // One tab per pull request (one per repo); the file tree, navigation, and counts follow the selected tab.
  const [activeRepo, setActiveRepo] = useState<string | null>(null);
  const shownRepo = activeRepo ?? current?.repo ?? repos[0]?.[0] ?? null;
  const shownFiles = repos.find(([r]) => r === shownRepo)?.[1] ?? [];
  const flat = shownFiles;
  const selectRepo = (repo: string) => {
    setActiveRepo(repo);
    if (current?.repo !== repo) {
      const first = repos.find(([r]) => r === repo)?.[1][0];
      if (first) setCurrent(first);
    }
  };
  const idx = current ? flat.findIndex((f) => fileKey(f) === fileKey(current)) : -1;
  const go = (d: number) => flat[idx + d] && setCurrent(flat[idx + d]);
  const toggleViewed = (f: ChangedFile) =>
    setViewed((v) => {
      const n = new Set(v);
      n.has(fileKey(f)) ? n.delete(fileKey(f)) : n.add(fileKey(f));
      return n;
    });
  const commentAtCursor = () => setPending(editor.current?.getModifiedEditor().getPosition()?.lineNumber ?? 1);

  // Review keys, like GitHub: j/k files, n/p changes, v viewed, c comment on the cursor line.
  useEffect(() => {
    const on = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement;
      if (e.metaKey || e.ctrlKey || e.altKey || ["INPUT", "TEXTAREA"].includes(t.tagName) || t.closest(".monaco-editor")) return;
      if (e.key === "j") go(1);
      else if (e.key === "k") go(-1);
      else if (e.key === "n") editor.current?.goToDiff("next");
      else if (e.key === "p") editor.current?.goToDiff("previous");
      else if (e.key === "v" && current) toggleViewed(current);
      else if (e.key === "c") { e.preventDefault(); commentAtCursor(); }
    };
    addEventListener("keydown", on);
    return () => removeEventListener("keydown", on);
  });

  // Esc closes an open comment box wherever the focus is. Capture phase: Monaco and the zone's key filter come later.
  useEffect(() => {
    if (pending === null) return;
    const on = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      e.stopPropagation();
      setPending(null);
    };
    window.addEventListener("keydown", on, true);
    return () => window.removeEventListener("keydown", on, true);
  }, [pending]);

  // A "+" appears in the gutter of the hovered line; clicking it (or the line number) opens a comment box there.
  useEffect(() => {
    const ed = editor.current?.getModifiedEditor();
    const m = monaco.current;
    if (!ed || !m) return;
    const hover = ed.createDecorationsCollection();
    const subs = [
      ed.onMouseMove((e) => {
        const line = e.target.position?.lineNumber;
        hover.set(line ? [{ range: new m.Range(line, 1, line, 1), options: { glyphMarginClassName: "robin-comment-glyph" } }] : []);
      }),
      ed.onMouseLeave(() => hover.clear()),
      ed.onMouseDown((e) => {
        const T = m.editor.MouseTargetType;
        if ((e.target.type === T.GUTTER_GLYPH_MARGIN || e.target.type === T.GUTTER_LINE_NUMBERS) && e.target.position) setPending(e.target.position.lineNumber);
      }),
    ];
    const fit = () => setZoneWidth(Math.max(240, ed.getLayoutInfo().contentWidth - 24));
    fit();
    subs.push(ed.onDidLayoutChange(fit));
    return () => { subs.forEach((s) => s.dispose()); hover.clear(); };
  }, [ready]);

  // Comments live inside the diff as view zones: real space under the line, filled with React cards.
  useEffect(() => {
    const ed = editor.current?.getModifiedEditor();
    if (!ed || !diff || !current || diff.key !== fileKey(current)) return;
    const made: Zone[] = [];
    const node = () => {
      const n = document.createElement("div");
      // Monaco's code layer (.view-lines) paints over view zones and takes their clicks; lift the card above it.
      n.style.zIndex = "10";
      // Keys typed in a card must not reach Monaco's shortcuts (select all, find, and so on).
      // Mouse-down too: Monaco's handler on a parent would pull the focus back into the code. Clicks still reach React.
      for (const t of ["keydown", "keyup", "keypress", "mousedown", "pointerdown"]) n.addEventListener(t, (e) => e.stopPropagation());
      return n;
    };
    ed.changeViewZones((acc) => {
      comments.forEach((c, index) => {
        if (c.repo !== current.repo || c.path !== current.path) return;
        const n = node();
        made.push({ id: acc.addZone({ afterLineNumber: c.line, heightInPx: 72, domNode: n, suppressMouseDown: true }), node: n, comment: c, index, line: c.line });
      });
      if (pending) {
        const n = node();
        made.push({ id: acc.addZone({ afterLineNumber: pending, heightInPx: 164, domNode: n, suppressMouseDown: true }), node: n, line: pending });
      }
    });
    setZones(made);
    if (pending) ed.revealLineInCenterIfOutsideViewport(pending);
    return () => ed.changeViewZones((acc) => made.forEach((z) => acc.removeZone(z.id)));
  }, [diff?.key, comments, pending, split, ready]);

  const send = async () => {
    try {
      await agent.call("submitReview", [comments]);
      setComments([]);
      toast.success("Review sent", { description: "Robin is addressing your comments. Follow along in the conversation." });
      onSent();
    } catch (e) {
      toast.error((e as Error).message);
    }
  };
  const openComment = (c: ReviewComment) => {
    if (c.repo) setActiveRepo(c.repo);
    const f = flat.find((x) => x.repo === c.repo && x.path === c.path);
    if (f) setCurrent(f);
    setTimeout(() => editor.current?.getModifiedEditor().revealLineInCenter(c.line), 300);
  };

  if (error) return <p className="m-5 rounded-md border border-destructive/30 bg-destructive/10 px-3 py-2 text-[13px] text-destructive">{error}</p>;
  if (!files) return <div className="flex-1 space-y-2 p-5"><Skeleton className="h-5 w-64" /><Skeleton className="h-80" /></div>;
  if (!files.length) return <p className="flex-1 p-8 text-center text-[13px] text-muted-foreground">No changes yet.</p>;

  const totals = shownFiles.reduce((t, f) => ({ a: t.a + f.additions, d: t.d + f.deletions }), { a: 0, d: 0 });
  const viewedHere = shownFiles.filter((f) => viewed.has(fileKey(f))).length;
  const prFor = (repo: string) => state.prs?.[repo] ?? (repo === state.repo ? state.prUrl : undefined);

  const commentFiles = new Set(comments.map((c) => `${c.repo}/${c.path}`)).size;

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {/* Review header: the pull requests under review, and the action that sends the review. */}
      <div className="flex h-10 shrink-0 items-center gap-3 border-b pl-1.5 pr-2">
        <div className="flex min-w-0 flex-1 items-stretch gap-1 self-stretch overflow-x-auto overflow-y-hidden [scrollbar-width:none] [&::-webkit-scrollbar]:hidden" role="tablist">
          {repos.map(([repo, fs]) => {
            const url = prFor(repo);
            const title = state.prTitles?.[repo];
            const on = repo === shownRepo;
            const pending = comments.filter((c) => c.repo === repo).length;
            return (
              <div key={repo} className={cn("group flex shrink-0 items-center gap-1.5 border-b-2 border-t-2 border-t-transparent px-2", on ? "border-b-foreground" : "border-b-transparent")}>
                <button role="tab" aria-selected={on} onClick={() => selectRepo(repo)} title={url ?? `${repo} has changes but no pull request yet`}
                  className={cn("flex max-w-[28rem] items-center gap-1.5 text-[13px]", on ? "text-foreground" : "text-muted-foreground hover:text-foreground")}>
                  <GitPullRequest className={cn("size-3.5 shrink-0", url ? "text-st-done" : "text-muted-foreground")} />
                  <span className="truncate font-medium">{title ?? repo.split("/").pop()}</span>
                  <span className="shrink-0 text-[12px] text-muted-foreground">
                    {title && <>{repo.split("/").pop()} </>}{url ? `#${url.split("/").pop()}` : "· no PR yet"}
                  </span>
                  {pending > 0 && <span className="flex shrink-0 items-center gap-0.5 text-[11px] text-brand"><MessageSquarePlus className="size-3" />{pending}</span>}
                </button>
                {url && (
                  <a href={url} target="_blank" rel="noreferrer" aria-label="Open the pull request on GitHub" title="Open on GitHub"
                    className="rounded p-0.5 text-muted-foreground opacity-0 hover:bg-muted hover:text-foreground focus-visible:opacity-100 group-hover:opacity-100">
                    <ExternalLink className="size-3" />
                  </a>
                )}
              </div>
            );
          })}
        </div>
        {comments.length > 0 && (
          <Popover>
            <PopoverTrigger asChild>
              <button className="flex shrink-0 items-center gap-1.5 text-[12px] text-muted-foreground hover:text-foreground">
                <MessageSquarePlus className="size-3.5" />
                {comments.length} pending on {commentFiles} file{commentFiles > 1 ? "s" : ""}
                <ChevronDown className="size-3" />
              </button>
            </PopoverTrigger>
            <PopoverContent align="end" className="w-96 p-1">
              {comments.map((c, i) => (
                <button key={i} onClick={() => openComment(c)} className="block w-full rounded-md px-2.5 py-2 text-left hover:bg-muted">
                  <p className="font-mono text-[11px] text-muted-foreground">{c.repo?.split("/").pop()}/{c.path.split("/").pop()} · line {c.line}</p>
                  <p className="line-clamp-2 text-[13px]">{c.body}</p>
                </button>
              ))}
            </PopoverContent>
          </Popover>
        )}
        <Button size="sm" onClick={send} disabled={!comments.length} title={comments.length ? undefined : "Add comments on lines first (hover a line, click +)"}>
          <Send /> Send review{comments.length ? ` · ${comments.length}` : ""}
        </Button>
      </div>

    <div className="flex min-h-0 flex-1">
      <div className="hidden w-64 shrink-0 flex-col border-r md:flex">
        <div className="border-b px-3 py-2 text-[12px] text-muted-foreground">
          {shownFiles.length} file{shownFiles.length === 1 ? "" : "s"} · <span className="text-st-done">+{totals.a}</span> <span className="text-st-failed">−{totals.d}</span>
          <div className="mt-1.5 h-1 overflow-hidden rounded-full bg-muted">
            <div className="h-full bg-foreground/60 transition-all" style={{ width: `${(viewedHere / Math.max(1, shownFiles.length)) * 100}%` }} />
          </div>
          <p className="mt-1">{viewedHere} of {shownFiles.length} viewed</p>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto p-1.5">
          {shownFiles.map((f) => {
                const on = current && fileKey(f) === fileKey(current);
                const seen = viewed.has(fileKey(f));
                const count = comments.filter((c) => c.repo === f.repo && c.path === f.path).length;
                return (
                  <div key={f.path} className={cn("group flex items-center gap-1.5 rounded-md py-1 pl-2 pr-1.5", on ? "bg-muted" : "hover:bg-muted/60")}>
                    <button onClick={() => setCurrent(f)} title={f.path} className={cn("flex min-w-0 flex-1 items-center gap-1.5 text-left font-mono text-[12px]", seen && !on && "text-muted-foreground")}>
                      <span className={cn("w-3 shrink-0 text-[10px] font-semibold", STATUS_STYLE[f.status].cls)}>{STATUS_STYLE[f.status].label}</span>
                      <span className={cn("truncate", f.status === "D" && "line-through")}>{f.path.split("/").pop()}</span>
                      {count > 0 && <span className="flex shrink-0 items-center gap-0.5 font-sans text-[10px] text-brand"><MessageSquarePlus className="size-3" />{count}</span>}
                    </button>
                    <span className="shrink-0 text-[10px] tabular-nums text-muted-foreground">
                      {f.additions > 0 && <span className="text-st-done">+{f.additions}</span>} {f.deletions > 0 && <span className="text-st-failed">−{f.deletions}</span>}
                    </span>
                    <button onClick={() => toggleViewed(f)} aria-label={seen ? "Mark as not viewed" : "Mark as viewed"} title="Viewed (v)" className={cn("grid size-3.5 shrink-0 place-items-center rounded-sm border", seen ? "border-foreground bg-foreground text-background" : "opacity-0 group-hover:opacity-100")}>
                      {seen && <Check className="size-2.5" strokeWidth={3} />}
                    </button>
                  </div>
                );
          })}
        </div>
      </div>

      <div className="flex min-w-0 flex-1 flex-col">
        <div className="flex items-center gap-2 border-b px-3 py-1.5">
          <p className="min-w-0 flex-1 truncate font-mono text-[12px]">
            <span className="text-muted-foreground">{current?.repo.split("/").pop()} / </span>{current?.path}
          </p>
          <Button size="xs" variant="ghost" onClick={() => editor.current?.goToDiff("previous")} title="Previous change (p)">↑ Change</Button>
          <Button size="xs" variant="ghost" onClick={() => editor.current?.goToDiff("next")} title="Next change (n)">↓ Change</Button>
          <div className="mx-1 h-4 w-px bg-border" />
          <Button size="xs" variant="ghost" disabled={idx <= 0} onClick={() => go(-1)} title="Previous file (k)">← File</Button>
          <Button size="xs" variant="ghost" disabled={idx >= flat.length - 1} onClick={() => go(1)} title="Next file (j)">File →</Button>
          <div className="mx-1 h-4 w-px bg-border" />
          <div className="flex rounded-md border p-0.5 text-[11px]">
            {(["split", "unified"] as const).map((m) => (
              <button key={m} onClick={() => setSplit(m === "split")} className={cn("rounded px-1.5 py-0.5 capitalize", (m === "split") === split ? "bg-muted text-foreground" : "text-muted-foreground")}>{m}</button>
            ))}
          </div>
          {current && (
            <Button size="xs" variant={viewed.has(fileKey(current)) ? "secondary" : "outline"} onClick={() => toggleViewed(current)}>
              <Check /> Viewed
            </Button>
          )}
        </div>
        <div className="min-h-0 flex-1">
          {diff ? (
            <DiffEditor
              // One editor for all files: remounting it per file makes Monaco dispose models too early and throw.
              height="100%"
              originalModelPath={`original/${diff.key}`}
              modifiedModelPath={`modified/${diff.key}`}
              keepCurrentOriginalModel
              keepCurrentModifiedModel
              language={LANG[current?.path.split(".").pop() ?? ""] ?? "plaintext"}
              original={diff.original}
              modified={diff.modified}
              theme={resolvedTheme === "dark" ? "vs-dark" : "vs"}
              options={{ readOnly: true, renderSideBySide: split, useInlineViewWhenSpaceIsLimited: false, glyphMargin: true, minimap: { enabled: false }, automaticLayout: true, fontSize: 12, fontFamily: "Geist Mono Variable, ui-monospace, monospace", scrollBeyondLastLine: false, renderOverviewRuler: false }}
              onMount={(e, m) => { editor.current = e; monaco.current = m; setReady((n) => n + 1); }}
            />
          ) : <Skeleton className="m-4 h-80" />}
        </div>
      </div>

      {zones.map((z) =>
        createPortal(
          z.comment ? (
            <CommentCard width={zoneWidth} author={user.name} line={z.line} body={z.comment.body} onDelete={() => setComments((cs) => cs.filter((_, j) => j !== z.index))} />
          ) : (
            <CommentBox
              width={zoneWidth}
              line={z.line}
              onCancel={() => setPending(null)}
              onAdd={(body) => {
                setComments((cs) => [...cs, { repo: current!.repo, path: current!.path, line: z.line, body }]);
                setPending(null);
              }}
            />
          ),
          z.node,
          z.id,
        ),
      )}
    </div>
    </div>
  );
}

function CommentCard({ width, author, line, body, onDelete }: { width: number; author: string; line: number; body: string; onDelete: () => void }) {
  return (
    <div className="h-full max-w-xl py-1.5 pl-3 font-sans" style={{ width }}>
      <div className="flex h-full gap-2.5 rounded-lg border bg-card px-3 py-2 shadow-sm">
        <Avatar className="size-6"><AvatarFallback className="text-[9px]">{initials(author)}</AvatarFallback></Avatar>
        <div className="min-w-0 flex-1">
          <p className="text-[11px] text-muted-foreground"><span className="font-medium text-foreground">{author}</span> · line {line} · pending</p>
          <p className="mt-0.5 line-clamp-2 text-[13px] leading-snug text-foreground">{body}</p>
        </div>
        <button onClick={onDelete} aria-label="Delete comment" title="Delete comment" className="self-start rounded p-0.5 text-muted-foreground hover:bg-muted hover:text-foreground"><Trash2 className="size-3.5" /></button>
      </div>
    </div>
  );
}

function CommentBox({ width, line, onAdd, onCancel }: { width: number; line: number; onAdd: (body: string) => void; onCancel: () => void }) {
  const [body, setBody] = useState("");
  const ref = useRef<HTMLTextAreaElement>(null);
  // Native listener: keydown never reaches React's root, because the zone stops it before Monaco sees it.
  useEffect(() => {
    const el = ref.current!;
    el.focus();
    // Monaco can take the focus back when the click on "+" ends; take it again on the next frame.
    const raf = requestAnimationFrame(() => el.focus());
    const on = (e: KeyboardEvent) => {
      if (e.key === "Enter" && (e.metaKey || e.ctrlKey) && el.value.trim()) onAdd(el.value.trim());
    };
    el.addEventListener("keydown", on);
    return () => {
      cancelAnimationFrame(raf);
      el.removeEventListener("keydown", on);
    };
  }, []);
  return (
    <div className="h-full max-w-xl py-1.5 pl-3 font-sans" style={{ width }}>
      <div className="flex h-full flex-col rounded-lg border border-input bg-card shadow-sm transition-colors focus-within:border-ring focus-within:ring-3 focus-within:ring-ring/50">
        <textarea
          ref={ref}
          value={body}
          onChange={(e) => setBody(e.target.value)}
          placeholder={`Comment on line ${line}…`}
          className="min-h-0 flex-1 resize-none bg-transparent px-3 pt-3 text-[13px] leading-snug text-foreground outline-none! placeholder:text-muted-foreground"
        />
        <div className="flex items-center justify-between gap-3 border-t px-3 py-2.5">
          <span className="flex items-center gap-1.5 text-[11px] text-muted-foreground"><Kbd>⌘↵</Kbd> to add <Kbd>Esc</Kbd> to cancel</span>
          <div className="flex gap-2">
            <Button size="xs" variant="ghost" onClick={onCancel}>Cancel</Button>
            <Button size="xs" disabled={!body.trim()} onClick={() => onAdd(body.trim())}>Add comment</Button>
          </div>
        </div>
      </div>
    </div>
  );
}

// ---------------- Details ----------------

function Details({ state, rows, onClose }: { state: TaskState; rows: Row[]; onClose: () => void }) {
  // Claude keeps a checklist with TodoWrite; the latest call holds the current list.
  const todos = useMemo(() => {
    for (let i = rows.length - 1; i >= 0; i--) {
      for (const c of rows[i].event?.message?.content ?? []) {
        if (c.type === "tool_use" && c.name === "TodoWrite") return (c.input?.todos ?? []) as { content: string; status: string }[];
      }
    }
    return [];
  }, [rows]);
  const copy = (v: string) => navigator.clipboard.writeText(v).then(() => toast.success("Copied"));
  const Row = ({ icon, children }: { icon: ReactNode; children: ReactNode }) => (
    <div className="flex items-center gap-2.5 py-1 text-[13px] text-muted-foreground [&_svg]:size-3.5 [&_svg]:shrink-0">{icon}<span className="min-w-0 flex-1 truncate">{children}</span></div>
  );
  return (
    <div className="max-h-[70vh] overflow-y-auto p-4">
      <Row icon={<SourceIcon source={state.source} />}><span className="capitalize">{state.source}</span> · {state.kind}{state.occurrences > 1 ? ` · seen ${state.occurrences}×` : ""}</Row>
      <Row icon={<Clock />}>{ago(state.createdAt)}</Row>
      <div className="flex items-center gap-1">
        <Row icon={<GitBranch />}><span className="font-mono text-[12px]">{state.branch}</span></Row>
        <button onClick={() => copy(state.branch)} className="text-muted-foreground hover:text-foreground" aria-label="Copy branch"><Copy className="size-3.5" /></button>
      </div>
      {/* One row per repo, with its PR when there is one. */}
      {repoList(state).length === 0 && <Row icon={<FolderGit2 />}>No repo</Row>}
      {repoList(state).map((repo) => {
        const url = state.prs?.[repo] ?? (repo === state.repo ? state.prUrl : undefined);
        return (
          <Row key={repo} icon={<FolderGit2 />}>
            <span title={repo}>{repo.split("/").pop()}</span>
            {repo === state.repo && repoList(state).length > 1 && <span className="text-muted-foreground/70"> · primary</span>}
            {url && <> · <a href={url} target="_blank" rel="noreferrer" className="text-foreground hover:underline">#{url.split("/").pop()} <ExternalLink className="inline size-3 opacity-50" /></a></>}
          </Row>
        );
      })}

      {todos.length > 0 && (
        <>
          <h3 className="mb-2 mt-6 text-[13px] font-medium">Tasks</h3>
          <ul className="space-y-1.5">
            {todos.map((t, i) => (
              <li key={i} className="flex items-start gap-2 text-[13px]">
                {t.status === "completed" ? <Check className="mt-0.5 size-3.5 shrink-0 text-st-done" /> : t.status === "in_progress" ? <CircleDashed className="mt-0.5 size-3.5 shrink-0 animate-spin text-st-progress [animation-duration:3s]" /> : <Circle className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" />}
                <span className={cn(t.status === "completed" && "text-muted-foreground line-through")}>{t.content}</span>
              </li>
            ))}
          </ul>
        </>
      )}

      {state.error && state.error !== "no repo" && <p className="mt-6 rounded-md border border-destructive/30 bg-destructive/10 px-3 py-2 text-[12px] text-destructive">{state.error}</p>}

      {state.live && (
        <Button size="sm" variant="ghost" className="mt-6 w-full justify-start text-muted-foreground" onClick={onClose}>
          <X /> Close session
        </Button>
      )}
    </div>
  );
}

// Older sessions have only `repo`; newer ones list every repo, primary first.
const repoList = (s: TaskState) => s.repos ?? (s.repo ? [s.repo] : []);

// The floating composer area at the bottom of a conversation.
export function ComposerDock({ children }: { children: ReactNode }) {
  return <div className="pointer-events-none absolute inset-x-0 bottom-0 bg-gradient-to-t from-background from-60% to-transparent px-5 pb-3 pt-10">{children}</div>;
}
