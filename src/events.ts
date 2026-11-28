// Pure helpers and the queue message shape. No runtime imports, so `npm test` runs them in Node.

export type Source = "slack" | "linear" | "console";

export type PeerEvent = {
  source: Source;
  kind: "alert" | "mention" | "reply" | "action";
  threadId: string; // Chat SDK thread ID, e.g. "slack:C123:1700000000.0001"
  tenantId: string; // Slack team ID or Linear organization ID
  channelId: string; // Slack channel ID or Linear team key
  text: string;
  author: string;
  actionId?: string;
  taskId?: string; // set on button clicks: the button value
  at: string;
};

export type Mode = "triage" | "docs" | "fix";

// Mentions are questions unless they ask for a fix or name a problem; alerts always triage.
const PROBLEM = /\b(triage|investigate|look (at|into)|debug|errors?|exceptions?|crash(es|ed|ing)?|broken|fail(s|ed|ing|ure)?|bugs?|outage|regression|not working|5\d\d)\b/i;

export function parseMode(text: string): Mode {
  if (/\bfix\b/i.test(text)) return "fix";
  return PROBLEM.test(text) ? "triage" : "docs";
}

// Reply to "Shall I fix?" written as text (Linear has no buttons).
export function parseDecision(text: string): "fix" | "self" | null {
  const t = text.toLowerCase();
  if (/\b(i('ll| will)|i'm going to|let me) (fix|handle|take)\b/.test(t)) return "self";
  if (/^\s*(yes|yep|go|go ahead|fix( it)?|please fix|shall|do it)\b/.test(t)) return "fix";
  return null;
}

// Same alert firing again must land in the same task: drop ids, numbers, and timestamps.
export function alertFingerprint(channelId: string, text: string): string {
  const firstLine = text.split("\n").find((l) => l.trim()) ?? "";
  const norm = firstLine
    .toLowerCase()
    .replace(/<[^>]+>/g, " ")
    .replace(/[0-9a-f]{8}-[0-9a-f-]{27,}/g, "#")
    .replace(/\b[0-9a-f]{7,}\b/g, "#")
    .replace(/\d+/g, "#")
    .replace(/[^\w#]+/g, " ")
    .trim();
  return `alert:${channelId}:${fnv1a(norm)}`;
}

function fnv1a(s: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(36);
}

// Durable Object names allow any string, but keep them readable in the console URL.
export function taskIdFor(ev: PeerEvent): string {
  if (ev.taskId) return ev.taskId;
  if (ev.kind === "alert") return alertFingerprint(ev.channelId, ev.text);
  return `thread:${ev.threadId}`;
}

// boat.dev returns output from a byte offset; only advance past complete lines.
export function splitCompleteLines(chunk: string): { lines: string[]; consumedBytes: number } {
  const end = chunk.lastIndexOf("\n");
  if (end < 0) return { lines: [], consumedBytes: 0 };
  const done = chunk.slice(0, end + 1);
  return {
    lines: done.split("\n").filter((l) => l.trim()),
    consumedBytes: new TextEncoder().encode(done).length,
  };
}

// Added and removed line counts for the file list. Counts lines, not hunks: a moved line counts as neither.
export function lineStats(original: string, modified: string): { additions: number; deletions: number } {
  const lines = (s: string) => (s ? s.replace(/\n$/, "").split("\n") : []);
  const pool = new Map<string, number>();
  for (const l of lines(original)) pool.set(l, (pool.get(l) ?? 0) + 1);
  let additions = 0;
  for (const l of lines(modified)) {
    const n = pool.get(l) ?? 0;
    if (n > 0) pool.set(l, n - 1);
    else additions++;
  }
  let deletions = 0;
  for (const n of pool.values()) deletions += n;
  return { additions, deletions };
}

// Every readable part of a Slack alert, once each: text, attachments (title, link, fields), and blocks.
export function slackAlertText(raw: any, text: string): string {
  const parts: string[] = [text];
  for (const a of raw.attachments ?? []) {
    parts.push(a.pretext, a.title, a.title_link, a.text ?? a.fallback);
    for (const f of a.fields ?? []) parts.push(f.title ? `${f.title}: ${f.value}` : f.value);
  }
  const blockText = (t: any) => (typeof t === "string" ? t : t?.text);
  for (const b of raw.blocks ?? []) {
    parts.push(blockText(b.text));
    for (const f of b.fields ?? []) parts.push(blockText(f));
    for (const e of b.elements ?? []) parts.push(blockText(e), e.url);
  }
  const seen = new Set<string>();
  return parts
    .map((p) => (typeof p === "string" ? p.trim() : ""))
    .filter((p) => p && !seen.has(p) && seen.add(p))
    .join("\n");
}
