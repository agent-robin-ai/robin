// Short Slack cards for Robin's results. The full text stays in the console and in the PR.
import type { Button } from "./ingress";

export type CardSpec = {
  title: string;
  lines?: string[]; // markdown: **bold** and `code` work in Slack too
  note?: string; // small grey line under the lines
  buttons?: Button[];
  links?: { label: string; url: string }[];
};

export type FindingsCard = { summary?: string; severity?: string; cause?: string; where?: string; fix?: string; confidence?: string; fixable?: boolean };
export type PrCard = { title?: string; changes?: string[]; tests?: string };

// Claude ends its final message with a ```card block of JSON; the text before it is the full report.
export function splitCard<T>(raw: string): { text: string; card: T | null } {
  const m = raw.match(/```card\s*\n([\s\S]*?)\n?```\s*$/);
  if (!m) return { text: raw.trim(), card: null };
  try {
    return { text: raw.slice(0, m.index).trim(), card: JSON.parse(m[1]) as T };
  } catch {
    return { text: raw.slice(0, m.index).trim(), card: null };
  }
}

const SEVERITY: Record<string, string> = { critical: "🔴 Critical", high: "🟠 High", medium: "🟡 Medium", low: "🟢 Low" };
const clip = (s: string | undefined, n: number) => (s && s.length > n ? `${s.slice(0, n - 1)}…` : s ?? "");

export function findingsCard(c: FindingsCard, link: string, buttons?: Button[]): CardSpec {
  const sev = SEVERITY[(c.severity ?? "").toLowerCase()];
  const lines = [
    c.cause && `**Cause:** ${clip(c.cause, 300)}`,
    c.fix && `**Fix:** ${clip(c.fix, 300)}`,
  ].filter((l): l is string => !!l);
  const meta = [c.where && `\`${c.where}\``, c.confidence && `confidence ${c.confidence}`].filter(Boolean).join(" · ");
  return {
    title: clip(`${sev ? `${sev} · ` : ""}${c.summary ?? "Investigation finished"}`, 150),
    lines,
    note: meta || undefined,
    buttons: c.fixable ? buttons : undefined,
    links: [{ label: "Full report", url: `${link}?tab=investigation` }],
  };
}

export function prCard(c: PrCard | null, prs: { repo: string; url: string }[], fallbackTitle: string, link: string): CardSpec {
  const title = c?.title || fallbackTitle || "Opened a pull request";
  return {
    title: clip(`✅ ${prs.length > 1 ? `Opened ${prs.length} PRs` : "Opened a PR"} · ${title}`, 150),
    lines: (c?.changes ?? []).slice(0, 3).map((ch) => `• ${clip(ch, 200)}`),
    note: c?.tests ? `Tests: ${clip(c.tests, 200)}` : undefined,
    links: [
      ...prs.slice(0, 3).map((p) => ({ label: `View PR #${p.url.split("/").pop()}${prs.length > 1 ? ` (${p.repo.split("/").pop()})` : ""}`, url: p.url })),
      { label: "Review in Robin", url: `${link}?tab=changes` },
    ],
  };
}

// For Linear (no Slack cards) and for posts that have no card: the same content as plain markdown.
export function cardMarkdown(c: CardSpec): string {
  return [
    `**${c.title}**`,
    ...(c.lines ?? []),
    c.note && `_${c.note}_`,
    (c.links ?? []).map((l) => `[${l.label}](${l.url})`).join(" · "),
  ].filter(Boolean).join("\n\n");
}

// A long reply in a chat thread is cut at a paragraph, with a link to the full text.
export function shorten(md: string, max: number, link: string): string {
  if (md.length <= max) return md;
  const cut = md.lastIndexOf("\n\n", max);
  return `${md.slice(0, cut > max / 2 ? cut : max).trim()}\n\n… [Read the full reply in Robin](${link})`;
}
