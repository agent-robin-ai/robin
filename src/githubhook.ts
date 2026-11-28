// GitHub tells Robin when a PR closes or merges, so a session does not keep showing "PR open".
// The GitHub App sends `pull_request` events here, signed with GITHUB_WEBHOOK_SECRET.
// Everything except handleGithubHook is pure, so the tests run under plain Node without Workers bindings.
import type { Status, TaskState } from "./task";

const enc = new TextEncoder();
const hex = (b: ArrayBuffer) => [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, "0")).join("");

// Constant time, so the response time does not reveal how much of a guess was right.
export function sameToken(a: string, b: string) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

// X-Hub-Signature-256 is "sha256=" + the hex HMAC-SHA256 of the raw body.
export async function verifySignature(secret: string, body: string, header: string | null) {
  if (!secret || !header) return false;
  const key = await crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return sameToken(header, `sha256=${hex(await crypto.subtle.sign("HMAC", key, enc.encode(body)))}`);
}

// Only a closed (or merged) pull request matters; every other event is ignored.
export function parseClosedPr(event: string | null, body: string): { url: string; merged: boolean } | null {
  if (event !== "pull_request") return null;
  let p: any;
  try {
    p = JSON.parse(body);
  } catch {
    return null;
  }
  const url = p?.pull_request?.html_url;
  if (p?.action !== "closed" || typeof url !== "string" || !url) return null;
  return { url, merged: p.pull_request.merged === true };
}

type PrState = Pick<TaskState, "status" | "prs" | "prUrl" | "closedPrs">;

// Drops PRs GitHub reported closed. TaskAgent.save runs every state change through this, so a workflow that
// still holds its older copy of `prs` cannot bring a closed PR, or the "PR open" status, back.
export function withoutClosedPrs<T extends PrState>(s: T): T {
  const closed = s.closedPrs;
  if (!closed?.length) return s;
  const prs = Object.fromEntries(Object.entries(s.prs ?? {}).filter(([, u]) => !closed.includes(u)));
  const prUrl = s.prUrl && !closed.includes(s.prUrl) ? s.prUrl : Object.values(prs)[0];
  const status: Status = s.status === "pr_open" && !prUrl && !Object.keys(prs).length ? "done" : s.status;
  return { ...s, prs, prUrl, status };
}

// POST /webhooks/github
export async function handleGithubHook(req: Request, env: Env): Promise<Response> {
  const body = await req.text();
  if (!(await verifySignature(env.GITHUB_WEBHOOK_SECRET ?? "", body, req.headers.get("X-Hub-Signature-256")))) {
    return new Response("unauthorized", { status: 401 });
  }
  const pr = parseClosedPr(req.headers.get("X-GitHub-Event"), body);
  if (!pr) return new Response(null, { status: 204 });
  // Limitation: tasks.pr_url holds only the session's primary PR, so a multi-repo session hears only about
  // that one. Once it closes, the next open PR becomes primary and is matched from then on; a secondary PR
  // that closed earlier is not seen, and the session stays "PR open".
  const row = await env.DB.prepare("SELECT id FROM tasks WHERE pr_url = ?").bind(pr.url).first<{ id: string }>();
  if (!row) return new Response(null, { status: 204 });
  // Loaded here, not at the top, so the pure functions above import without the agents package.
  const { getAgentByName } = await import("agents");
  await (await getAgentByName(env.TaskAgent, row.id)).prClosed(pr.url, pr.merged);
  return new Response("ok");
}
