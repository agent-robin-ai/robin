// The VM providers Robin can run tasks in. Both expose the same small surface that the workflows use.
import { Boat, shq, type CommandResult } from "./boat";
import { getSecret, getSetting } from "./settings";

export type ProviderId = "boat" | "daytona";
export const PROVIDERS: ProviderId[] = ["boat", "daytona"];

export type ProcessStatus = { running: boolean; exitCode: number | null; stdout: string; stderr: string };
export type SnapshotState = "ready" | "failed" | "pending";

export interface Sandbox {
  create(opts: { from?: string; name: string; ttlSeconds: number | null; idempotencyKey?: string }): Promise<string>;
  ready(id: string): Promise<boolean>;
  waitReady(id: string): Promise<void>;
  exec(id: string, command: string, timeoutSeconds?: number): Promise<CommandResult>;
  // Long commands run in the background; `status` returns stdout from a byte offset.
  start(id: string, command: string): Promise<string>;
  status(id: string, handle: string, stdoutOffset: number): Promise<ProcessStatus>;
  kill(id: string, handle: string): Promise<void>;
  // `path` is relative to the home directory.
  writeFile(id: string, path: string, content: string): Promise<void>;
  // Returns the reference to store and to pass as `from`; usually the name.
  saveSnapshot(id: string, name: string): Promise<string>;
  snapshotStatus(ref: string): Promise<SnapshotState>;
  deleteSnapshot(ref: string): Promise<void>;
  stop(id: string): Promise<void>;
  resume(id: string): Promise<void>;
  delete(id: string): Promise<void>;
}

export const SECRET_OF = { boat: "boat_api_key", daytona: "daytona_api_key" } as const;

export async function providerId(env: Env): Promise<ProviderId> {
  return (await getSetting(env, "sandbox_provider")) === "daytona" ? "daytona" : "boat";
}

// Cached for a minute: a workflow runs this again after every sleep, and each D1 read is a subrequest.
let cached: { until: number; box: Promise<Sandbox> } | null = null;

export function sandboxFor(env: Env): Promise<Sandbox> {
  if (cached && cached.until > Date.now()) return cached.box;
  const box = (async () => {
    const id = await providerId(env);
    const key = await getSecret(env, SECRET_OF[id]);
    return id === "daytona" ? new Daytona(key) : new Boat(key);
  })();
  cached = { until: Date.now() + 60_000, box };
  box.catch(() => (cached = null));
  return box;
}

// ---------------- Daytona (https://www.daytona.io/docs) ----------------

