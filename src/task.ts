import { Agent, callable, getAgentByName, getCurrentAgent, type Connection, type ConnectionContext } from "agents";
import { lineStats, parseDecision, parseMode, type Mode, type PeerEvent } from "./events";
import { demoDiffs, demoRows, demoState } from "./demo";
import { getSecret, listRepos, pickRepos, repoDir, repoMentions, setSetting } from "./settings";
import { shq } from "./boat";
import { sandboxFor } from "./sandbox";
import { sessionsChanged } from "./sessions";
import type { Button } from "./ingress";
import { orchestrate, orchestratorConfig, type VmMode } from "./orchestrator";
import { cardMarkdown, findingsCard, prCard, shorten, type CardSpec, type FindingsCard, type PrCard } from "./cards";
import type Anthropic from "@anthropic-ai/sdk";

export type Status =
  | "new" | "triaging" | "fixing" | "working"
  | "awaiting_decision" | "idle" | "pr_open"
  | "done" | "declined" | "failed";

export type Intent = "chat" | "fix" | "investigate" | "self" | "review" | "close";
export type Message = { intent: Intent; text: string; author: string };

export type TaskState = {
  id: string;
  title: string;
  source: PeerEvent["source"];
  kind: PeerEvent["kind"];
  mode: Mode;
  status: Status;
  live: boolean; // a workflow is running for this session
  threadId: string;
  tenantId: string;
  repo: string | null; // primary repo: its snapshot starts the VM
  base: string;
  repos?: string[]; // every repo in the session, primary first (older sessions only have `repo`)
  bases?: Record<string, string>; // base branch per repo
  branch: string;
  report: string;
  findings?: string;
  vmId?: string;
  workflowId?: string;
  sessionId?: string;
  prUrl?: string;
  occurrences: number;
  createdAt: string;
  error?: string;
  demo?: boolean; // seeded example: no VM, canned replies
  diffFiles?: number; // files saved in the diff table, so Changes works without a VM
  prs?: Record<string, string>; // PR URL per repo
  prTitles?: Record<string, string>; // PR title per repo
  orchSeen?: number; // last log row the orchestrator has seen
  card?: { id: string; spec: CardSpec }; // the findings card in the thread, edited after a decision
};

export type LogRow = { id: number; at: string; stage: string; event: any };

export type ReviewComment = { repo?: string; path: string; line: number; body: string };

export type ChangedFile = { repo: string; path: string; status: "A" | "M" | "D"; additions: number; deletions: number };

export class TaskAgent extends Agent<Env, TaskState> {
  onStart() {
    this.sql`CREATE TABLE IF NOT EXISTS log (id INTEGER PRIMARY KEY AUTOINCREMENT, at TEXT, stage TEXT, event TEXT)`;
    this.sql`CREATE TABLE IF NOT EXISTS vmlines (run TEXT PRIMARY KEY, next INTEGER)`;
    this.sql`CREATE TABLE IF NOT EXISTS orch (id INTEGER PRIMARY KEY AUTOINCREMENT, msg TEXT)`;
    this.sql`CREATE TABLE IF NOT EXISTS diff (repo TEXT, path TEXT, status TEXT, original TEXT, modified TEXT, additions INTEGER, deletions INTEGER, PRIMARY KEY (repo, path))`;
  }

  // The Worker authenticates the request and sets x-robin-user; a browser cannot set it.
  onConnect(conn: Connection, ctx: ConnectionContext) {
    conn.setState({ user: ctx.request.headers.get("x-robin-user") ?? "teammate" });
  }

  private caller(): string {
    const conn = getCurrentAgent().connection as Connection<{ user: string }> | undefined;
    return conn?.state?.user ?? "teammate";
  }

  private get link() {
    return `${this.env.PUBLIC_URL}/s/${encodeURIComponent(this.name)}`;
  }

