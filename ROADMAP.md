# Robin roadmap: proof that it works, frontend work, and images

This plan has three parts:

1. **Metrics and validation.** Numbers that show if Robin finds the right cause, if its work is used, and what it costs.
2. **Browser support.** Robin runs the app in its VM, looks at the pages, and checks its frontend changes before it opens a PR.
3. **Image uploads.** People attach screenshots or mockups in Slack, Linear, or the console, and Robin uses them.

Each part lists what to build, the data it needs, and how to know it works. The schedule at the end puts the parts in order.

---

## 1. Metrics and validation

### 1.1 What to measure

Measure three levels. The quality numbers are the most important.

**Quality: is Robin right?**

| Metric | How it is measured | First target |
|---|---|---|
| Triage accuracy | People mark the findings 👍 or 👎 | 70% or more 👍 |
| Eval pass rate | On a fixed set of known bugs, the findings name the correct file and function | 80% or more |
| PR merge rate | Robin's PRs that are merged | 50% or more |
| PRs merged without edits | Merged PRs with no commits added by people | Track the trend |
| PRs reverted | Merged PRs reverted within 7 days | 5% or less |

**Usefulness: does it save time?**

| Metric | How it is measured | First target |
|---|---|---|
| Time to first reply | Alert or mention to Robin's first message | Under 30 s |
| Time to findings | Alert to the posted findings (p50 and p90) | p50 under 10 min |
| Time to PR | **Shall I fix** to the opened PR (p50) | Track the trend |
| Handoff rate | **Shall I fix** clicks compared with **I will fix it** clicks | Track the trend |
| Answered without a VM | Messages the orchestrator answers itself | Track the trend |

**Reliability and cost: can it run every day?**

| Metric | How it is measured | First target |
|---|---|---|
| Session success rate | Sessions that end `done`, not `failed` | 90% or more |
| Failure reasons | `failed` sessions grouped by cause (VM start, subrequests, timeout, Claude error) | No single cause above 30% |
| Cost per session | Claude Code cost from each run's `result` event, plus orchestrator tokens, plus VM minutes | Agree on a number |
| Cost per merged PR | Total cost divided by merged PRs | Agree on a number |
| Adoption | Sessions per week by source, unique users, repeat users | Growth week over week |

### 1.2 How to collect the data

**Event table in D1.** Add one table:

```sql
CREATE TABLE events (id INTEGER PRIMARY KEY, task_id TEXT, at TEXT, kind TEXT, data TEXT);
CREATE INDEX events_kind_at ON events (kind, at);
```

The session agent (`src/task.ts`) writes one row at each of these points:

| `kind` | When | `data` |
|---|---|---|
| `session_started` | A session starts | source, kind (alert, mention), mode |
| `orchestrator_turn` | The orchestrator answers | handed to the VM or not, input and output tokens |
| `vm_started` | The VM is ready | sandbox provider, start time in ms |
| `run_finished` | A Claude Code run ends | stage, duration, turns, cost |
| `findings_posted` | Findings are posted | fix proposed or not |
| `decision` | A person decides | fix or self |
| `pr_opened` | A PR opens | repo, URL |
| `pr_outcome` | The nightly check sees a change | merged, closed, extra commits by people, reverted |
| `feedback` | A person clicks 👍 or 👎 | target (findings or answer), value |
| `session_failed` | A session fails | reason |

D1 is sufficient for this volume, and plain SQL answers every metric above. Workers Analytics Engine is an option later, if the volume grows a lot.

**Feedback buttons.** Add "Was this right? 👍 👎" under the findings and under the answers, in Slack and in the console. This uses the same path as the **Shall I fix** buttons (`onAction` in `src/ingress.ts`). For Linear, which has no buttons, a reply of "right" or "wrong" counts. Without this feedback, triage accuracy is only a guess.

