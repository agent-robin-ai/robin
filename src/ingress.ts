import { Agent } from "agents";
import { createChatSdkState } from "agents/chat-sdk";
import { Chat, Card, CardText, Actions, Button, LinkButton, type Message, type Thread } from "chat";
import type { CardSpec } from "./cards";
import { createSlackAdapter, type SlackAdapter } from "@chat-adapter/slack";
import { createLinearAdapter, type LinearAdapter } from "@chat-adapter/linear";
import { slackAlertText, type PeerEvent, type Source } from "./events";
import { alertChannels } from "./settings";

const SLACK_SCOPES = [
  "app_mentions:read", "channels:history", "groups:history", "im:history", "channels:read",
  "groups:read", "chat:write", "reactions:write", "users:read", "assistant:write",
].join(",");
const LINEAR_SCOPES = "read,write,comments:create,app:mentionable,app:assignable";

export type Button = { id: "peer_fix" | "peer_self"; label: string; value: string };

// One instance ("main") owns the Chat SDK. It only verifies, acknowledges, and enqueues.
// ponytail: single ingress DO; shard by source if webhook volume outgrows one instance.
export class Ingress extends Agent<Env> {
  private chat!: Chat<{ slack: SlackAdapter; linear: LinearAdapter }>;
  private sources = new Set<string>();

  onStart() {
    const env = this.env;
    // Only sources with secrets get an adapter: an adapter without its secrets throws and would take the other source down.
    const adapters: Partial<{ slack: SlackAdapter; linear: LinearAdapter }> = {};
    if (env.SLACK_SIGNING_SECRET && env.SLACK_CLIENT_ID && env.SLACK_CLIENT_SECRET) {
      adapters.slack = createSlackAdapter({
        signingSecret: env.SLACK_SIGNING_SECRET,
        clientId: env.SLACK_CLIENT_ID,
        clientSecret: env.SLACK_CLIENT_SECRET,
        encryptionKey: env.ENCRYPTION_KEY,
      });
    }
    if (env.LINEAR_CLIENT_ID && env.LINEAR_CLIENT_SECRET && env.LINEAR_WEBHOOK_SECRET) {
      adapters.linear = createLinearAdapter({
        clientId: env.LINEAR_CLIENT_ID,
        clientSecret: env.LINEAR_CLIENT_SECRET,
        webhookSecret: env.LINEAR_WEBHOOK_SECRET,
        encryptionKey: env.ENCRYPTION_KEY,
        mode: "agent-sessions",
        userName: "robin",
      });
    }
    this.sources = new Set(Object.keys(adapters));
    this.chat = new Chat({
      userName: "robin",
      state: createChatSdkState(),
      adapters: adapters as { slack: SlackAdapter; linear: LinearAdapter },
    });

    // Linear wants an activity in < 10 s, so post a thought before enqueueing.
    this.chat.onNewMention(async (thread, msg) => {
      await thread.startTyping("Looking at this…").catch(() => {});
      await thread.subscribe();
      await this.enqueue(thread, msg, "mention");
    });
    this.chat.onSubscribedMessage((thread, msg) => this.enqueue(thread, msg, "reply"));

    // Alert bots (Sentry, Datadog, PagerDuty) post top-level messages in alert channels.
    this.chat.onNewMessage(async (thread, msg) => {
      const raw = msg.raw as any;
      if (thread.adapter.name !== "slack" || (raw.thread_ts && raw.thread_ts !== raw.ts)) return;
      if (!(await alertChannels(this.env)).includes(raw.channel)) return;
      await thread.subscribe();
      await this.enqueue(thread, msg, "alert");
    });

    this.chat.onAction(["peer_fix", "peer_self"], async (e) => {
      await this.env.EVENTS.send({
        source: e.adapter.name as Source,
        kind: "action",
        actionId: e.actionId,
        taskId: e.value,
        threadId: e.threadId,
        tenantId: (e.raw as any)?.team?.id ?? "",
        channelId: "",
        text: "",
        author: e.user.fullName || e.user.userName,
        at: new Date().toISOString(),
      } satisfies PeerEvent);
    });
  }

