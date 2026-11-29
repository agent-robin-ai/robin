<img src="public/icon.png" alt="" width="56" align="left">

# Deploy Robin on Cloudflare with Slack

<br clear="left">

This guide deploys Robin on the domain `agentrobin.online` and connects it to your Slack workspace. Linear is optional and is at the end.

When you finish, Robin runs at `https://agentrobin.online`. This guide calls that address the **Robin URL**. People on your team sign up with their work email address. In Slack they write `@robin`, and alerts in the channels you choose are investigated automatically.

Plan about one hour. Do the steps in order: later steps use values from earlier steps.

## What you need

| Item | Why |
|---|---|
| A Cloudflare account on the **Workers Paid** plan ($5/month) | The free plan allows only 10 ms of CPU time per request. Password hashing alone needs more. Queues, Workflows, D1, R2, and Durable Objects are included. |
| The `agentrobin.online` DNS zone on that Cloudflare account | Robin serves the console and the webhooks on this domain, and sends verification and password-reset emails from `robin@agentrobin.online`. |
| Admin access to the Slack workspace | To create and install the Slack app. |
| Admin access to the GitHub organization | To create and install the GitHub App. |
| A [boat.dev](https://boat.dev) or [Daytona](https://www.daytona.io) account and API key | Each Robin session runs in its own sandbox. You pick the provider in Robin's setup. |
| A Claude Team or Enterprise seat for Robin | Robin runs Claude Code with a token from this seat. |
| Node.js 22 or newer, and git | To build and deploy. |

**Caution:** Robin runs Claude Code headless with a subscription token. Before you use it at scale, confirm with Anthropic that your plan permits this use. See section 1 of [PLAN.md](PLAN.md).

## 1. Get the code and sign in to Cloudflare

```sh
git clone https://github.com/agent-robin-ai/robin.git
cd robin
npm install
npx wrangler login
```

## 2. Create the Cloudflare resources

R2 must be turned on once for the account: open the Cloudflare dashboard → **R2** → follow the prompt.

```sh
npx wrangler d1 create robin
npx wrangler queues create robin-events
npx wrangler queues create robin-events-dlq
npx wrangler r2 bucket create robin-logs
```

`d1 create` prints a `database_id`. Put it in [wrangler.jsonc](wrangler.jsonc) as the `database_id` of the `DB` binding. Then create the tables:

```sh
npx wrangler d1 migrations apply robin --remote
```

## 3. Deploy once

**Caution:** The root of `agentrobin.online` must have no DNS record. Before you deploy, delete any `A`, `AAAA`, or `CNAME` record for `agentrobin.online` (for example a parking page from the registrar) in **DNS** → **Records**.

The Cloudflare account needs a `workers.dev` subdomain, even though Robin does not use it. If the account has never used Workers, open **Workers & Pages** in the dashboard once. This creates the subdomain. Without it, the deploy fails with code `10063`.

```sh
npm run deploy
```

This creates the Worker and connects it to `agentrobin.online`, as set in `routes` in [wrangler.jsonc](wrangler.jsonc). Cloudflare adds the DNS record and the certificate. The first visit can fail for a few minutes until the certificate is ready.

`PUBLIC_URL` in [wrangler.jsonc](wrangler.jsonc) is already `https://agentrobin.online`. Every link that Robin sends, and every redirect URL below, uses this value. To use another domain, change both `routes` and `PUBLIC_URL`.

## 4. Set the encryption key

Robin encrypts stored tokens and signs sessions with this key.

```sh
openssl rand -base64 32 | npx wrangler secret put ENCRYPTION_KEY
```

**Caution:** Keep this key the same after setup. If it changes, Robin cannot read its stored tokens, and everyone is signed out.

### Who can sign up

Only email addresses in these domains can create an account. Use a comma-separated list for more than one domain:

```sh
echo "your-company.com" | npx wrangler secret put ALLOWED_EMAIL_DOMAINS
```

Without this setting, nobody can sign up. It is a secret, so the value stays out of the repository.

### The orchestrator key

Each session has an orchestrator in the Worker. It runs on Claude Sonnet 5.5 (or Haiku 5.5) through the Claude API. It answers greetings and questions about the code directly (it reads the code through the GitHub App), and it starts a VM only for investigations, fixes, and builds.

Create an API key in the [Claude Console](https://platform.claude.com/settings/keys), then add it in Robin under **Settings** → **Orchestrator**. Robin checks the key before it saves it, and encrypts it like the other tokens. You can also pick the model there.

As an alternative, set it as a Worker secret: `npx wrangler secret put ANTHROPIC_API_KEY`. A key saved in Settings wins over the secret.

The Claude API bills these calls per token, separately from the Claude seat that runs Claude Code in the VM. Without a key, Robin sends every message to a VM.

## 5. Turn on email sending

```sh
npx wrangler email sending enable agentrobin.online
```

This adds the email DNS records (SPF and DKIM) to the `agentrobin.online` zone. `EMAIL_FROM` in [wrangler.jsonc](wrangler.jsonc) is already `robin@agentrobin.online`. The sender domain does not control who can sign up; `ALLOWED_EMAIL_DOMAINS` (step 4) does.

## 6. Create the GitHub App

In GitHub, open your organization → **Settings** → **Developer settings** → **GitHub Apps** → **New GitHub App**.

| Field | Value |
|---|---|
| GitHub App name | `Robin`, or any name |
| Homepage URL | your Robin URL |
| Setup URL | `<Robin URL>/oauth/github/callback` |
| Redirect on update | on |
| Webhook → Active | **off** (Robin does not use GitHub webhooks yet) |
| Repository permissions | **Contents**: Read and write · **Pull requests**: Read and write · **Metadata**: Read-only |
| Where can this GitHub App be installed? | Only on this account |

After you create it:

1. Note the **App ID**.
2. Note the URL name in `github.com/apps/<slug>`. Put the slug in `GITHUB_APP_SLUG` in [wrangler.jsonc](wrangler.jsonc).
3. Open **Credentials** in the left menu → the **Key pairs** tab, and generate a private key. A `.pem` file downloads. Robin does not use the **Client secrets** tab.

```sh
npx wrangler secret put GITHUB_APP_ID                     # paste the App ID
npx wrangler secret put GITHUB_APP_PRIVATE_KEY < ~/Downloads/<your-app>.private-key.pem
```

Delete the `.pem` file from your Downloads folder after this step.

## 7. Create the Slack app

1. Open [slack-manifest.yml](slack-manifest.yml). Its URLs already use `agentrobin.online`.
2. Open <https://api.slack.com/apps> → **Create New App** → **From a manifest** → pick your workspace → paste the manifest → **Create**.
3. On **Basic Information**, copy the **Client ID**, the **Client Secret**, and the **Signing Secret**:

```sh
npx wrangler secret put SLACK_CLIENT_ID
npx wrangler secret put SLACK_CLIENT_SECRET
npx wrangler secret put SLACK_SIGNING_SECRET
```

4. Optional: on **Basic Information** → **Display Information**, upload `public/icon.png` as the app icon.

Do not click **Install to Workspace** in the Slack dashboard. Robin installs itself from its own setup page in step 10, so that it can store the workspace token.

If Slack refuses the manifest because the request URL fails verification: remove the `event_subscriptions` and `interactivity` blocks from the manifest, create the app, and set the three secrets above. After step 8, add the request URL `<Robin URL>/webhooks/slack` by hand under **Event Subscriptions** (with the bot events `app_mention`, `message.channels`, `message.groups`, `message.im`) and under **Interactivity & Shortcuts**.

## 8. Deploy again

```sh
npm run deploy
```

This deploy has the GitHub App slug and all secrets.

Then go back to the Slack app → **Event Subscriptions**. If the request URL shows a red error, click **Retry**. It must show **Verified**. Robin can answer Slack's check only now, because it has the signing secret.

## 9. Create your account

1. Open `<Robin URL>/signup`.
2. Enter your name, your work email, and a password of at least 10 characters.
3. Open the verification email and click **Verify email**. You are signed in, and the setup page opens.

Your teammates sign up the same way. Anyone with a verified address in `ALLOWED_EMAIL_DOMAINS` can use Robin.

## 10. Finish the setup in Robin

The setup page lists the steps below. Each one opens when you click it.

1. **GitHub** → **Install on GitHub** → select the repos Robin may work on → **Install**. You come back to Robin.
2. **Claude Code**: on a computer signed in to Robin's Claude seat, run `claude setup-token` and paste the token.
3. **Sandbox**: pick **boat.dev** or **Daytona**, and paste that provider's API key.
   - boat.dev: `boat api-key create robin`, or the boat.dev dashboard.
   - Daytona: the Daytona dashboard → **API Keys**. Give the key the sandbox and snapshot permissions.

   **Caution:** A switch to the other provider removes the repo snapshots, because each snapshot belongs to one provider. Robin needs a new snapshot of each repo before the next task.
4. **Repositories** → pick repos from the list → optionally enter a setup command, for example `npm ci` → **Add**. Robin builds a snapshot of each repo (a few minutes). The row shows **Snapshot … ago** when it is ready.
5. **Slack** → **Add to Slack** → **Allow**. Then pick your **alert channels** (for example the channel where Sentry or Datadog posts) → **Save**.
6. **Routing** (shown when you have more than one repo): map each Slack channel to the repos it talks about.

Click **Open Robin** when the required steps show a check mark.

## 11. Try it

- In Slack, invite Robin to a channel: `/invite @robin`.
- Write `@robin why does checkout return 500 for EU customers?`. Robin answers in the thread, and posts a link to the session in the console.
- Post a test message in an alert channel. Robin investigates it and asks **Shall I fix** / **I will fix it** in the thread.
- In the console, open the session. You can follow the work, review the diff, and send review comments.

Each Slack thread is one session. A reply in the thread continues the same session.

## Updating Robin later

```sh
git pull
npm install
npx wrangler d1 migrations apply robin --remote   # only when a pull adds a migration
npm run deploy
```

## Without email

If email sending is not on for `agentrobin.online` (step 5), Robin cannot send verification emails, and new accounts stay unverified. Until you turn it on, an admin can verify an account by hand, after checking that the person owns the address:

```sh
npx wrangler d1 execute robin --remote --command "UPDATE users SET verified_at = datetime('now') WHERE email = 'name@your-company.com'"
```

**Caution:** Verify only people you know. A manual verification skips the proof that the person owns the inbox.

## Optional: Linear

1. In Linear, open **Settings** → **API** → **OAuth applications** → **New**:
   - Callback URL: `<Robin URL>/oauth/linear/callback`
   - Webhook URL: `<Robin URL>/webhooks/linear`, with **Agent session events** turned on
2. Set the secrets and deploy:

```sh
npx wrangler secret put LINEAR_CLIENT_ID
npx wrangler secret put LINEAR_CLIENT_SECRET
npx wrangler secret put LINEAR_WEBHOOK_SECRET
npm run deploy
```

3. In Robin, open **Settings** → **Linear** → **Connect Linear**.

Without these secrets, Robin runs with Slack only, and the Linear webhook answers "not configured".

## Optional: send Robin's own errors to Slack

Robin can post its own API errors to a Slack channel through an incoming webhook. When that channel is an alert channel, Robin triages its own errors.

**Caution:** Create the webhook in a separate Slack app, not in the Robin app. Robin ignores messages from its own bot, so it would never see the alerts.

1. Open <https://api.slack.com/apps> → **Create New App** → **From scratch**, for example `Robin Alerts`, in your workspace.
2. Open **Incoming Webhooks**, turn them on, and click **Add New Webhook to Workspace**. Pick the alert channel, for example `#robin-ai-test`.
3. Copy the webhook URL and save it:

```sh
npx wrangler secret put SLACK_ALERT_WEBHOOK_URL
```

4. In Robin, add the same channel under **Settings** → **Slack** → **Alert channels**, and invite Robin to it with `/invite @robin`.
5. To test, open `<Robin URL>/api/debug/test-error` while signed in. The alert shows in the channel, and Robin starts a triage in its thread.

Robin groups alerts with the same first line in one channel into one session. To test again, delete the earlier session in Robin.

## Troubleshooting

| Symptom | Check |
|---|---|
| Slack shows the request URL as not verified | `SLACK_SIGNING_SECRET` is set, and you deployed after setting it (step 8). Run `npx wrangler tail` and click **Retry** in Slack. |
| `@robin` gets no answer | Robin is invited to the channel. The Slack app is installed from Robin's setup page, not from the Slack dashboard. |
| Robin says it "could not tell which repo" | Map the channel to a repo in **Settings → Routing**, or write `repo=owner/name` in the message. |
| A snapshot build fails | The GitHub App has access to the repo. The setup command works in a clean Ubuntu VM. The error shows in the repo row. |
| No verification email | Email sending is on for `agentrobin.online` (step 5). Check the spam folder. See [Without email](#without-email). |
| A sign-in loop after a key change | `ENCRYPTION_KEY` changed. Set the old value back, or sign in again (all sessions end). |

To see live logs from the Worker:

```sh
npx wrangler tail
```

## Security notes

- `agentrobin.online` is public. Everything except the Slack and Linear webhooks needs a signed-in user whose verified email is in `ALLOWED_EMAIL_DOMAINS`. Slack and Linear sign their webhooks, and Robin checks each signature.
- Never set `DEV_MODE` in [wrangler.jsonc](wrangler.jsonc) or as a secret. It turns off sign-in on `localhost`, for local development only.
- Claude Code in the VM never gets a GitHub token. Robin pushes and opens PRs itself, with a one-hour token for one repo. Robin never merges.
