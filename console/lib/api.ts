import { useCallback, useEffect, useRef, useState } from "react";
import type { Status, TaskState } from "../../src/task";

export type { Status, TaskState };

export type User = { email: string; name: string };

export type TaskRow = {
  id: string;
  title: string;
  source: "slack" | "linear" | "console";
  kind: string;
  status: Status;
  repo: string | null;
  pr_url: string | null;
  created_at: string;
  updated_at: string;
};

export type Repo = {
  name: string;
  base_branch: string;
  setup_command: string;
  slack_channels: string[];
  linear_teams: string[];
  snapshot: string | null;
  snapshot_at: string | null;
  snapshot_job: string | null;
};

export type SetupState = {
  github: { account: string | null; appSlug: string; configured: boolean };
  slack: { team: string | null; configured: boolean };
  linear: { org: string | null; configured: boolean };
  sandbox: { provider: "boat" | "daytona" };
  secrets: { claude_token: boolean; boat_api_key: boolean; daytona_api_key: boolean; anthropic_api_key: boolean };
  orchestrator: { model: "claude-sonnet-5-5" | "claude-haiku-5-5"; quick: boolean; envKey: boolean; lastUsed: string | null };
  alertChannels: string[];
  repos: Repo[];
  publicUrl: string;
  webhookUrls: { slack: string; linear: string };
  onboardedAt: string | null;
  ready: boolean;
};

export class ApiError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

export async function api<T>(path: string, init?: { method?: string; body?: unknown }): Promise<T> {
  const r = await fetch(`/api${path}`, {
    method: init?.method ?? (init?.body ? "POST" : "GET"),
    headers: init?.body ? { "Content-Type": "application/json" } : undefined,
    body: init?.body ? JSON.stringify(init.body) : undefined,
  });
  const text = await r.text();
  let data: any = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    // A non-JSON body is an error page from the platform.
  }
  if (!r.ok) throw new ApiError(r.status, data?.error ?? (text.slice(0, 200) || r.statusText));
  return data as T;
}

// Fetch with optional polling. `reload` refetches now; errors are kept so pages can show them.
export function useApi<T>(path: string | null, pollMs?: number) {
  const [data, setData] = useState<T>();
  const [error, setError] = useState<ApiError | null>(null);
  const alive = useRef(true);
  const reload = useCallback(async () => {
    if (!path) return;
    try {
      const d = await api<T>(path);
      if (alive.current) {
        setData(d);
        setError(null);
      }
    } catch (e) {
      if (alive.current) setError(e instanceof ApiError ? e : new ApiError(0, String(e)));
    }
  }, [path]);
  useEffect(() => {
    alive.current = true;
    reload();
    const t = pollMs ? setInterval(reload, pollMs) : undefined;
    return () => {
      alive.current = false;
      clearInterval(t);
    };
  }, [reload, pollMs]);
  return { data, error, reload, loading: !data && !error };
}