const DAYTONA = "https://app.daytona.io/api";
const DAYTONA_REGIONS = ["us", "eu"];
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export class Daytona implements Sandbox {
  private toolbox = new Map<string, string>();
  private home = new Map<string, string>();
  constructor(private key: string) {}

  private async call<T>(method: string, url: string, body?: unknown): Promise<T> {
    const res = await fetch(url.startsWith("http") ? url : DAYTONA + url, {
      method,
      headers: { Authorization: `Bearer ${this.key}`, ...(body instanceof FormData || body === undefined ? {} : { "Content-Type": "application/json" }) },
      body: body instanceof FormData ? body : body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    if (!res.ok) {
      const msg = (() => { try { return JSON.parse(text).message; } catch { return text.slice(0, 300); } })();
      throw new Error(`daytona ${method} ${url.replace(/^https:\/\/[^/]+/, "")} -> ${res.status} ${msg ?? ""}`.trim());
    }
    try { return JSON.parse(text) as T; } catch { return text as T; }
  }

  private async tb(id: string, path: string) {
    let base = this.toolbox.get(id);
    if (!base) {
      const r = await this.call<{ url: string }>("GET", `/sandbox/${id}/toolbox-proxy-url`);
      base = `${r.url.replace(/\/+$/, "")}/${encodeURIComponent(id)}`;
      this.toolbox.set(id, base);
    }
    return base + path;
  }

  async create(opts: { from?: string; name: string; ttlSeconds: number | null; idempotencyKey?: string }) {
    // Daytona has no idempotency key; a unique name makes a retried step find the same sandbox.
    const name = opts.idempotencyKey ? `${opts.name}-${opts.idempotencyKey.replace(/[^a-z0-9]/gi, "").slice(-8)}` : opts.name;
    const body = {
      name,
      // Sizes come from the snapshot. Only VM sandboxes run Docker and can be saved as a snapshot.
      snapshot: opts.from ?? "daytona-vm-large",
      // Daytona counts inactivity in minutes; 0 turns auto-stop off.
      autoStopInterval: opts.ttlSeconds ? Math.ceil(opts.ttlSeconds / 60) : 0,
      labels: { app: "robin" },
    };
    // A snapshot lives in some regions only; try the default region first, then each shared region.
    let last: unknown;
    for (const target of [undefined, ...DAYTONA_REGIONS]) {
      try {
        return (await this.call<{ id: string }>("POST", "/sandbox", target ? { ...body, target } : body)).id;
      } catch (e) {
        if (/409|already exists/i.test(String(e))) return (await this.call<{ id: string }>("GET", `/sandbox/${encodeURIComponent(name)}`)).id;
        if (!/not available in region/i.test(String(e))) throw e;
        last = e;
      }
    }
    throw last;
  }

  private async state(id: string) {
    return (await this.call<{ state: string; errorReason?: string }>("GET", `/sandbox/${id}`));
  }

  async ready(id: string) {
    return (await this.state(id)).state === "started";
  }

  async waitReady(id: string, timeoutMs = 5 * 60_000) {
    const end = Date.now() + timeoutMs;
    while (Date.now() < end) {
      const s = await this.state(id);
      if (s.state === "started") return;
      if (["error", "build_failed", "destroyed"].includes(s.state)) throw new Error(`sandbox ${id} is ${s.state}${s.errorReason ? `: ${s.errorReason}` : ""}`);
      await sleep(3000);
    }
    throw new Error(`sandbox ${id} not ready after ${timeoutMs}ms`);
  }

  async exec(id: string, command: string, timeoutSeconds = 120): Promise<CommandResult> {
    // The default shell is zsh; Robin's commands are written for bash.
    const r = await this.call<{ exitCode?: number; result: string }>("POST", await this.tb(id, "/process/execute"), {
      command: `bash -c ${shq(command)}`,
      timeout: timeoutSeconds,
    });
    // Daytona returns one output stream, so stderr repeats it for error messages.
    return { exitCode: r.exitCode ?? 0, stdout: r.result ?? "", stderr: r.result ?? "", timedOut: false };
  }

  async start(id: string, command: string) {
    const h = crypto.randomUUID().slice(0, 8);
    const f = `~/.robin/proc/${h}`;
    // setsid gives the job its own process group, so kill stops Claude and its children too.
    const job = `(${command}) > ${f}.out 2> ${f}.err; echo $? > ${f}.exit`;
    const r = await this.exec(id, `mkdir -p ~/.robin/proc && setsid nohup bash -c ${shq(job)} > /dev/null 2>&1 < /dev/null & echo $! > ${f}.pid`, 30);
    if (r.exitCode !== 0) throw new Error(`could not start the command: ${r.stdout.slice(-500)}`);
    return h;
  }

  async status(id: string, h: string, stdoutOffset: number): Promise<ProcessStatus> {
    const f = `~/.robin/proc/${h}`;
    // Read the exit file first: it appears only after the output is complete.
    const r = await this.exec(id, `if [ -f ${f}.exit ]; then echo "E:$(cat ${f}.exit)"; else echo R; fi; tail -c +${stdoutOffset + 1} ${f}.out 2>/dev/null`, 60);
    const nl = r.stdout.indexOf("\n");
    const head = nl < 0 ? r.stdout : r.stdout.slice(0, nl);
    const stdout = nl < 0 ? "" : r.stdout.slice(nl + 1);
    if (!head.startsWith("E:")) return { running: true, exitCode: null, stdout, stderr: "" };
    const err = await this.exec(id, `tail -c 2000 ${f}.err 2>/dev/null`, 30);
    return { running: false, exitCode: Number(head.slice(2)), stdout, stderr: err.stdout };
  }

  async kill(id: string, h: string) {
    await this.exec(id, `kill -- -$(cat ~/.robin/proc/${h}.pid) 2>/dev/null || true`, 10);
  }

  async writeFile(id: string, path: string, content: string) {
    let home = this.home.get(id);
    if (!home) {
      home = (await this.exec(id, 'printf %s "$HOME"', 10)).stdout.trim() || "/home/daytona";
      this.home.set(id, home);
    }
    const dest = `${home}/${path}`;
    await this.exec(id, `mkdir -p ${shq(dest.slice(0, dest.lastIndexOf("/")))}`, 10);
    const form = new FormData();
    form.append("files[0].path", dest);
    form.append("files[0].file", new Blob([content]), dest);
    await this.call("POST", await this.tb(id, "/files/bulk-upload"), form);
  }

  async saveSnapshot(id: string, name: string) {
    // Container sandboxes can be captured while running, but VM ones must be stopped; stopping works for both.
    await this.stop(id);
    for (let i = 0; i < 60 && (await this.state(id)).state !== "stopped"; i++) await sleep(3000);
    await this.call("POST", `/sandbox/${id}/snapshot`, { name });
    return name;
  }

  async snapshotStatus(name: string): Promise<SnapshotState> {
    const r = await this.call<{ state: string }>("GET", `/snapshots/${encodeURIComponent(name)}`).catch(() => ({ state: "pending" }));
    if (r.state === "active") return "ready";
    return r.state === "error" || r.state === "build_failed" ? "failed" : "pending";
  }

  async deleteSnapshot(name: string) {
    const r = await this.call<{ id: string }>("GET", `/snapshots/${encodeURIComponent(name)}`).catch(() => null);
    if (r) await this.call("DELETE", `/snapshots/${r.id}`).catch(() => {});
  }

  async stop(id: string) {
    await this.call("POST", `/sandbox/${id}/stop`);
  }

  async resume(id: string) {
    await this.call("POST", `/sandbox/${id}/start`);
  }

  async delete(id: string) {
    await this.call("DELETE", `/sandbox/${id}`);
  }
}
