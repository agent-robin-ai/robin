import { getAgentByName, routeAgentRequest } from "agents";
import { taskIdFor, type PeerEvent } from "./events";
import { currentUser, handleAuth, type User } from "./auth";
import { PROVIDERS, SECRET_OF, providerId, type ProviderId } from "./sandbox";
import { SECRET_KEYS, getSetting, listRepos, setSecret, setSetting, type SecretKey } from "./settings";
import { getInstallation, installationRepos } from "./github";
import { describeError, sendAlert } from "./alerts";
import { digestWindow, quote, repoBadge } from "./demo-bugs";
import { handleVmHook } from "./vmhook";
import { ORCHESTRATOR_MODELS, checkAnthropicKey, forgetOrchestratorConfig } from "./orchestrator";
import { HttpError } from "./http-error";

export { Ingress } from "./ingress";
export { TaskAgent } from "./task";
export { Sessions } from "./sessions";
export { TaskWorkflow, SnapshotWorkflow } from "./workflow";
export { ChatSdkStateAgent } from "agents/chat-sdk";

const json = (data: unknown, status = 200) => Response.json(data, { status });

async function startSnapshot(env: Env, repo: string) {
  const inst = await env.SNAPSHOT_WORKFLOW.create({ params: { repo } });
  await env.DB.prepare("UPDATE repos SET snapshot_job = ? WHERE name = ?").bind(inst.id, repo).run();
  return inst.id;
}

async function setupState(env: Env) {
  const s = (k: string) => getSetting(env, k);
  const secrets = Object.fromEntries(await Promise.all(SECRET_KEYS.map(async (k) => [k, !!(await s(k))])));
  const repos = await listRepos(env);
  const provider = await providerId(env);
  const state = {
    sandbox: { provider },
    github: { account: await s("github_account"), appSlug: env.GITHUB_APP_SLUG, configured: !!env.GITHUB_APP_ID },
    slack: { team: await s("slack_team"), configured: !!env.SLACK_CLIENT_ID },
    linear: { org: await s("linear_org"), configured: !!env.LINEAR_CLIENT_ID },
    secrets,
    alertChannels: JSON.parse((await s("alert_channels")) ?? "[]") as string[],
    repos,
    publicUrl: env.PUBLIC_URL,
    webhookUrls: { slack: `${env.PUBLIC_URL}/webhooks/slack`, linear: `${env.PUBLIC_URL}/webhooks/linear` },
    onboardedAt: await s("onboarded_at"),
    orchestrator: {
      model: (await s("orchestrator_model")) ?? "claude-sonnet-5-5",
      quick: (await s("orchestrator_quick")) === "on",
      envKey: !!env.ANTHROPIC_API_KEY,
      lastUsed: await s("orchestrator_last_used"),
    },
  };
  return {
    ...state,
    // Robin can run once it can reach code, run Claude, and hear from at least one source.
    ready: !!state.github.account && secrets.claude_token && secrets[SECRET_OF[provider]] && repos.some((r) => r.snapshot) && !!(state.slack.team || state.linear.org),
  };
}