  private async save(patch: Partial<TaskState>) {
    // A workflow step that finishes after a delete must not bring the session back.
    if (!this.state?.id) return;
    const s = { ...this.state, ...patch };
    this.setState(s);
    await this.env.DB.prepare(
      `INSERT INTO tasks (id, title, source, kind, status, repo, pr_url, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET status = excluded.status, pr_url = excluded.pr_url, updated_at = excluded.updated_at`,
    )
      .bind(s.id, s.title, s.source, s.kind, s.status, s.repo, s.prUrl ?? null, s.createdAt, new Date().toISOString())
      .run();
    this.ctx.waitUntil(sessionsChanged(this.env));
  }

  // ---- Called by the queue consumer ----

  // Accepts an event and handles it in the background, so the caller (the console's route) answers at once.
  startEvent(ev: PeerEvent) {
    this.ctx.waitUntil(this.handleEvent(ev).catch((err) => console.error("event failed", this.name, err)));
  }

  async handleEvent(ev: PeerEvent) {
    if (!this.state?.id) return this.begin(ev);
    const s = this.state;

    if (ev.kind === "alert") {
      await this.save({ occurrences: s.occurrences + 1 });
      await this.env.DB.prepare("INSERT OR IGNORE INTO threads (thread_id, task_id) VALUES (?, ?)").bind(ev.threadId, s.id).run();
      if (ev.threadId !== s.threadId) await this.say(`This alert is already open (seen ${s.occurrences + 1} times). Session: ${this.link}`, undefined, ev.threadId);
      return;
    }

    // Buttons and "fix" / "I'll fix it" replies decide; anything else goes to the orchestrator.
    const decision = ev.actionId === "peer_fix" ? "fix" : ev.actionId === "peer_self" ? "self" : s.status === "awaiting_decision" ? parseDecision(ev.text) : null;
    if (decision) return this.decideNow(decision, ev.author, ev.text);
    await this.converse({ intent: "chat", text: ev.text, author: ev.author });
  }

  // A decision gets an answer at once; the fix itself takes minutes, and "I'll fix it" needs no VM at all.
  private async decideNow(decision: "fix" | "self", author: string, text = "") {
    const s = this.state!;
    if (s.demo) return this.message({ intent: decision, text, author });
    this.logUser({ intent: decision, text, author });
    if (decision === "self") {
      await this.save({ status: "declined" });
      await this.closeCard(`👍 ${author} is taking this one`);
      return this.say(`👍 ${author} is taking this one. Mention me if you want a hand.`);
    }
    if (["fixing", "working", "triaging"].includes(s.status)) return this.say("I'm already working on this. I'll post the result here.");
    await this.closeCard(`🛠️ Fix requested by ${author}`);
    await this.say(`🛠️ On it. ${author} asked for a fix; I'll post the pull request here when it's ready.`);
    await this.message({ intent: "fix", text, author }, true);
  }

  private async begin(ev: PeerEvent) {
    // Independent reads at the same time: repo routing and the orchestrator's key.
    const [{ repos, unknown }, config] = await Promise.all([
      pickRepos(this.env, ev.channelId, ev.text),
      ev.kind === "alert" ? null : orchestratorConfig(this.env),
    ]);
    const repo = repos[0];
    const title = (ev.text.split("\n").find((l) => l.trim()) ?? "Untitled").replace(/<@[^>]+>\s*/g, "").slice(0, 120);
    this.setState({
      id: this.name,
      title,
      source: ev.source,
      kind: ev.kind,
      mode: ev.kind === "alert" ? "triage" : parseMode(ev.text),
      status: "new",
      live: false,
      threadId: ev.threadId,
      tenantId: ev.tenantId,
      repo: repo?.name ?? null,
      base: repo?.base_branch ?? "main",
      repos: repos.map((r) => r.name),
      bases: Object.fromEntries(repos.map((r) => [r.name, r.base_branch])),
      branch: `robin/${crypto.randomUUID().slice(0, 8)}`,
      report: `Reported by ${ev.author} via ${ev.source} (${ev.kind}):\n\n${ev.text}`,
      occurrences: 1,
      createdAt: new Date().toISOString(),
    });
    this.logUser({ intent: "chat", text: ev.text, author: ev.author });
    const thread = this.env.DB.prepare("INSERT OR IGNORE INTO threads (thread_id, task_id) VALUES (?, ?)").bind(ev.threadId, this.name).run();
    if (unknown.length) await this.say(cannotAccess(unknown));
    // Alerts always need the VM; mentions go to the orchestrator first.
    if (!config) {
      await thread;
      return this.start();
    }
    await Promise.all([thread, this.save({ status: "idle" })]);
    await this.converse({ intent: "chat", text: ev.text, author: ev.author }, true);
  }

