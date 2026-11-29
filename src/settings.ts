// Onboarding settings in D1. Tokens are encrypted with ENCRYPTION_KEY (32 bytes, base64).

export const SECRET_KEYS = ["claude_token", "boat_api_key", "daytona_api_key", "anthropic_api_key"] as const;
export type SecretKey = (typeof SECRET_KEYS)[number];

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

async function key(env: Env) {
  const raw = Uint8Array.from(atob(env.ENCRYPTION_KEY), (c) => c.charCodeAt(0));
  return crypto.subtle.importKey("raw", raw, "AES-GCM", false, ["encrypt", "decrypt"]);
}

const b64 = (b: ArrayBuffer | Uint8Array) => btoa(String.fromCharCode(...new Uint8Array(b)));

export async function setSecret(env: Env, name: SecretKey, value: string) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, await key(env), new TextEncoder().encode(value));
  await setSetting(env, name, `${b64(iv)}.${b64(ct)}`);
}

export async function getSecret(env: Env, name: SecretKey): Promise<string> {
  const stored = await getSetting(env, name);
  if (!stored) throw new Error(`Robin is not set up: ${name} is missing. Add it on the Setup page.`);
  const [iv, ct] = stored.split(".").map((s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0)));
  return new TextDecoder().decode(await crypto.subtle.decrypt({ name: "AES-GCM", iv }, await key(env), ct));
}

export async function getSetting(env: Env, k: string): Promise<string | null> {
  const r = await env.DB.prepare("SELECT value FROM settings WHERE key = ?").bind(k).first<{ value: string }>();
  return r?.value ?? null;
}

export async function setSetting(env: Env, k: string, v: string) {
  await env.DB.prepare("INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value")
    .bind(k, v)
    .run();
}

export async function alertChannels(env: Env): Promise<string[]> {
  return JSON.parse((await getSetting(env, "alert_channels")) ?? "[]");
}

export async function listRepos(env: Env): Promise<Repo[]> {
  const { results } = await env.DB.prepare("SELECT * FROM repos ORDER BY name").all<any>();
  return results.map((r) => ({ ...r, slack_channels: JSON.parse(r.slack_channels), linear_teams: JSON.parse(r.linear_teams) }));
}

// Every "repo=owner/name" in the text counts; otherwise all repos mapped to the channel or team; otherwise the only repo.
export async function pickRepos(env: Env, channelId: string, text: string): Promise<{ repos: Repo[]; unknown: string[] }> {
  const all = await listRepos(env);
  const named = [...new Set(repoMentions(text))];
  if (named.length) {
    const repos = named.map((n) => all.find((r) => r.name.toLowerCase() === n)).filter((r): r is Repo => !!r);
    return { repos, unknown: named.filter((n) => !repos.some((r) => r.name.toLowerCase() === n)) };
  }
  const mapped = all.filter((r) => r.slack_channels.includes(channelId) || r.linear_teams.includes(channelId));
  return { repos: mapped.length ? mapped : all.length === 1 ? all : [], unknown: [] };
}

export const repoMentions = (text: string) => [...text.matchAll(/\brepo[=:]\s*([\w.-]+\/[\w.-]+)/gi)].map((m) => m[1].toLowerCase());

// Folder of a repo inside the VM: ~/work/<name>.
export const repoDir = (name: string) => `~/work/${name.split("/")[1]}`;
