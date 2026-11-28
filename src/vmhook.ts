// The VM pushes command output to Robin, and the workflow waits for a "done" event instead of polling.
// Incoming requests are not subrequests, so a long task costs the workflow almost none.
import { getAgentByName } from "agents";

export type HookTarget = { wf: "task" | "snapshot"; id: string; task?: string };

const enc = new TextEncoder();
const hex = (b: ArrayBuffer) => [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, "0")).join("");

// One token per workflow instance and stage: it can only add log lines and finish that one run.
export async function hookToken(env: Env, t: HookTarget, label: string) {
  const key = await crypto.subtle.importKey("raw", enc.encode(`vm-hook:${env.ENCRYPTION_KEY}`), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return hex(await crypto.subtle.sign("HMAC", key, enc.encode(`${t.wf}|${t.id}|${t.task ?? ""}|${label}`)));
}

// Constant time, so the response time does not reveal how much of a guess was right.
function sameToken(a: string, b: string) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

export const doneEvent = (label: string) => `vmdone-${label.replace(/[^a-zA-Z0-9_-]/g, "-")}`.slice(0, 100);

export function hookUrl(env: Env, t: HookTarget, label: string) {
  const q = new URLSearchParams({ wf: t.wf, id: t.id, task: t.task ?? "", label });
  return `${env.PUBLIC_URL}/hooks/vm?${q}`;
}

// Runs in the VM: starts the command, sends complete stdout lines every 3 s (500 lines per request, retried
// until accepted), then sends the exit code and the end of stderr. `from` lets Robin drop lines it already has.
export const RUN_SH = `#!/bin/bash
# usage: run.sh <hook-url> <token> <command-file>
url="$1"; tok="$2"; cmdfile="$3"
out="$cmdfile.out"; err="$cmdfile.err"
: > "$out"; : > "$err"
bash "$cmdfile" > "$out" 2> "$err" &
pid=$!
trap 'kill "$pid" 2>/dev/null; exit 143' TERM INT
sent=0
post() { curl -fsS -m 30 -X POST -H "Authorization: Bearer $tok" -H "Content-Type: text/plain" --data-binary @- "$url&$1" >/dev/null 2>&1; }
flush() {
  local n to
  n=$(wc -l < "$out")
  while [ "$sent" -lt "$n" ]; do
    to=$(( sent + 500 < n ? sent + 500 : n ))
    if sed -n "$((sent + 1)),\${to}p" "$out" | post "kind=lines&from=$sent"; then sent=$to; else return 1; fi
  done
}
while kill -0 "$pid" 2>/dev/null; do flush; sleep 3; done
wait "$pid"; code=$?
# A last line without a newline still counts.
if [ -s "$out" ] && [ -n "$(tail -c 1 "$out")" ]; then echo >> "$out"; fi
for i in $(seq 1 20); do flush && break; sleep 5; done
for i in $(seq 1 20); do tail -c 2000 "$err" | post "kind=done&code=$code" && break; sleep 5; done
`;

// POST /hooks/vm?wf=&id=&task=&label=&kind=lines|done&from=|code=, with the run's token.
export async function handleVmHook(req: Request, env: Env): Promise<Response> {
  const q = new URL(req.url).searchParams;
  const wf = q.get("wf");
  if (wf !== "task" && wf !== "snapshot") return new Response("bad target", { status: 400 });
  const t: HookTarget = { wf, id: q.get("id") ?? "", task: q.get("task") || undefined };
  const label = q.get("label") ?? "";
  const given = (req.headers.get("Authorization") ?? "").replace(/^Bearer /, "");
  if (!t.id || !sameToken(given, await hookToken(env, t, label))) return new Response("unauthorized", { status: 401 });

  const body = await req.text();
  if (q.get("kind") === "lines") {
    if (t.wf === "task" && t.task) await (await getAgentByName(env.TaskAgent, t.task)).vmLines(t.id, label, Number(q.get("from") ?? 0), body);
    return new Response("ok");
  }
  if (q.get("kind") === "done") {
    const binding = t.wf === "task" ? env.TASK_WORKFLOW : env.SNAPSHOT_WORKFLOW;
    try {
      await (await binding.get(t.id)).sendEvent({ type: doneEvent(label), payload: { exitCode: Number(q.get("code") ?? 1), stderr: body } });
    } catch {
      return new Response("unknown run", { status: 404 }); // the workflow ended or was deleted
    }
    return new Response("ok");
  }
  return new Response("bad kind", { status: 400 });
}