  // ---- The orchestrator: answers in the Worker, starts the VM only for deep work ----

  private turns: Promise<unknown> = Promise.resolve();

  // One turn at a time, so two quick messages cannot interleave the history.
  private converse(m: Message, logged = false) {
    const run = this.turns.then(() => this.converseNow(m, logged));
    this.turns = run.catch(() => {});
    return run;
  }

  private async converseNow(m: Message, logged: boolean) {
    const s = this.state!;
    const config = s.demo ? null : await orchestratorConfig(this.env);
    if (!config) return this.message(m);
    if (!logged) this.logUser(m);
    const mentioned = repoMentions(m.text).filter((n) => !reposOf(s).some((r) => r.toLowerCase() === n));
    if (mentioned.length) await this.addRepos(mentioned);

    const all = (await listRepos(this.env)).map((r) => r.name);
    // VM posts since the last turn, so the orchestrator knows what the coding agent reported.
    const updates = this.sql<{ id: number; event: string }>`SELECT id, event FROM log WHERE id > ${s.orchSeen ?? 0} AND stage = 'peer' ORDER BY id`
      .map((r) => JSON.parse(r.event).text as string)
      .filter((t) => t?.trim());
    const st = this.state!;
    const turn = [
      `<session>\nstatus: ${st.status}; VM agent: ${st.live ? "running" : "not running"}\nsession repos: ${reposOf(st).join(", ") || "none yet"}\nall connected repos: ${all.join(", ") || "none"}${Object.keys(st.prs ?? {}).length ? `\npull requests: ${Object.values(st.prs!).join(", ")}` : ""}\n</session>`,
      updates.length ? `<vm_agent_posts>\n${updates.join("\n---\n").slice(-12000)}\n</vm_agent_posts>` : "",
      `<message from="${m.author.replace(/"/g, "")}">\n${m.text}\n</message>`,
    ].filter(Boolean).join("\n\n");

    // A long history starts over; the session block and the VM posts carry the context forward.
    let rows = this.sql<{ msg: string }>`SELECT msg FROM orch ORDER BY id`;
    if (rows.length > 60) {
      this.sql`DELETE FROM orch`;
      rows = [];
    }
    const history = rows.map((r) => JSON.parse(r.msg) as Anthropic.Beta.BetaMessageParam);
    const before = history.length;
    const draft = await this.openDraft();
    try {
      const { reply, handedOff } = await orchestrate(this.env, config, {
        repos: all,
        runInVm: (mode, brief, repos) => this.runInVm(mode, brief, repos, m.author),
        onText: (d) => draft.text(d),
        onStatus: (st) => draft.status(st),
      }, history, turn);
      // Saved only after a full turn: a half turn (a tool call without its result) breaks the next request.
      for (const msg of history.slice(before)) this.sql`INSERT INTO orch (msg) VALUES (${JSON.stringify(msg)})`;
      this.ctx.waitUntil(setSetting(this.env, "orchestrator_last_used", new Date().toISOString()).catch(() => {}));
      await draft.finish(reply || (handedOff ? "" : "I have nothing to add."));
    } catch (err) {
      console.error("orchestrator failed", this.name, err);
      await draft.finish(`I could not answer that: ${err instanceof Error ? err.message : String(err)}`);
    }
    const seen = this.sql<{ id: number }>`SELECT COALESCE(MAX(id), 0) AS id FROM log`[0].id;
    await this.save({ orchSeen: seen });
  }