async function api(req: Request, env: Env, url: URL, user: User, ctx: ExecutionContext): Promise<Response> {
  const path = url.pathname.replace(/^\/api/, "");
  const body = req.method === "POST" ? ((await req.json().catch(() => ({}))) as any) : null;
  const route = (method: string, pattern: RegExp) => (req.method === method ? path.match(pattern) : null);
  let m: RegExpMatchArray | null;

  if (route("GET", /^\/me$/)) return json(user);

  // Throws a test error: it goes to the Slack alert webhook, so the alert → Robin triage path can be tried.
  if (route("GET", /^\/debug\/test-error$/)) testError(user);

  // Demo endpoints for the alert flow; see src/demo-bugs.ts.
  if (route("GET", /^\/demo\/pricing$/)) return json(quote(url.searchParams.get("plan") ?? "Team", Number(url.searchParams.get("seats") ?? 5)));
  if (route("GET", /^\/demo\/digest$/)) return json(digestWindow(url.searchParams.get("since") ?? "", Number(url.searchParams.get("days") ?? 7)));
  if (route("GET", /^\/demo\/badge$/)) return json(repoBadge(url.searchParams.get("repo") ?? "agent-robin-ai/robin"));

  if (route("GET", /^\/tasks$/)) {
    const { results } = await env.DB.prepare("SELECT * FROM tasks ORDER BY updated_at DESC LIMIT 500").all();
    return json(results);
  }

  // Start a task from the console. It has no chat thread: replies show in the task log.
  if (route("POST", /^\/tasks$/)) {
    if (typeof body.text !== "string" || !body.text.trim()) throw new HttpError(400, "Describe the task.");
    const threadId = `console:${crypto.randomUUID()}`;
    // The console needs no webhook acknowledgement, so it skips the queue and goes straight to the session.
    const ev = {
      source: "console",
      kind: body.kind === "alert" ? "alert" : "mention",
      threadId,
      tenantId: "",
      channelId: "console",
      // Picked repos travel as repo= mentions, the same syntax people use in Slack and Linear.
      text: [body.text, ...(Array.isArray(body.repos) ? body.repos : body.repo ? [body.repo] : []).filter((r: unknown) => typeof r === "string" && /^[\w.-]+\/[\w.-]+$/.test(r)).map((r: string) => `repo=${r}`)].join("\n\n"),
      author: user.name,
      at: new Date().toISOString(),
    } satisfies PeerEvent;
    ctx.waitUntil((await getAgentByName(env.TaskAgent, taskIdFor(ev))).startEvent(ev));
    return json({ taskId: body.kind === "alert" ? null : `thread:${threadId}` });
  }

  if ((m = route("DELETE", /^\/tasks\/(.+)$/))) {
    const id = decodeURIComponent(m[1]);
    // Only delete sessions that exist; getAgentByName would otherwise create an empty one.
    if (!(await env.DB.prepare("SELECT 1 FROM tasks WHERE id = ?").bind(id).first())) throw new HttpError(404, "Session not found.");
    // remove() ends with destroy(), which aborts the object; the abort can beat the RPC reply after the data is gone.
    await (await getAgentByName(env.TaskAgent, id)).remove().catch((e: unknown) => {
      if (!String(e).includes("destroyed")) throw e;
    });
    return json({ ok: true });
  }

  // Dev only: a finished demo session with a conversation and a two-repo diff.
  if (route("POST", /^\/dev\/seed$/)) {
    if (env.DEV_MODE !== "true") throw new HttpError(404, "Not found");
    const id = `demo:${crypto.randomUUID().slice(0, 8)}`;
    await (await getAgentByName(env.TaskAgent, id)).seedDemo();
    return json({ id, url: `${env.PUBLIC_URL}/s/${encodeURIComponent(id)}` });
  }

  if (route("GET", /^\/setup$/)) return json(await setupState(env));

  if (route("POST", /^\/setup\/complete$/)) {
    await setSetting(env, "onboarded_at", new Date().toISOString());
    return json({ ok: true });
  }

  if (route("POST", /^\/setup\/secret$/)) {
    if (!SECRET_KEYS.includes(body.key) || typeof body.value !== "string" || !body.value.trim()) throw new HttpError(400, "Enter a value.");
    if (body.key === "anthropic_api_key") {
      const problem = await checkAnthropicKey(body.value.trim());
      if (problem) throw new HttpError(400, problem);
    }
    await setSecret(env, body.key as SecretKey, body.value.trim());
    if (body.key === "anthropic_api_key") forgetOrchestratorConfig();
    return json({ ok: true });
  }

  if (route("POST", /^\/setup\/orchestrator$/)) {
    if (body.model !== undefined) {
      if (!ORCHESTRATOR_MODELS.includes(body.model)) throw new HttpError(400, "Pick Sonnet 5.5 or Haiku 5.5.");
      await setSetting(env, "orchestrator_model", body.model);
    }
    if (body.quick !== undefined) await setSetting(env, "orchestrator_quick", body.quick ? "on" : "off");
    forgetOrchestratorConfig();
    return json({ ok: true });
  }

  if (route("POST", /^\/setup\/sandbox$/)) {
    if (!PROVIDERS.includes(body.provider)) throw new HttpError(400, "Pick boat.dev or Daytona.");
    if (body.provider !== (await providerId(env))) {
      await setSetting(env, "sandbox_provider", body.provider as ProviderId);
      // Snapshots belong to one provider; tasks need a new one from the new provider.
      await env.DB.prepare("UPDATE repos SET snapshot = NULL, snapshot_at = NULL").run();
    }
    return json({ ok: true });
  }

  if (route("POST", /^\/setup\/alert-channels$/)) {
    const channels = (body.channels as unknown[]).filter((c): c is string => typeof c === "string" && /^[A-Z0-9]+$/.test(c));
    await setSetting(env, "alert_channels", JSON.stringify(channels));
    return json({ ok: true });
  }

  if (route("GET", /^\/github\/repos$/)) return json(await installationRepos(env));

  if (route("GET", /^\/slack\/channels$/)) {
    const team = await getSetting(env, "slack_team");
    if (!team) throw new HttpError(400, "Connect Slack first.");
    return json(await (await getAgentByName(env.Ingress, "main")).slackChannels(team));
  }

  if (route("GET", /^\/linear\/teams$/)) {
    const org = await getSetting(env, "linear_org");
    if (!org) throw new HttpError(400, "Connect Linear first.");
    return json(await (await getAgentByName(env.Ingress, "main")).linearTeams(org));
  }

  if (route("POST", /^\/repos$/)) {
    if (!/^[\w.-]+\/[\w.-]+$/.test(body.name ?? "")) throw new HttpError(400, "Use the form owner/repo.");
    const ghRepo = (await installationRepos(env)).find((r) => r.name === body.name);
    if (!ghRepo) {
      throw new HttpError(400, `The Robin GitHub App cannot access ${body.name}. Add the repo to the app installation first.`);
    }
    await env.DB.prepare(
      `INSERT INTO repos (name, base_branch, setup_command, slack_channels, linear_teams) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(name) DO UPDATE SET base_branch = excluded.base_branch, setup_command = excluded.setup_command,
         slack_channels = excluded.slack_channels, linear_teams = excluded.linear_teams`,
    )
      .bind(body.name, body.base_branch || ghRepo.defaultBranch, body.setup_command ?? "", JSON.stringify(body.slack_channels ?? []), JSON.stringify(body.linear_teams ?? []))
      .run();
    return json({ ok: true });
  }

  if ((m = route("POST", /^\/repos\/(.+)\/snapshot$/))) return json({ id: await startSnapshot(env, decodeURIComponent(m[1])) });

  if ((m = route("GET", /^\/repos\/(.+)\/snapshot$/))) {
    const r = await env.DB.prepare("SELECT snapshot_job FROM repos WHERE name = ?").bind(decodeURIComponent(m[1])).first<{ snapshot_job: string | null }>();
    if (!r?.snapshot_job) return json({ status: "none" });
    const st = await (await env.SNAPSHOT_WORKFLOW.get(r.snapshot_job)).status();
    return json({ status: st.status, error: st.error?.message ?? null });
  }

  if ((m = route("DELETE", /^\/repos\/(.+)$/))) {
    await env.DB.prepare("DELETE FROM repos WHERE name = ?").bind(decodeURIComponent(m[1])).run();
    return json({ ok: true });
  }

  throw new HttpError(404, "Not found");
}

