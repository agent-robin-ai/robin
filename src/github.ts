// GitHub App auth: app JWT -> short-lived installation token scoped to one repo.
import { signRs256Jwt } from "./pem";
import { getSetting } from "./settings";

const API = "https://api.github.com";

async function gh<T>(path: string, auth: string, init: RequestInit = {}): Promise<T> {
  const res = await fetch(API + path, {
    ...init,
    headers: {
      Authorization: auth,
      Accept: "application/vnd.github+json",
      "X-GitHub-Api-Version": "2022-11-28",
      "User-Agent": "robin-agent",
      ...(init.body ? { "Content-Type": "application/json" } : {}),
    },
  });
  if (!res.ok) throw new Error(`GitHub ${init.method ?? "GET"} ${path} -> ${res.status} ${(await res.text()).slice(0, 300)}`);
  return (await res.json()) as T;
}

async function appAuth(env: Env) {
  const now = Math.floor(Date.now() / 1000);
  // iat 60 s in the past absorbs clock drift, as GitHub recommends.
  return `Bearer ${await signRs256Jwt(env.GITHUB_APP_PRIVATE_KEY, { iss: env.GITHUB_APP_ID, iat: now - 60, exp: now + 540 })}`;
}

export async function installationId(env: Env): Promise<string> {
  const id = await getSetting(env, "github_installation_id");
  if (!id) throw new Error("Robin is not set up: install the GitHub App on the Setup page.");
  return id;
}

// Confirms the installation belongs to this app before Robin stores it.
export async function getInstallation(env: Env, id: string) {
  return gh<{ id: number; account: { login: string } }>(`/app/installations/${id}`, await appAuth(env));
}

export async function repoToken(env: Env, repo: string): Promise<string> {
  const id = await installationId(env);
  const r = await gh<{ token: string }>(`/app/installations/${id}/access_tokens`, await appAuth(env), {
    method: "POST",
    body: JSON.stringify({
      repositories: [repo.split("/")[1]],
      permissions: { contents: "write", pull_requests: "write", metadata: "read" },
    }),
  });
  return r.token;
}

// Read-only tokens for the orchestrator's code lookups, cached until shortly before they expire (1 h).
const readTokens = new Map<string, { token: string; until: number }>();

async function readToken(env: Env, repo: string) {
  const hit = readTokens.get(repo);
  if (hit && hit.until > Date.now()) return hit.token;
  const r = await gh<{ token: string }>(`/app/installations/${await installationId(env)}/access_tokens`, await appAuth(env), {
    method: "POST",
    body: JSON.stringify({ repositories: [repo.split("/")[1]], permissions: { contents: "read", metadata: "read" } }),
  });
  readTokens.set(repo, { token: r.token, until: Date.now() + 50 * 60_000 });
  return r.token;
}

export async function ghRead(env: Env, repo: string, path: string, accept = "application/vnd.github+json"): Promise<Response> {
  const res = await fetch(API + path, {
    headers: { Authorization: `token ${await readToken(env, repo)}`, Accept: accept, "X-GitHub-Api-Version": "2022-11-28", "User-Agent": "robin-agent" },
  });
  if (!res.ok) throw new Error(`GitHub GET ${path} -> ${res.status} ${(await res.text()).slice(0, 300)}`);
  return res;
}

// The GitHub App's bot user, so commits show as robinai-agent[bot] and never link to a stranger's account.
export async function botIdentity(env: Env, repo: string): Promise<{ name: string; email: string }> {
  const name = `${env.GITHUB_APP_SLUG}[bot]`;
  const user = (await (await ghRead(env, repo, `/users/${encodeURIComponent(name)}`)).json()) as { id: number };
  return { name, email: `${user.id}+${name}@users.noreply.github.com` };
}

export async function installationRepos(env: Env): Promise<{ name: string; defaultBranch: string }[]> {
  const id = await installationId(env);
  const { token } = await gh<{ token: string }>(`/app/installations/${id}/access_tokens`, await appAuth(env), { method: "POST" });
  const out: { name: string; defaultBranch: string }[] = [];
  for (let page = 1; page <= 10; page++) {
    const r = await gh<{ repositories: { full_name: string; default_branch: string }[] }>(`/installation/repositories?per_page=100&page=${page}`, `token ${token}`);
    out.push(...r.repositories.map((x) => ({ name: x.full_name, defaultBranch: x.default_branch })));
    if (r.repositories.length < 100) break;
  }
  return out;
}

export async function openPr(env: Env, repo: string, o: { head: string; base: string; title: string; body: string }) {
  const token = await repoToken(env, repo);
  const auth = `token ${token}`;
  // Idempotent: a retried workflow step must not fail on "PR already exists".
  const [owner] = repo.split("/");
  const open = await gh<{ html_url: string }[]>(`/repos/${repo}/pulls?head=${owner}:${encodeURIComponent(o.head)}&state=open`, auth);
  if (open[0]) return open[0].html_url;
  const pr = await gh<{ html_url: string }>(`/repos/${repo}/pulls`, auth, { method: "POST", body: JSON.stringify(o) });
  return pr.html_url;
}

const RELATED = "<!-- robin:related -->";

// Each PR of a multi-repo change lists the others, so reviewers see the whole change.
export async function linkPrs(env: Env, prs: Record<string, string>) {
  for (const [repo, url] of Object.entries(prs)) {
    const auth = `token ${await repoToken(env, repo)}`;
    const number = url.split("/").pop();
    const pr = await gh<{ body: string | null }>(`/repos/${repo}/pulls/${number}`, auth);
    const others = Object.entries(prs).filter(([r]) => r !== repo).map(([r, u]) => `- ${r}: ${u}`).join("\n");
    const body = `${(pr.body ?? "").split(RELATED)[0].trimEnd()}\n\n${RELATED}\n**Related pull requests** (one change across repos):\n${others}\n`;
    await gh(`/repos/${repo}/pulls/${number}`, auth, { method: "PATCH", body: JSON.stringify({ body }) });
  }
}