  // A reply in progress. The console gets it about 6 times a second; Slack gets a placeholder that is edited
  // about every 1.5 s (Slack limits edits), and the final reply replaces it. Linear gets only the final reply.
  private async openDraft() {
    let text = "";
    let status = "Thinking…";
    let slackAt = 0;
    let slackTimer: ReturnType<typeof setTimeout> | undefined;
    let consoleTimer: ReturnType<typeof setTimeout> | undefined;
    const s = this.state!;
    const slack = s.source === "slack" && !s.demo;
    const ingress = slack ? await getAgentByName(this.env.Ingress, "main") : null;
    const placeholder = ingress ? await ingress.say(s.threadId, s.tenantId, "💭 Thinking…").catch(() => null) : null;

    const toConsole = () => {
      consoleTimer = undefined;
      this.broadcast(JSON.stringify({ type: "draft", text, status }));
    };
    const toSlack = async () => {
      slackTimer = undefined;
      slackAt = Date.now();
      const body = text ? `${shorten(text, 1500, this.link)} ▍` : `💭 ${status}`;
      await ingress!.edit(s.threadId, s.tenantId, placeholder!, { markdown: body }).catch(() => {});
    };
    const changed = () => {
      consoleTimer ??= setTimeout(toConsole, 150);
      if (placeholder && !slackTimer) slackTimer = setTimeout(toSlack, Math.max(0, 1500 - (Date.now() - slackAt)));
    };
    toConsole();
    return {
      text: (d: string) => { text += d; changed(); },
      // A tool call ends the text written before it: the status replaces it until the next answer starts.
      status: (st: string) => { status = st; text = ""; changed(); },
      finish: async (reply: string) => {
        clearTimeout(consoleTimer);
        clearTimeout(slackTimer);
        this.broadcast(JSON.stringify({ type: "draft", done: true }));
        if (!reply) {
          if (placeholder) await ingress!.edit(s.threadId, s.tenantId, placeholder, { markdown: "🧭 Handing this to the coding agent." }).catch(() => {});
          return;
        }
        if (!placeholder) return void (await this.say(reply));
        this.ingest("peer", [JSON.stringify({ type: "peer_say", text: reply })]);
        await ingress!.edit(s.threadId, s.tenantId, placeholder, { markdown: shorten(reply, 1500, this.link) }).catch(() => this.say(reply));
      },
    };
  }

  private async runInVm(mode: VmMode, brief: string, repos: string[], author: string): Promise<string> {
    const extra = repos.filter((r) => !reposOf(this.state!).includes(r));
    if (extra.length) await this.addRepos(extra.map((r) => r.toLowerCase()));
    const s = this.state!;
    if (!s.repo) return "This session has no repo. Ask which repo, or ask them to write repo=owner/name.";
    const intent: Intent = mode === "fix" ? "fix" : mode === "investigate" ? "investigate" : "chat";
    if (s.live && s.workflowId) {
      await this.sendWorkflowEvent("TASK_WORKFLOW", s.workflowId, { type: "message", payload: { intent, text: brief, author } satisfies Message });
      return "Sent to the running VM agent.";
    }
    if (!s.workflowId) {
      // The session's first VM run: the brief becomes part of the report it starts from.
      await this.save({ mode: mode === "fix" ? "fix" : mode === "investigate" ? "triage" : "docs", report: `${s.report}\n\nBrief from Robin's orchestrator:\n${brief}` });
      await this.start();
    } else {
      await this.start({ intent, text: brief, author });
    }
    return this.state!.live ? "Started the VM agent. It posts its own updates in the thread." : `The VM could not start: ${this.state!.error ?? "unknown error"}.`;
  }