**PR outcomes.** The nightly cron asks GitHub about each open or recently merged PR from Robin. It records merged or closed, commits added by people, and reverts (a later commit that reverts Robin's commit).

**Metrics page.** A new console page, `/metrics`:

- Tiles for the last 7 days: sessions, session success rate, triage accuracy, eval pass rate, PR merge rate, p50 time to findings, cost per merged PR.
- A weekly trend chart for each tile.
- A table of the latest failed sessions with their reasons, linked to each session.

### 1.3 The eval set

The eval set is the strongest proof, because it does not depend on who uses Robin in a given week.

- **Cases.** Each case is a bug with a known answer: a way to trigger it (a URL, an alert text, or a Slack message) and the expected file and function. Start with the three demo bugs in `src/demo-bugs.ts`, then add 10–15 real past incidents from your repos.
- **Run.** A weekly job (and a manual button) starts each case as a session, waits for the findings, and scores them.
- **Score.** First version: the findings must name the expected file and function. Later: an LLM judge for the explanation and the proposed fix.
- **Rule.** Run the eval after every change to the prompts, the models, or the sandbox. Do not ship a change that lowers the pass rate.

---

## 2. Browser support for frontend work

### 2.1 The problem

Today Robin edits frontend code without seeing the result. It cannot tell if a page renders, if a layout breaks, or if the browser console shows errors. So its frontend PRs are a guess, and a person must check each one by hand.

### 2.2 What to build

**A browser in the snapshot.** The snapshot build installs headless Chromium and Playwright once:

```sh
npx -y playwright install --with-deps chromium
```

Both boat.dev (full VMs) and Daytona can run headless Chromium. This adds about 300 MB to the snapshot.

**Browser tools for Claude Code.** Robin registers the Playwright MCP server (`@playwright/mcp`) for Claude Code in the VM. Claude can then open a URL, click, type, read the page, read the browser console, and take screenshots. Only the `implementer` subagent and the main session get these tools. The `triager` and `investigator` can use them read-only, to reproduce a frontend bug.

**A dev server per repo.** Add two optional repo settings next to the setup command:

- **Dev command**, for example `npm run dev -- --port 3000`.
- **Dev port**, for example `3000`.

When a run touches frontend files, Robin starts the dev server in the background and waits until the port answers.

**A check loop for frontend changes.** The `implementer` prompt gets a rule for frontend work:

1. Open the changed pages before and after the change.
2. Take a screenshot of each.
3. Check that the browser console has no new errors.
4. Fix and check again until the page looks right.

**Screenshots in the PR and the thread.** The before and after screenshots go to R2. Robin adds them to the PR description and to the session's **Changes** tab, and posts the "after" screenshot in the Slack thread.

**A preview link for people.** Robin opens the dev port on a public HTTPS URL while the session is live:

- boat.dev: `POST /sandboxes/{id}/host`.
- Daytona: the port's preview URL.

Robin posts the link in the thread, so a reviewer can click through the change before the merge. The link ends when the VM stops.

**Test accounts.** Many apps need a sign-in. Add an encrypted per-repo setting for a test account (user and password, or a test token), which Robin passes to the browser session. Use a staging or seeded account, never a real customer account.

### 2.3 Risks

| Risk | Handling |
|---|---|
| The app needs services (a database, Redis) to start | Use the repo's setup command or Docker Compose in the snapshot. boat.dev VMs run Docker; Daytona containers do not. |
| A public preview link exposes unreleased work | The link lasts only while the VM runs. Option: add a password in front of it. |
| Screenshots differ on every run (times, random data) | Compare by eye in the PR, not by pixels. |
| Browser runs make tasks longer and cost more | Start the browser only when frontend files change. |

### 2.4 How to know it works

- Frontend PR merge rate, compared with backend PRs.
- Share of frontend PRs with before and after screenshots (target: 100%).
- Frontend PRs that a reviewer sends back for a visual problem (target: going down).
- Eval cases for frontend bugs, for example "the button overlaps the text on mobile".

---

## 3. Image uploads

### 3.1 The problem

People often show a bug with a screenshot, or a wanted change with a mockup. Today Robin reads only text, so it misses this information.

### 3.2 What to build

**Collect the images.**

| Source | How |
|---|---|
| Slack | Read the files on the message from the Chat SDK. Download them with the bot token. This needs the new scope `files:read`: add it to `slack-manifest.yml` and `SLACK_SCOPES`, then reinstall the Slack app from Robin's settings. |
| Linear | Read the image links in the issue description and comments, and download them with the Linear OAuth token. |
| Console | Add drag-and-drop and paste to the composer. Upload through a new endpoint, `POST /api/tasks/:id/files`. |

**Store the images.** Save each image in R2 under `files/<session>/<name>` and record it in the session. Accept PNG, JPEG, GIF, and WebP up to 10 MB. Delete the files when the session is deleted.

**Use the images.**

- **Orchestrator:** It gets the images as image blocks in its Claude API request, so it can describe them, answer questions about them, and write a better brief for the VM.
- **VM:** Robin writes the images to `~/.robin/inputs/` before the run, and the prompt lists their paths. Claude Code can read image files with its `Read` tool.
- **Mockup to code:** With browser support (part 2), the `implementer` compares its screenshot with the mockup and adjusts until they match.

**Show the images.** The console shows attached images in the conversation and in the session details.

### 3.3 Risks

| Risk | Handling |
|---|---|
| Screenshots can show customer data | Keep the files private in R2, never in public URLs. Delete them with the session. |
| Large or many images raise cost | Limit the size and count for each message (for example 5 images). Resize large images before they go to the Claude API. |
| Slack needs a reinstall for the new scope | Plan it with the scope change, and say so in the release note. |

### 3.4 How to know it works

- Sessions with images, and their triage accuracy compared with sessions without images.
- For mockup tasks: PR merge rate, and reviewer feedback on how close the result is to the mockup.

---

## 4. Schedule

| Week | Work | Result |
|---|---|---|
| 1 | Event table, feedback buttons, Metrics page | First real numbers from daily use |
| 2 | PR outcome tracking, eval set (10–15 cases), weekly eval run | Triage accuracy and eval pass rate |
| 3 | Image uploads (console first, then Slack with `files:read`, then Linear) | Robin uses screenshots in triage |
| 4 | Browser in the snapshot, Playwright MCP, dev command and dev port settings | Robin can open and check pages |
| 5 | Frontend check loop, screenshots in PRs, preview links, test accounts | Frontend PRs with proof |
| 6 | Frontend eval cases, review of all metrics against the targets | A decision on what to improve next |

The metrics come first on purpose: they show if images and browser support really make Robin better.

## 5. Decisions needed

- The targets in part 1: accept the first targets, or set your own.
- A cost limit for each session and for each merged PR.
- The past incidents to use as eval cases, and who confirms their correct answers.
- If preview links may be public while a session runs, or if they need a password.
- Which repos get the dev command and dev port settings first.