  private async enqueue(thread: Thread, msg: Message, kind: PeerEvent["kind"]) {
    const raw = msg.raw as any;
    const source = thread.adapter.name as Source;
    let tenantId: string, channelId: string, text = msg.text;
    if (source === "slack") {
      tenantId = raw.team ?? raw.team_id ?? "";
      channelId = raw.channel;
      // Alert bots (Sentry, Datadog) put the details in attachments and blocks, with a short fallback text.
      if (kind === "alert") text = slackAlertText(raw, text);
    } else {
      tenantId = raw.organizationId;
      const linear = this.chat.getAdapter("linear");
      const issue = await linear.client.issue(raw.comment.issueId);
      channelId = (await issue.team)?.key ?? "";
      if (kind === "mention") text = `${issue.identifier}: ${issue.title}\n\n${issue.description ?? ""}\n\n${raw.agentSessionPromptContext ?? text}`;
    }
    await this.env.EVENTS.send({
      source, kind, threadId: thread.id, tenantId, channelId, text,
      author: msg.author.fullName || msg.author.userName,
      at: new Date().toISOString(),
    } satisfies PeerEvent);
  }

  async onRequest(request: Request): Promise<Response> {
    await this.chat.initialize();
    const url = new URL(request.url);
    const waitUntil = (p: Promise<unknown>) => this.ctx.waitUntil(p);
    const redirect = (to: string) => Response.redirect(to, 302);
    const cb = (s: Source) => `${this.env.PUBLIC_URL}/oauth/${s}/callback`;
    const source = url.pathname.match(/^\/(?:webhooks|oauth)\/(slack|linear)\b/)?.[1];
    if (source && !this.sources.has(source)) {
      return new Response(`${source[0].toUpperCase()}${source.slice(1)} is not configured: set its secrets with wrangler secret put.`, { status: 404 });
    }

    switch (url.pathname) {
      case "/webhooks/slack":
        return this.chat.webhooks.slack(request, { waitUntil });
      case "/webhooks/linear":
        return this.chat.webhooks.linear(request, { waitUntil });
      case "/oauth/slack/start":
        return redirect(
          `https://slack.com/oauth/v2/authorize?client_id=${this.env.SLACK_CLIENT_ID}&scope=${SLACK_SCOPES}&redirect_uri=${encodeURIComponent(cb("slack"))}`,
        );
      case "/oauth/linear/start":
        return redirect(
          `https://linear.app/oauth/authorize?client_id=${this.env.LINEAR_CLIENT_ID}&redirect_uri=${encodeURIComponent(cb("linear"))}&response_type=code&scope=${LINEAR_SCOPES}&actor=app`,
        );
      case "/oauth/slack/callback": {
        const { teamId } = await this.chat.getAdapter("slack").handleOAuthCallback(request, { redirectUri: cb("slack") });
        await this.env.DB.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('slack_team', ?)").bind(teamId).run();
        return redirect(`${this.env.PUBLIC_URL}/onboarding?connected=slack`);
      }
      case "/oauth/linear/callback": {
        const { organizationId } = await this.chat.getAdapter("linear").handleOAuthCallback(request, { redirectUri: cb("linear") });
        await this.env.DB.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('linear_org', ?)").bind(organizationId).run();
        return redirect(`${this.env.PUBLIC_URL}/onboarding?connected=linear`);
      }
    }
    return new Response("Not found", { status: 404 });
  }

  // Posting outside a webhook needs the tenant's installation token.
  private async asTenant<T>(threadId: string, tenantId: string, fn: () => Promise<T>): Promise<T> {
    await this.chat.initialize();
    if (threadId.startsWith("slack:")) {
      const slack = this.chat.getAdapter("slack");
      const inst = await slack.getInstallation(tenantId);
      if (!inst) throw new Error(`No Slack installation for team ${tenantId}`);
      return slack.withBotToken(inst.botToken, fn);
    }
    return this.chat.getAdapter("linear").withInstallation(tenantId, fn);
  }

