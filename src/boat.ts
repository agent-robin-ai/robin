// Thin boat.dev REST client (https://docs.boat.dev/api/v1). fetch only, so it runs in Workers.

const BASE = "https://boat.dev/api/v1";
const TRIAL_TTL = 2 * 3600;
// A snapshot reference that is a kept, stopped sandbox (forked from) instead of a saved snapshot.
const KEPT = "sandbox:";

import type { ProcessStatus, Sandbox, SnapshotState } from "./sandbox";

export type CommandResult = { exitCode: number | null; stdout: string; stderr: string; timedOut: boolean };

export class Boat implements Sandbox {
  constructor(private key: string) {}

  private async call<T>(method: string, path: string, body?: unknown, headers: Record<string, string> = {}): Promise<T> {
    for (let attempt = 0; ; attempt++) {
      const res = await fetch(BASE + path, {
        method,
        headers: { Authorization: `Bearer ${this.key}`, "Content-Type": "application/json", ...headers },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      if (res.status === 429 && attempt < 3) {
        await new Promise((r) => setTimeout(r, Number(res.headers.get("Retry-After") ?? 2) * 1000));
        continue;
      }
      const json = (await res.json().catch(() => ({}))) as any;
      if (!res.ok || json.ok === false) {
        throw new Error(`boat ${method} ${path} -> ${res.status} ${json.code ?? ""} ${json.message ?? ""}`.trim());
      }
      return json as T;
    }
  }

  // `from` is a saved snapshot name. Secrets never go in `env`: forks and snapshots inherit it.
  async create(opts: { from?: string; name: string; ttlSeconds: number | null; idempotencyKey?: string }) {
    const { idempotencyKey, from, ...rest } = opts;
    const fork = from?.startsWith(KEPT);
    const body = fork ? { ttlSeconds: rest.ttlSeconds } : { type: "default", ...rest, ...(from ? { from } : {}) };
    const post = async (b: typeof body, key?: string) => {
      const headers: Record<string, string> = key ? { "Idempotency-Key": key } : {};
      if (fork) return (await this.call<{ id: string }>("POST", `/sandboxes/${from!.slice(KEPT.length)}/fork`, b, headers)).id;
      return (await this.call<{ sandbox: { id: string } }>("POST", "/sandboxes", b, headers)).sandbox.id;
    };
    try {
      return await post(body, idempotencyKey);
    } catch (e) {
      // The free trial requires auto-stop of at most 2 h; paid plans keep the requested TTL.
      if (!String(e).includes("trial_auto_stop_required")) throw e;
      return post({ ...body, ttlSeconds: TRIAL_TTL }, idempotencyKey && `${idempotencyKey}:trial`);
    }
  }

  async state(id: string): Promise<string> {
    const r = await this.call<{ sandbox: { state: string } }>("GET", `/sandboxes/${id}`);
    return r.sandbox.state;
  }

  async ready(id: string) {
    return ["ready", "idle", "running"].includes(await this.state(id));
  }

  async waitReady(id: string, timeoutMs = 5 * 60_000) {
    const end = Date.now() + timeoutMs;
    while (Date.now() < end) {
      const s = await this.state(id);
      if (s === "ready" || s === "idle" || s === "running") return;
      if (s === "error" || s === "cancelled") throw new Error(`sandbox ${id} is ${s}`);
      await new Promise((r) => setTimeout(r, 3000));
    }
    throw new Error(`sandbox ${id} not ready after ${timeoutMs}ms`);
  }

  exec(id: string, command: string, timeoutSeconds = 120): Promise<CommandResult> {
    return this.call("POST", `/sandboxes/${id}/commands`, { command, timeoutSeconds });
  }

  async start(id: string, command: string): Promise<string> {
    const r = await this.call<{ processId: number }>("POST", `/sandboxes/${id}/commands`, { command, detached: true });
    return String(r.processId);
  }

  status(id: string, processId: string, stdoutOffset: number): Promise<ProcessStatus> {
    return this.call("GET", `/sandboxes/${id}/commands/${processId}?stdoutOffset=${stdoutOffset}&stderrOffset=0`);
  }

  async kill(id: string, processId: string) {
    await this.exec(id, `kill ${Number(processId)} || true`, 10);
  }

  async writeFile(id: string, path: string, content: string): Promise<void> {
    await this.call("PUT", `/sandboxes/${id}/files`, { path, content });
  }

  async saveSnapshot(id: string, name: string): Promise<string> {
    try {
      await this.call("POST", "/saved-snapshots", { sandboxId: id, name });
      return name;
    } catch (e) {
      // The free trial has no saved snapshots; keep the stopped sandbox and fork from it instead.
      if (!String(e).includes("trial_saved_snapshots_not_allowed")) throw e;
      await this.stop(id);
      return `${KEPT}${id}`;
    }
  }

  async snapshotStatus(name: string): Promise<SnapshotState> {
    if (name.startsWith(KEPT)) {
      const st = await this.state(name.slice(KEPT.length));
      return st === "archived" ? "ready" : st === "error" || st === "cancelled" ? "failed" : "pending";
    }
    const r = await this.call<any>("GET", `/saved-snapshots/${encodeURIComponent(name)}`);
    const st = r.status ?? r.snapshot?.status ?? r.savedSnapshot?.status;
    return st === "ready" ? "ready" : st === "failed" || st === "error" ? "failed" : "pending";
  }

  async deleteSnapshot(name: string) {
    if (name.startsWith(KEPT)) return this.delete(name.slice(KEPT.length)).catch(() => {});
    await this.call("DELETE", `/saved-snapshots/${encodeURIComponent(name)}`).catch(() => {});
  }

  async stop(id: string): Promise<void> {
    await this.call("POST", `/sandboxes/${id}/stop`, {});
  }

  async resume(id: string): Promise<void> {
    await this.call("POST", `/sandboxes/${id}/resume`, {});
  }

  async delete(id: string): Promise<void> {
    await this.call("DELETE", `/sandboxes/${id}`, undefined, { "X-Ascii-Confirm-Delete": id });
  }
}

export const shq = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;
