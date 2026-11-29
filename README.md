<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="public/logo-dark.png">
    <img src="public/logo-light.png" alt="Robin" width="280">
  </picture>
</p>

<p align="center">The AI engineer you tag to investigate, fix, and build — from Slack, Linear, and its own console.</p>

Robin is an AI engineer for your team. Tag it in Slack, Linear, or its console to triage alerts, answer questions about your code, fix bugs, or build features. It works in its own sandbox and opens pull requests for you to review.

- An alert in a Slack alert channel starts a triage automatically. Robin posts the findings in the same thread with the buttons **Shall I fix** and **I will fix it**.
- A user can tag `@robin` in Slack or Linear, or write in the console. An orchestrator in the Worker ([src/orchestrator.ts](src/orchestrator.ts), Claude Sonnet 5.5 on the Claude API) reads each message. It answers greetings and code questions itself, with read-only GitHub tools, and starts a VM for investigations, fixes, and long answers.
- The VM work runs Claude Code in its own sandbox, on boat.dev or Daytona (a setting). Claude Code delegates to three subagents: `triager` and `investigator` (Claude Sonnet 5.5), and `implementer` (Claude Opus 5.5). A fix ends with a PR, and a person reviews it. Robin never merges.
- The console shows each task's live log, the subagent delegation tree, and a VS Code style diff. You can send review comments from the diff, and the agent pushes a new commit.

See [PLAN.md](PLAN.md) for the design. Robin connects to GitHub through a GitHub App that an org admin installs on selected repos. The app clones, pushes, and opens PRs as `robin[bot]`. GitHub tagging and GitHub webhooks are not built yet.

## How it works

```
Slack / Linear ─► Worker /webhooks/* ─► Ingress agent (Chat SDK: verify, ack, enqueue)
                                             │
                                             ▼
                              Queue robin-events (+ robin-events-dlq)
                                             │  consumer: thread map or dedup key
                                             ▼
                         TaskAgent (one Durable Object for each task)
                         log in SQLite, live state to the console over WebSocket
                                             │
                                             ▼
                         TaskWorkflow: VM fork → triage → wait for decision
                         → fix → PR → review loop → delete VM, archive log to R2
                                             │  boat.dev or Daytona REST API
                                             ▼
                         sandbox VM: claude -p --output-format stream-json
```

| File | Purpose |
|---|---|
| [src/index.ts](src/index.ts) | Worker entry: routes, console API, queue consumer, nightly cron |
| [src/ingress.ts](src/ingress.ts) | `Ingress` agent: the Chat SDK with the Slack and Linear adapters, OAuth installs, posting replies |
| [src/task.ts](src/task.ts) | `TaskAgent`: task state, event log, decisions, console RPC (diff, review) |
| [src/workflow.ts](src/workflow.ts) | `TaskWorkflow` (the task pipeline) and `SnapshotWorkflow` (repo snapshots) |
| [src/sandbox.ts](src/sandbox.ts), [src/boat.ts](src/boat.ts) | The sandbox interface, the Daytona client, and the boat.dev client |
| [src/github.ts](src/github.ts), [src/pem.ts](src/pem.ts) | GitHub App auth: app JWT, per-repo installation tokens, PR creation |
| [src/prompts.ts](src/prompts.ts), [subagents/](subagents/) | Stage prompts and the Claude Code subagent definitions |
| [src/events.ts](src/events.ts) | Alert fingerprints, intent parsing, output line splitting |
| [src/auth.ts](src/auth.ts) | Accounts: email and password, limited to the domains in `ALLOWED_EMAIL_DOMAINS`, email verification, password reset, signed session cookie |
| [src/settings.ts](src/settings.ts) | Onboarding settings in D1, encrypted tokens |
| [console/](console/) | React console (Vite, Tailwind v4, shadcn/ui): session sidebar; each session has Conversation, Investigation, and Changes tabs and a composer to talk to the live agent; onboarding and settings |

## Deploy

See [DEPLOY.md](DEPLOY.md). It deploys Robin on `agentrobin.online` and connects your Slack workspace, step by step. Linear is optional.

## Test locally

`npm run dev` runs the whole control plane on your machine: the Worker, the Durable Objects, the queue, the workflows, D1, and R2. Outbound calls to the sandbox provider, GitHub, and Claude work from localhost. Only Slack and Linear need a tunnel, because they must send webhooks to you.

With `DEV_MODE=true` in `.dev.vars`, requests to `localhost` skip sign-in. To test accounts locally, open the console on `http://[::1]:5173` instead: dev mode does not apply there. (Vite listens on `localhost`, which is `::1` on macOS, so `127.0.0.1` may not answer.) The sign-up and reset pages then show the email link on the page, and the terminal prints it. Never set `DEV_MODE` in `wrangler.jsonc` or in production.