  // Called by TaskAgent over RPC. Returns the id of the posted message, so a card can be edited later.
  async say(threadId: string, tenantId: string, markdown: string, buttons?: Button[], card?: CardSpec): Promise<string | null> {
    return this.asTenant(threadId, tenantId, async () => {
      const thread = this.chat.thread(threadId);
      let id: string | null = null;
      if (markdown) id = (await thread.post({ markdown })).id;
      if (card) id = (await thread.post(renderCard(card))).id;
      else if (buttons?.length) id = (await thread.post(renderCard({ title: "Shall I fix this?", buttons }))).id;
      return id;
    });
  }

  async edit(threadId: string, tenantId: string, messageId: string, content: { markdown?: string; card?: CardSpec }) {
    await this.asTenant(threadId, tenantId, async () => {
      const adapter = this.chat.getAdapter(threadId.startsWith("slack:") ? "slack" : "linear");
      await adapter.editMessage(threadId, messageId, content.card ? renderCard(content.card) : { markdown: content.markdown ?? "" });
    });
  }

  async typing(threadId: string, tenantId: string, status: string) {
    await this.chat.initialize();
    const go = () => this.chat.thread(threadId).startTyping(status);
    if (threadId.startsWith("slack:")) {
      const slack = this.chat.getAdapter("slack");
      const inst = await slack.getInstallation(tenantId);
      if (inst) await slack.withBotToken(inst.botToken, go);
    } else {
      await this.chat.getAdapter("linear").withInstallation(tenantId, go);
    }
  }

  // ---- Lists for the onboarding pickers ----

  async slackChannels(teamId: string): Promise<{ id: string; name: string; isPrivate: boolean; isMember: boolean }[]> {
    await this.chat.initialize();
    const inst = await this.chat.getAdapter("slack").getInstallation(teamId);
    if (!inst) throw new Error("Slack is not connected.");
    const out: { id: string; name: string; isPrivate: boolean; isMember: boolean }[] = [];
    let cursor = "";
    for (let page = 0; page < 10; page++) {
      const q = new URLSearchParams({ types: "public_channel,private_channel", exclude_archived: "true", limit: "1000", cursor });
      const r = (await (await fetch(`https://slack.com/api/conversations.list?${q}`, { headers: { Authorization: `Bearer ${inst.botToken}` } })).json()) as any;
      if (!r.ok) throw new Error(`Slack: ${r.error}`);
      for (const c of r.channels) out.push({ id: c.id, name: c.name, isPrivate: c.is_private, isMember: c.is_member });
      cursor = r.response_metadata?.next_cursor ?? "";
      if (!cursor) break;
    }
    return out.sort((a, b) => a.name.localeCompare(b.name));
  }

  async linearTeams(orgId: string): Promise<{ key: string; name: string }[]> {
    await this.chat.initialize();
    const linear = this.chat.getAdapter("linear");
    return linear.withInstallation(orgId, async () => {
      const teams = await linear.client.teams({ first: 250 });
      return teams.nodes.map((t) => ({ key: t.key, name: t.name }));
    });
  }
}

function renderCard(c: CardSpec) {
  const actions = [
    ...(c.buttons ?? []).map((b) => Button({ ...b, style: b.id === "peer_fix" ? "primary" : undefined })),
    ...(c.links ?? []).map((l) => LinkButton({ url: l.url, label: l.label })),
  ];
  return Card({
    title: c.title,
    children: [
      ...(c.lines ?? []).map((l) => CardText(l)),
      ...(c.note ? [CardText(c.note, { style: "muted" })] : []),
      ...(actions.length ? [Actions(actions)] : []),
    ],
  });
}