  private async start(followup?: Message) {
    // The primary repo's snapshot starts the VM; extra repos are cloned into it.
    const repo = (await listRepos(this.env)).find((r) => r.name === this.state!.repo);
    if (!repo?.snapshot) {
      await this.save({ status: "failed", error: "no repo" });
      await this.say(
        this.state!.repo
          ? `Repo \`${this.state!.repo}\` has no snapshot yet. Build it in Settings, then write again.`
          : "I could not tell which repo this is about. Map this channel or team to a repo in Settings, or write again with `repo=owner/name`.",
      );
      return;
    }
    const workflowId = await this.runWorkflow("TASK_WORKFLOW", { taskId: this.name, followup });
    const status = followup ? (followup.intent === "fix" ? "fixing" : followup.intent === "investigate" ? "triaging" : "working") : this.state!.mode === "fix" ? "fixing" : "triaging";
    await this.save({ workflowId, live: true, status, error: undefined });
    const repos = reposOf(this.state!);
    if (!followup) await this.say(`${{ triage: "Looking into it", fix: "Working on a fix", docs: "On it" }[this.state!.mode]}${repos.length > 1 ? ` across ${repos.length} repos` : ""}. Follow along: ${this.link}`);
  }

  private logUser(m: Message) {
    if (m.text || m.intent !== "chat") this.ingest("user", [JSON.stringify({ type: "user_message", ...m })]);
  }

  // One path for every follow-up: console, thread replies, buttons, and review comments.
  async message(m: Message, logged = false) {
    if (!logged) this.logUser(m);
    const s = this.state!;
    // "repo=owner/name" in a follow-up adds that repo; the workflow clones it before the next turn.
    const mentioned = repoMentions(m.text).filter((n) => !reposOf(s).some((r) => r.toLowerCase() === n));
    if (mentioned.length && !s.demo) await this.addRepos(mentioned);
    if (s.demo) {
      const what = m.intent === "review" ? `address these review comments and push:\n\n${m.text}` : m.intent === "close" ? "close the session" : `work on: “${m.text || m.intent}”`;
      return this.say(`This is a demo session, so Robin is not running. In a real session I would now ${what}`);
    }
    if (s.live && s.workflowId) {
      // Workflows buffer events, so a message sent while Robin works runs right after the current turn.
      await this.sendWorkflowEvent("TASK_WORKFLOW", s.workflowId, { type: "message", payload: m });
    } else if (m.intent !== "close" && m.intent !== "self") {
      await this.start(m); // the session ended: continue in a fresh VM on the same branch
    }
  }