const handler = {
  async fetch(req, env, ctx): Promise<Response> {
    const url = new URL(req.url);
    const p = url.pathname;

    // Slack and Linear sign their webhooks; the adapters verify them.
    if (p.startsWith("/webhooks/")) return (await getAgentByName(env.Ingress, "main")).fetch(req);
    // The VM signs each push with its run's token (see vmhook.ts), so this route needs no user.
    if (p === "/hooks/vm" && req.method === "POST") return handleVmHook(req, env);

    // JSON-only POSTs: a cross-site HTML form cannot send application/json without a CORS preflight.
    if (req.method !== "GET" && req.method !== "HEAD" && (p.startsWith("/api/") || p.startsWith("/auth/")) && !req.headers.get("Content-Type")?.includes("application/json") && req.method !== "DELETE") {
      return json({ error: "Send JSON." }, 415);
    }
    if (p.startsWith("/auth/")) return (await handleAuth(req, env)) ?? json({ error: "Not found" }, 404);

    const user = await currentUser(req, env);
    if (!user) {
      return p.startsWith("/api/") ? json({ error: "Sign in to continue." }, 401) : Response.redirect(`${url.origin}/login`, 302);
    }

    if (p === "/oauth/github/start") {
      return Response.redirect(`https://github.com/apps/${env.GITHUB_APP_SLUG}/installations/new`, 302);
    }
    if (p === "/oauth/github/callback") {
      // GitHub sends the admin back here with installation_id; confirm it belongs to this app before storing it.
      const id = url.searchParams.get("installation_id");
      if (!id || !/^\d+$/.test(id)) return new Response("Missing installation_id", { status: 400 });
      const inst = await getInstallation(env, id);
      await setSetting(env, "github_installation_id", String(inst.id));
      await setSetting(env, "github_account", inst.account.login);
      return Response.redirect(`${env.PUBLIC_URL}/onboarding?connected=github`, 302);
    }
    if (p.startsWith("/oauth/")) return (await getAgentByName(env.Ingress, "main")).fetch(req);

    if (p.startsWith("/api/")) {
      try {
        return await api(req, env, url, user, ctx);
      } catch (err) {
        if (err instanceof HttpError) return json({ error: err.message }, err.status);
        console.error("api error", p, err);
        ctx.waitUntil(sendAlert(env, `Robin API error: ${req.method} ${p}`, describeError(err)));
        return json({ error: err instanceof Error ? err.message : String(err) }, 500);
      }
    }
    // Only TaskAgent and the session list are reachable from the browser; Ingress holds installation tokens.
    if (p.startsWith("/agents/task-agent/") || p === "/agents/sessions/main") {
      // TaskAgent reads the author of console messages from this header; overwrite whatever the client sent.
      const authed = new Request(req);
      authed.headers.set("x-robin-user", user.name);
      return (await routeAgentRequest(authed, env)) ?? new Response("Not found", { status: 404 });
    }
    return new Response("Not found", { status: 404 });
  },

  async queue(batch, env) {
    for (const msg of batch.messages) {
      const ev = msg.body as PeerEvent;
      try {
        const mapped = ev.taskId
          ? null
          : await env.DB.prepare("SELECT task_id FROM threads WHERE thread_id = ?").bind(ev.threadId).first<{ task_id: string }>();
        const task = await getAgentByName(env.TaskAgent, mapped?.task_id ?? taskIdFor(ev));
        await task.handleEvent(ev);
        msg.ack();
      } catch (err) {
        console.error("event failed", ev.threadId, err);
        msg.retry({ delaySeconds: 10 * (msg.attempts + 1) });
      }
    }
  },

  async scheduled(_ctrl, env) {
    for (const repo of await listRepos(env)) await startSnapshot(env, repo.name);
  },
} satisfies ExportedHandler<Env, PeerEvent>;

export default handler;

function testError(user: User): never {
  throw new Error(`Test error from Robin: GET /api/debug/test-error, requested by ${user.name}`);
}