### Against the production database

`npm run dev:remote` runs everything locally except D1, which is the production database. Sign in with your real account on `http://[::1]:5173`, or use the dev-mode user on `localhost`.

**Caution:** Every write goes to production: sessions, settings, repos, and users.

- Durable Objects, queues, workflows, and R2 stay local. Production sessions show in the list, but their logs are empty locally. Sessions that you start locally also show in production, without their logs.
- Stored tokens are encrypted with the production `ENCRYPTION_KEY`. If `.dev.vars` has a different key, local tasks cannot read them. Do not save tokens in Settings while you use `dev:remote` with a different key: that overwrites the production values with ones that production cannot read.

### Level 1: no accounts

```sh
cp .dev.vars.example .dev.vars    # set ENCRYPTION_KEY: openssl rand -base64 32
npx wrangler d1 migrations apply robin --local
npm run dev                        # console at http://localhost:5173
npm test && npm run typecheck
```

Start a task from the form on the Tasks page. This tests the queue, `TaskAgent`, the alert dedup, and the console. With no repo set up, each task stops with the status `failed` and the message "no repo". That is the correct behavior.

### Level 2: the real pipeline, without Slack or Linear

This level creates real sandboxes and uses your Claude seat.

**Caution:** Use a test repo. Robin pushes branches and opens real PRs on it.

1. Create a second GitHub App for development, as in deploy step 5. Set its Setup URL to `http://localhost:5173/oauth/github/callback`. Put its slug in `.dev.vars` as `GITHUB_APP_SLUG`, and its ID and private key in `GITHUB_APP_ID` and `GITHUB_APP_PRIVATE_KEY`.
2. Run `npm run dev` and open `http://localhost:5173`. The setup guide opens.
3. Install the GitHub App on the test repo. Add the Claude token, pick the sandbox provider, and add its API key. Add the repo, and click **Build snapshot**. The build takes some minutes.
4. Press `C` (or click **New task**) and start a task, for example `explain how the login flow works` or `fix the typo in the README`.
5. Open the task. You can see the live log and the subagent tree, click **Shall I fix**, read the diff in **Changes**, and send review comments.

**Caution:** The workflows run only while `npm run dev` runs. If you stop it during a task, the sandbox keeps running and costs money. Delete leftover sandboxes in the provider's dashboard.

### Level 3: Slack and Linear

1. Start a tunnel to the dev server: `cloudflared tunnel --url http://localhost:5173`. It prints a URL such as `https://abc-def.trycloudflare.com`.
2. Set `PUBLIC_URL` in `.dev.vars` to the tunnel URL, then restart `npm run dev`.
3. Create a separate Slack app for development from [slack-manifest.yml](slack-manifest.yml), with the tunnel host in place of `agentrobin.online`. Do the same for a Linear OAuth app (deploy step 6). Put their secrets in `.dev.vars`.
4. In the setup guide on `http://localhost:5173`, click **Connect Slack** and **Connect Linear**. After each install, the browser opens the tunnel URL, which shows 401. Go back to `localhost:5173/setup`.
5. Invite the bot to a test channel and write `@robin look at …`, or post in a channel that you added as an alert channel. In Linear, mention or assign Robin on an issue.

A quick tunnel gets a new URL each time it starts, so you must update both apps again. For a fixed URL, create a named tunnel: `cloudflared tunnel create robin-dev`.

## Sessions with more than one repo

- **Pick repos:** In the console, pick one or more repos in the composer. In Slack or Linear, write `repo=owner/name` once for each repo. Without a mention, Robin uses every repo mapped to the channel or team (Settings → Routing).
- **Add a repo later:** Write `repo=owner/name` in a follow-up. Robin clones it into the running VM before the next turn.
- **The VM:** It starts from the snapshot of the first (primary) repo. The other repos are cloned and run their setup command, so they add some start time. Every repo is in `~/work/<name>`, and Claude works from `~/work`.
- **PRs:** Robin pushes the session branch in each repo that has commits and opens one PR per repo. Each PR lists the related PRs of the same change.

## Limits

- One `Ingress` Durable Object handles all webhooks. This is sufficient for one team.
- The workflow polls the Claude Code output every 10 seconds, so the console log can be up to 10 seconds behind.
- A stage stops after 3 hours.
- The workflow stops the VM while it waits for a decision or a review. Opening the **Changes** tab wakes it, and it stays up until the next pause.
- Claude Code never gets a GitHub token. The workflow puts a one-hour token for one repo in the VM only for `git fetch` and `git push`, and removes it right after. Claude commits; the workflow pushes and opens the PR from Claude's final message.
- Alerts come only from Slack channels. Linear issues reach Robin when a user tags or assigns Robin.