  private async addRepos(names: string[]) {
    const all = await listRepos(this.env);
    const found = names.map((n) => all.find((r) => r.name.toLowerCase() === n)).filter((r) => !!r);
    const missing = names.filter((n) => !found.some((r) => r.name.toLowerCase() === n));
    if (found.length) {
      const s = this.state!;
      await this.save({
        repos: [...reposOf(s), ...found.map((r) => r.name)],
        bases: { ...(s.bases ?? {}), ...Object.fromEntries(found.map((r) => [r.name, r.base_branch])) },
        // A session that started without a repo gets its primary here.
        ...(s.repo ? {} : { repo: found[0].name, base: found[0].base_branch }),
      });
      await this.say(`Added ${found.map((r) => `\`${r.name}\``).join(", ")} to this session.`);
    }
    if (missing.length) await this.say(cannotAccess(missing));
  }

  // ---- Called by TaskWorkflow over RPC ----

  info(): TaskState | null {
    return this.state?.id ? this.state : null;
  }

  async setStatus(status: Status, patch: Partial<TaskState> = {}) {
    await this.save({ ...patch, status });
  }

  // Every thread reply is also logged, so the console shows the conversation. Console sessions have no thread.
  // The log keeps the full text; Slack and Linear get the card, or a shortened text with a link to the rest.
  async say(markdown: string, buttons?: Button[], threadId = this.state!.threadId, card?: CardSpec): Promise<string | null> {
    this.ingest("peer", [JSON.stringify({ type: "peer_say", text: markdown, buttons: buttons?.map((b) => b.id) })]);
    if (this.state!.source === "console" || this.state!.demo) return null;
    const linear = this.state!.source === "linear";
    // The reply is already in the log; a Slack or Linear failure must not stop the session.
    try {
      const ingress = await getAgentByName(this.env.Ingress, "main");
      if (card) return await ingress.say(threadId, this.state!.tenantId, linear ? cardMarkdown(card) : "", undefined, linear ? undefined : card);
      return await ingress.say(threadId, this.state!.tenantId, shorten(markdown, 1500, this.link), buttons);
    } catch (err) {
      console.error("thread post failed", this.name, err);
      return null;
    }
  }

  // Findings: the full report in the log and the Investigation tab; a short card in the thread.
  async postFindings(text: string, card: FindingsCard | null, fixable: boolean) {
    const buttons: Button[] | undefined = fixable && this.state!.source !== "linear"
      ? [{ id: "peer_fix", label: "Fix it", value: this.name }, { id: "peer_self", label: "I'll take it", value: this.name }]
      : undefined;
    const spec = card ? findingsCard({ ...card, fixable }, this.link, buttons) : null;
    if (!spec) {
      await this.say(text || "Triage produced no findings.");
      if (fixable) await this.askFix();
      return;
    }
    // The console's own buttons come from the log row, so the full text is logged with them.
    const id = await this.say(text, fixable ? buttons : undefined, this.state!.threadId, spec);
    if (fixable && this.state!.source === "linear") await this.askFix();
    if (id) await this.save({ card: { id, spec } });
  }

  // A short PR summary in the thread; the full description is in the PR and the log.
  async postPr(text: string, card: PrCard | null, prs: { repo: string; url: string }[]) {
    const full = `${text}\n\n${prs.length > 1 ? "Pull requests" : "Pull request"}:\n${prs.map((p) => `- ${p.repo}: ${p.url}`).join("\n")}`;
    await this.say(full, undefined, this.state!.threadId, prCard(card, prs, text.split("\n")[0] ?? "", this.link));
  }

  // After a decision, the card keeps its content but its buttons become a line saying who decided.
  private async closeCard(note: string) {
    const c = this.state?.card;
    if (!c || this.state!.source !== "slack") return;
    try {
      const ingress = await getAgentByName(this.env.Ingress, "main");
      await ingress.edit(this.state!.threadId, this.state!.tenantId, c.id, { card: { ...c.spec, buttons: undefined, note: [c.spec.note, note].filter(Boolean).join(" · ") } });
      await this.save({ card: undefined });
    } catch (err) {
      console.error("card edit failed", this.name, err);
    }
  }

  async askFix() {
    // Linear has no buttons, so it gets a text prompt that parseDecision understands.
    if (this.state!.source === "linear") return this.say("Reply **fix** and I will open a PR, or **I'll fix it** to take it yourself.");
    await this.say("", [
      { id: "peer_fix", label: "Shall I fix", value: this.name },
      { id: "peer_self", label: "I will fix it", value: this.name },
    ]);
  }

  ingest(stage: string, lines: string[]) {
    const at = new Date().toISOString();
    for (const line of lines) {
      let event: any;
      try {
        event = JSON.parse(line);
      } catch {
        event = { type: "raw", text: line };
      }
      if (event.type === "system" && event.subtype === "init" && event.session_id) {
        this.setState({ ...this.state!, sessionId: event.session_id });
      }
      this.sql`INSERT INTO log (at, stage, event) VALUES (${at}, ${stage}, ${line})`;
      const id = this.sql<{ id: number }>`SELECT last_insert_rowid() AS id`[0].id;
      this.broadcast(JSON.stringify({ type: "log", row: { id, at, stage, event } satisfies LogRow }));
    }
  }

  // Output pushed by the VM (see vmhook.ts). `from` is the index of the first line; a retried batch is not stored twice.
  vmLines(instanceId: string, label: string, from: number, text: string) {
    if (!this.state?.id) return;
    const run = `${instanceId}|${label}`;
    const lines = text.split("\n");
    if (lines.at(-1) === "") lines.pop();
    const next = this.sql<{ next: number }>`SELECT next FROM vmlines WHERE run = ${run}`[0]?.next ?? 0;
    const fresh = lines.slice(Math.max(0, next - from)).filter((l) => l.trim());
    if (fresh.length) this.ingest(label, fresh);
    this.sql`INSERT INTO vmlines (run, next) VALUES (${run}, ${Math.max(next, from + lines.length)}) ON CONFLICT(run) DO UPDATE SET next = excluded.next`;
  }

  lastResult(stage: string): string {
    const rows = this.sql<{ event: string }>`SELECT event FROM log WHERE stage = ${stage} ORDER BY id DESC LIMIT 50`;
    for (const r of rows) {
      const e = JSON.parse(r.event);
      if (e.type === "result") return e.result ?? "";
    }
    return "";
  }

  async archive() {
    const rows = this.sql<{ event: string; stage: string; at: string }>`SELECT at, stage, event FROM log ORDER BY id`;
    const body = rows.map((r) => JSON.stringify({ at: r.at, stage: r.stage, event: JSON.parse(r.event) })).join("\n");
    await this.env.LOGS.put(`tasks/${encodeURIComponent(this.name)}.ndjson`, body);
  }

  // ---- Called by the console ----

  @callable()
  getLog(afterId = 0): LogRow[] {
    return this.sql<{ id: number; at: string; stage: string; event: string }>`SELECT * FROM log WHERE id > ${afterId} ORDER BY id`.map(
      (r) => ({ ...r, event: JSON.parse(r.event) }),
    );
  }

  @callable()
  async send(text: string) {
    if (!text?.trim()) throw new Error("Write a message.");
    const turn = this.converse({ intent: "chat", text: text.trim(), author: this.caller() });
    // The reply streams over the WebSocket, so the composer is free right away; the object keeps running.
    this.ctx.waitUntil(turn.catch((err) => console.error("turn failed", this.name, err)));
  }

  @callable()
  async decide(decision: "fix" | "self") {
    await this.decideNow(decision, this.caller());
  }

  @callable()
  async submitReview(comments: ReviewComment[]) {
    // Code formatting keeps paths like __tests__ from turning into markdown bold.
    const text = comments.map((c, i) => `${i + 1}. \`${c.repo ? `${c.repo}/` : ""}${c.path}:${c.line}\` — ${c.body}`).join("\n");
    await this.message({ intent: "review", text, author: this.caller() });
  }

  @callable()
  async close() {
    await this.message({ intent: "close", text: "", author: this.caller() });
  }

  // Stops the run, deletes the VM, and removes every record of the session. The GitHub PR stays.
  async remove() {
    const s = this.state;
    if (s?.workflowId && s.live) await this.terminateWorkflow(s.workflowId).catch(() => {}); // may have just ended
    if (s?.vmId) {
      const box = await sandboxFor(this.env).catch(() => null);
      if (box) await box.delete(s.vmId).catch(() => {});
    }
    await this.env.DB.batch([
      this.env.DB.prepare("DELETE FROM tasks WHERE id = ?").bind(this.name),
      this.env.DB.prepare("DELETE FROM threads WHERE task_id = ?").bind(this.name),
    ]);
    await this.env.LOGS.delete(`tasks/${encodeURIComponent(this.name)}.ndjson`);
    await sessionsChanged(this.env);
    this.broadcast(JSON.stringify({ type: "deleted" }));
    await this.destroy();
  }

  private async vm() {
    const s = this.state;
    if (!s?.vmId) throw new Error("This session has no VM right now. Send a message to start one.");
    const boat = await sandboxFor(this.env);
    // The workflow stops the VM while it waits; wake it for the diff view.
    if (!(await boat.ready(s.vmId))) {
      await boat.resume(s.vmId).catch(() => {});
      await boat.waitReady(s.vmId);
    }
    return { boat, id: s.vmId };
  }

  private baseOf(repo: string) {
    return this.state?.bases?.[repo] ?? this.state?.base ?? "main";
  }

  // Live sessions read the VM; finished and demo sessions read the diff saved in this agent's storage.
  private get vmLive() {
    return !!(this.state?.live && this.state.vmId && !this.state.demo);
  }

  @callable()
  async changedFiles(): Promise<ChangedFile[]> {
    if (this.vmLive) return this.vmFiles();
    return this.sql<ChangedFile>`SELECT repo, path, status, additions, deletions FROM diff ORDER BY repo, path`;
  }

  @callable()
  async fileDiff(repo: string, path: string): Promise<{ original: string; modified: string }> {
    if (this.vmLive) return this.vmFileDiff(repo, path);
    return this.sql<{ original: string; modified: string }>`SELECT original, modified FROM diff WHERE repo = ${repo} AND path = ${path}`[0] ?? { original: "", modified: "" };
  }

  // Diff against the merge base, including uncommitted work, so the view matches what the PR will show.
  private async vmFiles(): Promise<ChangedFile[]> {
    const { boat, id } = await this.vm();
    const perRepo = await Promise.all(
      reposOf(this.state!).map(async (repo) => {
        const r = await boat.exec(
          id,
          `cd ${repoDir(repo)} 2>/dev/null || exit 0; mb=$(git merge-base origin/${shq(this.baseOf(repo))} HEAD) && git diff --no-renames --numstat $mb && echo '@@@' && git diff --no-renames --name-status $mb`,
          30,
        );
        const [num = "", names = ""] = r.stdout.split("@@@\n");
        const status = new Map(names.split("\n").filter(Boolean).map((l) => { const [st, path] = l.split("\t"); return [path, st[0] as ChangedFile["status"]]; }));
        return num.split("\n").filter(Boolean).map((l): ChangedFile => {
          const [add, del, path] = l.split("\t");
          return { repo, path, status: status.get(path) ?? "M", additions: Number(add) || 0, deletions: Number(del) || 0 };
        });
      }),
    );
    return perRepo.flat();
  }

  private async vmFileDiff(repo: string, path: string) {
    const { boat, id } = await this.vm();
    const dir = repoDir(repo);
    const [a, b] = await Promise.all([
      boat.exec(id, `cd ${dir} && git show $(git merge-base origin/${shq(this.baseOf(repo))} HEAD):${shq(path)} 2>/dev/null || true`, 30),
      boat.exec(id, `cd ${dir} && cat -- ${shq(path)} 2>/dev/null || true`, 30),
    ]);
    return { original: a.stdout, modified: b.stdout };
  }

  // Called by the workflow before it deletes the VM. Large files are skipped to stay under storage limits.
  async captureDiff() {
    if (!this.state?.vmId) return;
    const files = (await this.vmFiles()).slice(0, 200);
    this.sql`DELETE FROM diff`;
    for (const f of files) {
      const d = await this.vmFileDiff(f.repo, f.path);
      if (d.original.length + d.modified.length > 512_000) continue;
      this.sql`INSERT OR REPLACE INTO diff VALUES (${f.repo}, ${f.path}, ${f.status}, ${d.original}, ${d.modified}, ${f.additions}, ${f.deletions})`;
    }
    this.setState({ ...this.state, diffFiles: files.length });
  }

  // Dev only (POST /api/dev/seed): a finished session with a conversation and a two-repo diff.
  async seedDemo() {
    this.setState({ ...demoState, id: this.name, createdAt: new Date(Date.now() - 40 * 45_000).toISOString(), diffFiles: demoDiffs.length });
    // Times are set here: in Workers, Date.now() at module load returns 0.
    demoRows.forEach((r, i) => {
      const at = new Date(Date.now() - (demoRows.length - i) * 45_000).toISOString();
      this.sql`INSERT INTO log (at, stage, event) VALUES (${at}, ${r.stage}, ${JSON.stringify(r.event)})`;
    });
    for (const d of demoDiffs) {
      const { additions, deletions } = lineStats(d.original, d.modified);
      this.sql`INSERT OR REPLACE INTO diff VALUES (${d.repo}, ${d.path}, ${d.status}, ${d.original}, ${d.modified}, ${additions}, ${deletions})`;
    }
    await this.save({});
  }
}

// Older sessions have only `repo`; newer ones list every repo, primary first.
export const reposOf = (s: Pick<TaskState, "repo" | "repos">) => s.repos ?? (s.repo ? [s.repo] : []);

const cannotAccess = (names: string[]) =>
  `I cannot use ${names.map((n) => `\`${n}\``).join(", ")}. Add ${names.length > 1 ? "them" : "it"} in Settings → Repositories (the GitHub App must have access), then mention it again with \`repo=owner/name\`.`;
