# Robin: build plan (Cloudflare and boat.dev)

Robin is an AI engineer that a team tags to investigate, fix, and build. It listens to GitHub, Linear, and Slack. It triages alerts and failures automatically. Users can tag it in all three sources to triage, write documentation, or fix a task. It does the work in a boat.dev sandbox, opens a PR, and shows its work in a console.

The control plane runs on Cloudflare: Workers, Queues, Durable Objects (through the Agents SDK), Workflows, D1, R2, and Access. The sandboxes run on [boat.dev](https://boat.dev/).

## 1. Read this first: the Claude subscription limit

**Caution:** Anthropic's legal page says that subscription OAuth is for the ordinary use of Claude Code. It also says that "developers building products with the Agent SDK should use API key authentication" ([Legal and compliance](https://code.claude.com/docs/en/legal-and-compliance)). In 2026, Anthropic changed this text and the related billing rules more than once. The sources do not agree on the current rules.

This changes the design:

- Inside the sandbox, run the official `claude` CLI (`claude -p --output-format stream-json`). Do not build your own agent loop with the Agent SDK.
- Get one token from a team seat with `claude setup-token`. Put it in the sandbox as `CLAUDE_CODE_OAUTH_TOKEN`.
- Make the credential a setting. Use `CLAUDE_CODE_OAUTH_TOKEN` or `ANTHROPIC_API_KEY`, so that you can change it later with no code change.
- **Before you build, get written confirmation from Anthropic sales or support.** Ask them if a Team or Enterprise plan can run headless Claude Code in your own sandboxes for internal work. One source says that Team plans now include monthly API credits for `claude -p` and the Agent SDK ([source](https://aicatchup.com/news/claude-agent-sdk-monthly-credit-paid-plans)). If that is true, you do not have a problem.

## 2. Facts and limits that change the design

| Fact or limit | Effect on Robin | What to do |
|---|---|---|
| A boat.dev sandbox is a full, persistent Ubuntu VM with Docker, SSH, snapshots, and forks. It has Claude Code support ([boat.dev](https://boat.dev/)). | Tests that use `docker compose` can run. The VM keeps its files between runs, so `claude --resume` works with no extra steps. | Keep one VM for each task until its PR closes. |
| I found no public API docs for boat.dev. Its features come from its own marketing pages. | The plan assumes an HTTP API for create, fork, exec, logs, stop, and delete. This is not confirmed. | Get the API docs from boat.dev in phase 0. Check that its SDK runs in Workers with `nodejs_compat`. If it does not, call the HTTP API with `fetch`. |
| boat.dev runs only in EU regions (Germany, Finland, and France). | Each call from Cloudflare to the VM crosses the internet. Your code and tokens leave Cloudflare. | Keep the calls to boat.dev few and large. Confirm that your security rules permit code on a third-party host. |
| Linear expects a reply in less than 10 seconds. Slack expects a reply to a button click in less than 3 seconds. | A slow webhook handler breaks the session. | The Worker replies at once. The long work runs in a Durable Object and a Workflow. |

## 3. Reference harnesses to study

| Project | Why it is useful |
|---|---|
| [Open-Inspect / background-agents](https://github.com/open-inspect/background-agents) | **This is the closest match.** It is an open-source copy of Ramp's Inspect design. It has a web UI and Slack, GitHub PR, Linear, and webhook triggers. It supports the Claude Agent SDK and several sandbox providers. |
| [Open SWE (LangChain)](https://www.langchain.com/blog/open-swe-an-open-source-framework-for-internal-coding-agents) | It uses Slack, Linear, and GitHub triggers. It is based on the designs of Stripe Minions, Ramp Inspect, and Coinbase Cloudbot. |
| [OpenHands](https://www.openhands.dev/) | It is a full platform. It can run Claude Code as the agent. |

**Recommendation:** Use Open-Inspect as a design reference. Fork it only if its control plane can move to Workers with small changes.

## 4. Architecture

```
Slack / GitHub / Linear
        │ webhooks
        ▼
┌──────── Worker: robin-ingress (thin) ─────────┐
│ Checks signatures, answers Slack challenge,   │
│ acks in < 3 s, sends first Linear "thought"   │
│ Chat SDK adapters parse mentions and buttons  │
│ env.EVENTS.send(normalized event)             │
└───────────────────────┬───────────────────────┘
                        ▼
┌──────── Queue: robin-events (+ dead-letter queue) ────────┐
│ Consumer: computes dedup key → getAgentByName(TaskAgent) │
│ Retries if TaskAgent fails; failed events go to the DLQ  │
└───────────────────────┬──────────────────────────────────┘
                        ▼
┌──── TaskAgent (Agents SDK, one Durable Object for each task) ────┐
│ SQLite: run events, subagent tree, approvals, review comments    │
│ WebSocket broadcast → console (live logs)                        │
│ Starts AgentWorkflow: triage → waitForEvent("fix?") → fix → PR   │
└───────────────────────┬──────────────────────────▲───────────────┘
                        │ boat.dev API (HTTPS)      │ stream-json lines
                        ▼                           │
┌──── boat.dev VM (one for each task, forked from repo snapshot) ──┐
│ claude -p --output-format stream-json  (background process)     │
│   subagents in .claude/agents/: triager, investigator,           │
│   implementer, reviewer                                          │
│ git push branch → PR opened as the GitHub App                    │
└──────────────────────────────────────────────────────────────────┘

D1: orgs, sources, repos, task index      R2: log archives
Console: React SPA on Workers Static Assets, behind Cloudflare Access
Cron Trigger: nightly refresh of the boat.dev repo snapshots
```

### Components and library choices

| Part | Product or library | Reason |
|---|---|---|
| Webhook ingress | Thin Worker | Queues cannot take webhooks directly: the [Queues HTTP API](https://developers.cloudflare.com/changelog/post/2025-05-09-publish-to-queues-via-http/) needs a Cloudflare API token that Slack, GitHub, and Linear cannot send. The Worker checks the signature of each source, answers the Slack `url_verification` challenge, and replies in less than 3 seconds. It sends the first Linear `thought` activity, because Linear needs it in less than 10 seconds. It does no other work. |
| Event buffer | [Queues](https://developers.cloudflare.com/queues/) (`robin-events`) with a dead-letter queue | The Worker puts each event in the queue. The consumer sends the event to the correct `TaskAgent`. If the `TaskAgent` fails, the queue tries again. After the last retry, the event goes to the dead-letter queue, so Robin does not lose an alert. |
| Multi-source tagging | [Chat SDK](https://vercel.com/blog/chat-sdk-brings-agents-to-your-users) (`chat`, `@chat-adapter/slack`, `/github`, `/linear`) with the [`agents/chat-sdk` state adapter](https://developers.cloudflare.com/agents/api-reference/chat-sdk/) | It gives one mention handler for all three sources. In the Worker, the handler only puts the event in the queue. `TaskAgent` uses the Chat SDK to post replies in the thread. Cloudflare maintains the state adapter, so you do not need Redis. The Chat SDK is in public beta, so pin the version. |
| Task state and live logs | [Agents SDK](https://developers.cloudflare.com/agents/) `Agent` class (`TaskAgent`) | Each task is one Durable Object with its own SQLite. The Durable Object name is the dedup key, so a repeated alert goes to the same task automatically. The console connects with `useAgent` and gets live state over WebSocket. |
| Durable flow | [Workflows](https://developers.cloudflare.com/agents/api-reference/run-workflows/) (`AgentWorkflow`) with `step.waitForEvent` | A "Shall I fix?" question can wait for days. A button click sends the event that continues the workflow. |
| Sandbox | [boat.dev](https://boat.dev/) VM | It is a full Ubuntu VM with Docker. The base image has the `claude` CLI, `gh`, and the language tools of your repos. |
| Fast repo start | boat.dev snapshots and forks | A Cron Trigger updates one VM for each repo every night: it pulls the code, installs the dependencies, and takes a snapshot. Each task forks the snapshot and runs `git fetch`. |
| Agent runtime | Claude Code CLI with subagents in `.claude/agents/` | This keeps the subscription path. It gives the delegation that you want to see in the console. |
| Log stream | Run `claude` as a background process that writes `stream-json` to a file in the VM. `TaskAgent` reads new lines through the boat.dev API. | If the Durable Object restarts, it reads from the last line that it saved. It does not lose the run. Use a direct log stream instead if the boat.dev API has one. |
| Delegation tree | The `stream-json` events. `parent_tool_use_id` connects each subagent message to its parent Task call. | `TaskAgent` writes each event to SQLite and makes the tree from these IDs. |
| Global data | D1 | Use these tables: `orgs`, `sources`, `repos`, `tasks` (an index that points to each `TaskAgent`). |
| Files | R2 | Store the archived logs of finished tasks. |
| Secrets | Secrets Store for platform keys. Per-org tokens in D1, encrypted with a key from Secrets Store. | The VM gets only the tokens for one task, as environment variables. |
| Console | React SPA (Vite) on Workers Static Assets | It shares the Worker with the API. It needs no other host. |
| Console login | Cloudflare Access | Your team signs in with the identity provider of your company. You do not write login code. |
| Diff review | Monaco `DiffEditor` and a file tree. Use [@pierre/diffs](https://diffs.com/docs) as a lighter option for a list of many files. | Monaco is the VS Code editor, so it gives the same look and keyboard behavior. Get the diff from the GitHub compare API after the push. |
| Linear | [Agent Interaction API](https://linear.app/developers/agent-interaction) | A mention or a delegation creates an agent session. Post `thought`, `action`, `elicitation`, and `response` activities. The required scopes are `app:mentionable` and `app:assignable`. |
| Slack | [Agent sessions](https://docs.slack.dev/ai/agent-sessions) and `chat.startStream` | These give native "thinking" status and streamed replies. Use Block Kit buttons for "Shall I fix" and "I will fix it". **Caution:** The change to the Agent App type is one-way. |

## 5. Flows

### Alert and failure flow (automatic)

1. A source sends an event. Examples are a GitHub `workflow_run` failure, a Sentry or Datadog post in an alert channel, or a Linear issue with an `incident` label.
2. The ingress Worker checks the signature and puts the event in the `robin-events` queue. The queue consumer computes the dedup key. It sends the event to the `TaskAgent` with that name. If the task already exists, the task adds the event to its history.
3. `TaskAgent` starts an `AgentWorkflow`. The workflow forks a VM from the repo snapshot. The triager and investigator subagents run in read-only mode.
4. The agent posts the findings in the same thread with the buttons **Shall I fix** and **I will fix it**.
5. The workflow stops at `step.waitForEvent`. If the user clicks "fix", the implementer subagent writes the fix. The reviewer subagent checks it. Then the agent opens a PR and posts the link in the thread.
6. If the user clicks "I will fix it", or the PR closes, the workflow deletes the VM and archives the logs to R2.

### Tag flow (on request)

A user writes `@robin triage`, `@robin docs`, or `@robin fix` in Slack, GitHub, or Linear. The same pipeline runs from step 3 with the mode that the user selected.

### Review flow

You leave comments in the console diff, or in the GitHub PR. `TaskAgent` runs a new `claude --resume` turn with the comments in the same VM. The agent pushes a new commit. The VM keeps the Claude session files, so you do not need to save or restore them.

**Caution:** A VM that waits for a review costs money. Stop the VM when it is idle, if boat.dev supports this. Delete it when the PR closes.

## 6. Phases

| Phase | Scope | Done when |
|---|---|---|
| 0. Tests (1 week) | Answer from Anthropic about the subscription. Get the boat.dev API docs. A Worker forks a boat.dev VM, runs `claude -p` with an OAuth token on your largest repo, and pushes a PR. Measure the fork time and the cost of one task. | One PR comes from a VM that a Worker started, with no manual steps. |
| 1. GitHub path | GitHub App, ingress Worker, `robin-events` queue, `TaskAgent`, `@robin` in an issue or PR, a VM run, a PR, and a console page with live logs. | A tag on an issue gives a PR and visible logs. |
| 2. Slack and Linear | Chat SDK adapters and Linear agent sessions. Replies go in the same thread. | You can tag the agent in all three sources. |
| 3. Alerts | Alert channel and CI failure listeners, dedup by Durable Object name, auto triage, and the fix buttons with `step.waitForEvent`. | A failed CI run gets a triage reply and the buttons in less than 5 minutes. |
| 4. Console depth | Subagent tree, Monaco diff review, and review comments sent back to the agent. | You can review and change a PR without GitHub. |
| 5. Onboarding | OAuth install flows for Slack, GitHub, and Linear. Select the alert channels, map repos to Linear teams, add the Claude token, and make the first repo snapshot. | A new org completes setup in less than 10 minutes. |

### Build status (2026-11-28)

Phases 2 to 5 are built for Slack and Linear. Robin connects to GitHub through a GitHub App that an org admin installs on selected repos. GitHub tagging and GitHub webhooks (the rest of phase 1) are not built. These parts of the build are different from the design above:

- Claude Code never gets a GitHub token. Claude commits. The workflow gets a one-hour token for one repo, pushes the branch, and opens the PR through the GitHub API as `robin[bot]`.

- The Chat SDK runs in an `Ingress` Durable Object, because its Cloudflare state adapter needs a parent agent. The Worker sends `/webhooks/*` to `Ingress`, and `Ingress` puts the events in the queue.
- Robin serves one team. The settings are global, not one set for each org.
- Alerts come only from Slack alert channels. A Linear issue reaches Robin when a user tags or assigns Robin.
- `TaskWorkflow` polls the boat.dev process output every 10 seconds, because a workflow step can run for 30 minutes at most.

## 7. Safety rules (do not remove these)

- Text from issues, alerts, and Slack is **untrusted input**. A prompt injection can come from this text. Do not give the triage subagents write tools or secrets.
- Give the VM only a short-lived GitHub token with access to one repo. Do not give it production credentials.
- The agent opens PRs. It never merges them.
- Make the VM network egress an allowlist after phase 1. Each boat.dev VM has a public IPv6 address, so block all inbound traffic that you do not need.
- Keep the boat.dev API key in Secrets Store. Only the Workflow and `TaskAgent` can read it.
- Put the console behind Cloudflare Access from the first day.

## 8. Not in this plan

- AI Gateway in front of Claude. Add it if you change to an API key and need cost logs.
- OpenTelemetry and Langfuse. Add them if the event log in `TaskAgent` is not sufficient.
- Support for a second sandbox provider. Add Cloudflare Sandbox SDK only if boat.dev fails the phase 0 tests.

## Sources

- boat.dev: [Home](https://boat.dev/) · [boat vs Daytona](https://boat.dev/compare/boat-vs-daytona) · [boat vs Modal](https://boat.dev/compare/boat-vs-modal) · [Glintbase sandbox benchmark](https://glintbase.dev/blog/best-cloud-sandboxes-for-ai-agents) · [boat.dev listing](https://theresanaiforthat.com/ai/boat-dev/)
- Cloudflare: [Queues](https://developers.cloudflare.com/queues/) · [Publish to Queues via HTTP](https://developers.cloudflare.com/changelog/post/2025-05-09-publish-to-queues-via-http/) · [Agents SDK](https://developers.cloudflare.com/agents/) · [Agents workflows](https://developers.cloudflare.com/agents/api-reference/run-workflows/) · [Agents Chat SDK state](https://developers.cloudflare.com/agents/api-reference/chat-sdk/)
- Anthropic: [Claude Code legal and compliance](https://code.claude.com/docs/en/legal-and-compliance) · [Agent SDK credit coverage](https://aicatchup.com/news/claude-agent-sdk-monthly-credit-paid-plans)
- References: [Open-Inspect](https://github.com/open-inspect/background-agents) · [Open SWE](https://www.langchain.com/blog/open-swe-an-open-source-framework-for-internal-coding-agents) · [OpenHands](https://www.openhands.dev/)
- Chat SDK: [Announcement](https://vercel.com/blog/chat-sdk-brings-agents-to-your-users) · [Adapters](https://chat-sdk.dev/adapters) · [Cloudflare Agents state adapter](https://chat-sdk.dev/adapters/vendor-official/cloudflare-agents)
- Linear: [Agent interaction](https://linear.app/developers/agent-interaction) · [Agent best practices](https://linear.app/developers/agent-best-practices)
- Slack: [Agent sessions](https://docs.slack.dev/ai/agent-sessions) · [Agent updates, Aug 2026](https://docs.slack.dev/changelog/2026/08/20/agent-updates)
- Diff UI: [@pierre/diffs](https://diffs.com/docs)
