import { WorkflowEntrypoint, type WorkflowEvent, type WorkflowStep } from "cloudflare:workers";
import { AgentWorkflow, type AgentWorkflowEvent, type AgentWorkflowStep } from "agents/workflows";
import { shq } from "./boat";
import { sandboxFor, type Sandbox } from "./sandbox";
import { RUN_SH, doneEvent, hookToken, hookUrl, type HookTarget } from "./vmhook";
import { splitCard, type FindingsCard, type PrCard } from "./cards";
import { splitCompleteLines } from "./events";
import { getSecret, listRepos, repoDir } from "./settings";
import { botIdentity, linkPrs, openPr, repoToken } from "./github";
import { SUBAGENTS, stagePrompt, type Stage } from "./prompts";
import { reposOf, type Message, type Status, type TaskAgent, type TaskState } from "./task";

const POLL = "10 seconds";
const MAX_POLLS = 1080; // 3 hours per stage; keeps a task well under the 10,000-step limit.
const STEP = { retries: { limit: 3, delay: "5 seconds", backoff: "exponential" } } as const;

const envFile = (vars: Record<string, string>) =>
  Object.entries(vars).map(([k, v]) => `export ${k}=${shq(v)}`).join("\n") + "\n";

// Long processes in the VM. With a public URL the VM pushes its output and the workflow waits for "done",
// which costs almost no subrequests; local dev cannot be reached from the VM, so it polls instead.
async function runDetached(
  step: WorkflowStep,
  env: Env,
  boat: Sandbox,
  vm: string,
  label: string,
  command: string,
  onLines: (lines: string[]) => Promise<unknown>,
  hook: HookTarget,
) {
  if (!env.PUBLIC_URL.includes("localhost")) {
    const file = `.robin/cmd-${doneEvent(label)}.sh`;
    const pid = await step.do(`${label}:start`, STEP, async () => {
      await boat.writeFile(vm, ".robin/run.sh", RUN_SH);
      await boat.writeFile(vm, file, command);
      return boat.start(vm, `bash ~/.robin/run.sh ${shq(hookUrl(env, hook, label))} ${shq(await hookToken(env, hook, label))} ~/${file}`);
    });
    try {
      const ev = (await step.waitForEvent(`${label}:done`, { type: doneEvent(label), timeout: "3 hours" })) as any;
      return { done: true, exitCode: ev.payload.exitCode as number | null, stderr: String(ev.payload.stderr ?? "").slice(-2000) };
    } catch {
      await step.do(`${label}:kill`, () => boat.kill(vm, pid));
      throw new Error(`${label} ran longer than 3 hours and was stopped`);
    }
  }

  const pid = await step.do(`${label}:start`, STEP, () => boat.start(vm, command));
  let offset = 0;
  for (let i = 0; i < MAX_POLLS; i++) {
    const r = await step.do(`${label}:poll:${i}`, STEP, async () => {
      const st = await boat.status(vm, pid, offset);
      const done = !st.running;
      const { lines, consumedBytes } = done
        ? { lines: st.stdout.split("\n").filter((l) => l.trim()), consumedBytes: 0 }
        : splitCompleteLines(st.stdout);
      if (lines.length) await onLines(lines);
      return { offset: offset + consumedBytes, done, exitCode: st.exitCode, stderr: done ? st.stderr.slice(-2000) : "" };
    });
    offset = r.offset;
    if (r.done) return r;
    await step.sleep(`${label}:wait:${i}`, POLL);
  }
  await step.do(`${label}:kill`, () => boat.kill(vm, pid));
  throw new Error(`${label} ran longer than 3 hours and was stopped`);
}

type TaskParams = { taskId: string; followup?: Message };
type RepoInfo = { name: string; dir: string; base: string; setup: string; primary: boolean };

export class TaskWorkflow extends AgentWorkflow<TaskAgent, TaskParams> {
  async run(event: AgentWorkflowEvent<TaskParams>, step: AgentWorkflowStep) {
    const agent = this.agent;
    // A new run has a new VM, so a Claude session from an earlier run cannot be resumed.
    const s = await step.do("load", async () => {
      await agent.setStatus((await agent.info())!.status, { sessionId: undefined });
      // RPC results carry a Disposable type; the step stores a plain copy.
      return JSON.parse(JSON.stringify((await agent.info())!)) as TaskState;
    });
    const boat = await sandboxFor(this.env);
    let vm = "";
    // Older sessions stored one PR in prUrl; newer ones keep a PR per repo.
    let prs: Record<string, string> = { ...(s.prUrl && s.repo ? { [s.repo]: s.prUrl } : {}), ...(s.prs ?? {}) };
    let prTitles: Record<string, string> = { ...(s.prTitles ?? {}) }; // the console shows these as tabs
    let hasSession = false;
    // Where the session rests between turns: waiting for the fix decision, an open PR, or plain idle.
    let resting: Status = Object.keys(prs).length ? "pr_open" : "idle";
    const ready: RepoInfo[] = []; // repos checked out in the VM, in session order

    const workspace = () => ready.map((r) => `- \`${r.dir.replace("~/work/", "")}/\` — ${r.name} (base branch \`${r.base}\`)`).join("\n");
    const primaryPr = () => prs[s.repo ?? ""] ?? Object.values(prs)[0];

    const claude = async (stage: Stage, label: string, prompt: string) => {
      await step.do(`${label}:prompt`, STEP, () => boat.writeFile(vm, `.robin/prompt-${label}.md`, prompt));
      const sid = hasSession ? await step.do(`${label}:session`, async () => (await agent.info())!.sessionId ?? "") : "";
      const readOnly = stage === "triage" || stage === "docs";
      const cmd = [
        'export PATH="$HOME/.local/bin:$PATH"; set -a; . ~/.robin/claude.env; set +a; cd ~/work &&',
        `claude -p "$(cat ~/.robin/prompt-${label}.md)" --output-format stream-json --verbose --dangerously-skip-permissions`,
        sid ? `--resume ${shq(sid)}` : "",
        // Headless runs end when Claude answers; loop and scheduling tools only confuse the thread.
        `--disallowedTools ScheduleWakeup Monitor CronCreate CronDelete CronList RemoteTrigger PushNotification${readOnly ? " Edit Write NotebookEdit" : ""}`,
      ].join(" ");
      const r = await runDetached(step, this.env, boat, vm, label, cmd, (lines) => agent.ingest(label, lines), { wf: "task", id: this.workflowId, task: s.id });
      const result = await step.do(`${label}:result`, () => agent.lastResult(label));
      if (r.exitCode !== 0 && !result) throw new Error(`Claude exited with ${r.exitCode}: ${r.stderr}`);
      hasSession = true;
      return result;
    };

    const pause = (name: string) => step.do(`${name}:stop`, STEP, async () => { await boat.stop(vm); });
    const wake = (name: string) =>
      step.do(`${name}:resume`, STEP, async () => {
        await boat.resume(vm).catch(() => {}); // already running is fine
        await boat.waitReady(vm);
      });

    // Claude never sees a GitHub token: only clone, fetch, and push get one for one repo, and the file is removed right after.
    const withGit = async (repo: string, label: string, command: string) => {
      await boat.writeFile(vm, ".robin/gh.env", envFile({ GH_TOKEN: await repoToken(this.env, repo) }));
      const r = await boat.exec(vm, `chmod 600 ~/.robin/gh.env; set -a; . ~/.robin/gh.env; set +a; ${command}; ec=$?; rm -f ~/.robin/gh.env; exit $ec`, 600);
      if (r.exitCode !== 0) throw new Error(`${label} (${repo}) failed: ${r.stderr.slice(-1000)}`);
      return r.stdout;
    };
    const git = (r: RepoInfo, args: string) =>
      `cd ${r.dir} && git -c credential.helper= -c credential.helper='!f() { echo username=x-access-token; echo "password=$GH_TOKEN"; }; f' ${args}`;

    // Brings every repo of the session into the VM. Repos added mid-session (repo=owner/name) arrive here before the next turn.
    const ensureRepos = async (label: string) => {
      const want = await step.do(`${label}:repos`, async () => {
        const st = (await agent.info())!;
        const all = await listRepos(this.env);
        return reposOf(st).flatMap((name): RepoInfo[] => {
          const r = all.find((x) => x.name === name);
          return r ? [{ name, dir: repoDir(name), base: st.bases?.[name] ?? r.base_branch, setup: r.setup_command, primary: name === s.repo }] : [];
        });
      });
      for (const r of want) {
        if (ready.some((x) => x.name === r.name)) continue;
        if (!r.primary) {
          await step.do(`${label}:clone:${r.name}`, STEP, () =>
            withGit(r.name, "git clone",
              `[ -d ${r.dir}/.git ] || (git clone --branch ${shq(r.base)} "https://x-access-token:$GH_TOKEN@github.com/${r.name}.git" ${r.dir} && git -C ${r.dir} remote set-url origin https://github.com/${r.name}.git)`),
          );
          if (r.setup.trim()) {
            const out = await runDetached(step, this.env, boat, vm, `${label}:setup:${r.name}`, `cd ${r.dir} && (${r.setup}) 2>&1`, async () => {}, { wf: "task", id: this.workflowId });
            if (out.exitCode !== 0) await step.do(`${label}:setup-warn:${r.name}`, () => agent.say(`The setup command for \`${r.name}\` failed (exit ${out.exitCode}). I will continue, but its tests may not run.`));
          }
        }
        // Continue the session branch if it was pushed before; otherwise start from the base branch.
        await step.do(`${label}:checkout:${r.name}`, STEP, async () => {
          await withGit(r.name, "git fetch", git(r, "fetch origin"));
          const c = await boat.exec(vm, `cd ${r.dir} && (git checkout -B ${shq(s.branch)} origin/${shq(s.branch)} 2>/dev/null || git checkout -B ${shq(s.branch)} origin/${shq(r.base)})`, 60);
          if (c.exitCode !== 0) throw new Error(`git checkout (${r.name}) failed: ${c.stderr.slice(-1000)}`);
        });
        ready.push(r);
      }
    };

    // Pushes every repo with new commits, opens a PR where there is none, and links the PRs to each other.
    const publish = async (label: string, out: string, titleFromOutput: boolean) => {
      const pushed = await step.do(`${label}:push`, STEP, async () => {
        const names: string[] = [];
        for (const r of ready) {
          const n = await boat.exec(vm, `cd ${r.dir} && git rev-list --count origin/${shq(r.base)}..HEAD`, 30);
          if (Number(n.stdout.trim()) === 0) continue;
          await withGit(r.name, "git push", git(r, `push -u origin ${shq(s.branch)}`));
          names.push(r.name);
        }
        return names;
      });
      const missing = pushed.filter((n) => !prs[n]);
      if (missing.length) {
        const opened = await step.do(`${label}:prs`, STEP, async () => {
          // Claude's final fix message: first line is the PR title, the rest is the body.
          const [first, ...rest] = (out || s.title).trim().split("\n");
          const title = titleFromOutput ? first.replace(/^#+\s*|\*\*/g, "").slice(0, 120) || s.title : s.title;
          const body = `${titleFromOutput ? rest.join("\n").trim() : `Follow-up changes for: ${s.title}`}\n\n---\nOpened by Robin from ${s.source}. Session: ${this.env.PUBLIC_URL}/s/${encodeURIComponent(s.id)}`;
          const made: Record<string, string> = {};
          const titles: Record<string, string> = {};
          for (const name of missing) {
            const r = ready.find((x) => x.name === name)!;
            made[name] = await openPr(this.env, name, { head: s.branch, base: r.base, title, body });
          }
          const all = { ...prs, ...made };
          if (Object.keys(all).length > 1) await linkPrs(this.env, all);
          for (const name of missing) titles[name] = title;
          return { made, titles };
        });
        prs = { ...prs, ...opened.made };
        prTitles = { ...prTitles, ...opened.titles };
      }
      return pushed;
    };
    const prList = (names: string[]) => names.map((n) => `- ${n}: ${prs[n]}`).join("\n");

    try {
      const primary = await step.do("repo", async () => {
        const r = (await listRepos(this.env)).find((x) => x.name === s.repo);
        if (!r?.snapshot) throw new Error(`Repo ${s.repo} has no snapshot`);
        return r;
      });

      vm = await step.do("vm", STEP, async () => {
        const id = await boat.create({ from: primary.snapshot!, ttlSeconds: null, name: `robin-${s.branch}`, idempotencyKey: this.workflowId });
        await boat.waitReady(id);
        return id;
      });
      await step.do("vm:save", () => agent.setStatus(s.status, { vmId: vm, live: true }));

      await step.do("prepare", STEP, async () => {
        await boat.writeFile(vm, ".robin/claude.env", envFile({ CLAUDE_CODE_OAUTH_TOKEN: await getSecret(this.env, "claude_token") }));
        await boat.exec(vm, "chmod 600 ~/.robin/claude.env", 30);
        for (const [name, body] of Object.entries(SUBAGENTS)) await boat.writeFile(vm, `.claude/agents/${name}.md`, body);
        // The snapshot has the primary repo at ~/repo; every repo lives under ~/work so Claude sees them side by side.
        // A plain address like robin@users.noreply.github.com belongs to a real GitHub user.
        const bot = await botIdentity(this.env, primary.name);
        const r = await boat.exec(
          vm,
          `mkdir -p ~/work && ln -sfn ~/repo ${repoDir(primary.name)} && git config --global user.name ${shq(bot.name)} && git config --global user.email ${shq(bot.email)}`,
          30,
        );
        if (r.exitCode !== 0) throw new Error(`workspace setup failed: ${r.stderr.slice(-1000)}`);
      });
      await ensureRepos("prepare");

      const o = () => ({ report: s.report, branch: s.branch, title: s.title, workspace: workspace() });

      const fix = async (label: string) => {
        await step.do(`${label}:begin`, () => agent.setStatus("fixing"));
        // The card block is for the thread only; the PR gets the report above it.
        const { text: out, card } = splitCard<PrCard>(await claude("fix", label, stagePrompt("fix", { ...o(), triaged: hasSession })));
        const pushed = await publish(label, out, true);
        if (!pushed.length) {
          await step.do(`${label}:none`, () => agent.say(`${out || "The fix run ended with no summary."}\n\nI made no commits, so there is nothing to open a PR for.`));
          resting = Object.keys(prs).length ? "pr_open" : "idle";
          return;
        }
        await step.do(`${label}:post`, () => agent.postPr(out, card, pushed.map((n) => ({ repo: n, url: prs[n] }))));
        resting = "pr_open";
      };

      const chat = async (label: string, m: Message) => {
        await step.do(`${label}:begin`, () => agent.setStatus("working"));
        const review = m.intent === "review";
        const out = await claude(review ? "review" : "chat", label, stagePrompt(review ? "review" : "chat", { ...o(), comments: m.text, author: m.author }));
        // Once the session has PRs, follow-up commits go out at once (and a newly touched repo gets its own PR).
        const pushed = Object.keys(prs).length ? await publish(label, out, false) : [];
        await step.do(`${label}:post`, () => agent.say(`${out || "Done."}${pushed.length ? `\n\nPushed to:\n${prList(pushed)}` : ""}`));
      };

      // Read-only: the triager and the investigator, then findings. The fix buttons show only when the findings propose a change.
      const triage = async (label: string, report: string) => {
        // The first turn's status was set when the session started; a follow-up sets it here.
        if (label !== "triage") await step.do(`${label}:begin`, () => agent.setStatus("triaging"));
        const { text: raw, card } = splitCard<FindingsCard>(await claude("triage", label, stagePrompt("triage", { ...o(), report })));
        // The card says if a fix would help; older runs used a FIX: yes line.
        const fixable = card?.fixable ?? /^\s*FIX:\s*yes\s*$/im.test(raw);
        const findings = raw.replace(/^\s*FIX:\s*(yes|no)\s*$/gim, "").trim();
        resting = fixable ? "awaiting_decision" : Object.keys(prs).length ? "pr_open" : "idle";
        await step.do(`${label}:post`, async () => {
          await agent.postFindings(findings, card, fixable);
          await agent.setStatus(resting, { findings });
        });
      };

      const handle = async (m: Message, label: string) => {
        await ensureRepos(label);
        if (m.intent === "self") {
          await step.do(`${label}:self`, () => agent.say(`OK, ${m.author} has it. I am still here if you have questions.`));
          resting = "declined";
        } else if (m.intent === "fix") {
          await fix(label);
        } else if (m.intent === "investigate") {
          await triage(label, `${s.report}\n\nFollow-up from ${m.author}:\n${m.text}`);
        } else {
          await chat(label, m);
        }
        await step.do(`${label}:rest`, () => agent.setStatus(resting, { prs, prTitles, prUrl: primaryPr() }));
      };

      // First turn: a follow-up on an ended session, or the work the session was opened for.
      if (event.payload.followup) {
        await handle(event.payload.followup, "turn-0");
      } else if (s.mode === "docs") {
        const answer = await claude("docs", "docs", stagePrompt("docs", o()));
        await step.do("docs:post", async () => {
          await agent.say(answer || "I found no answer.");
          await agent.setStatus("idle");
        });
      } else if (s.mode === "triage") {
        await triage("triage", s.report);
      } else {
        await fix("fix");
        await step.do("fix:rest", () => agent.setStatus(resting, { prs, prTitles, prUrl: primaryPr() }));
      }

      // The conversation: every message continues the same Claude session in the same VM.
      for (let n = 1; n <= 200; n++) {
        await pause(`turn-${n}`);
        let m: Message;
        try {
          m = ((await step.waitForEvent(`turn-${n}:wait`, { type: "message", timeout: "14 days" })) as any).payload;
        } catch {
          break; // quiet for 14 days
        }
        if (m.intent === "close") break;
        await wake(`turn-${n}`);
        await handle(m, `turn-${n}`);
      }
      return await this.finish(step, agent, boat, vm, "done");
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      await step.do("fail", async () => {
        await agent.say(`I stopped because of an error: \`${msg.slice(0, 500)}\``).catch(() => {});
        await agent.setStatus("failed", { error: msg });
      });
      return await this.finish(step, agent, boat, vm, "failed");
    }
  }

  private async finish(step: AgentWorkflowStep, agent: TaskWorkflow["agent"], boat: Sandbox, vm: string, status: "done" | "failed") {
    // Save the diff first, so the Changes tab still works after the VM is gone.
    if (vm) await step.do("finish:diff", STEP, () => agent.captureDiff().catch(() => {}));
    await step.do("finish", STEP, async () => {
      if (vm) await boat.delete(vm).catch(() => {});
      await agent.archive();
      await agent.setStatus(status, { vmId: undefined, live: false });
    });
    return { status };
  }
}

// Nightly (and on demand from Setup): clone, install, save a VM snapshot that tasks fork from.
export class SnapshotWorkflow extends WorkflowEntrypoint<Env, { repo: string }> {
  async run(event: WorkflowEvent<{ repo: string }>, step: WorkflowStep) {
    const repo = await step.do("repo", async () => {
      const r = (await listRepos(this.env)).find((x) => x.name === event.payload.repo);
      if (!r) throw new Error(`Unknown repo ${event.payload.repo}`);
      return r;
    });
    const boat = await sandboxFor(this.env);
    const vm = await step.do("vm", STEP, async () => {
      const id = await boat.create({ ttlSeconds: 2 * 3600, name: `robin-snapshot-${repo.name.replace("/", "-")}`, idempotencyKey: event.instanceId });
      await boat.waitReady(id);
      return id;
    });
    let ref = "";
    try {
      await step.do("clone", STEP, async () => {
        await boat.writeFile(vm, ".robin/gh.env", envFile({ GH_TOKEN: await repoToken(this.env, repo.name) }));
        const r = await boat.exec(
          vm,
          `set -a; . ~/.robin/gh.env; set +a; rm -rf ~/repo && ` +
            `git clone --branch ${shq(repo.base_branch)} "https://x-access-token:$GH_TOKEN@github.com/${repo.name}.git" ~/repo && ` +
            `git -C ~/repo remote set-url origin https://github.com/${repo.name}.git`,
          600,
        );
        if (r.exitCode !== 0) throw new Error(`clone failed: ${r.stderr.slice(-1000)}`);
      });
      // boat.dev images ship Claude Code; Daytona's default image does not.
      await step.do("claude-code", STEP, async () => {
        const r = await boat.exec(vm, 'export PATH="$HOME/.local/bin:$PATH"; command -v claude >/dev/null || curl -fsSL https://claude.ai/install.sh | bash', 600);
        if (r.exitCode !== 0) throw new Error(`Claude Code install failed: ${r.stderr.slice(-1000)}`);
      });
      if (repo.setup_command.trim()) {
        const r = await runDetached(step, this.env, boat, vm, "setup", `cd ~/repo && (${repo.setup_command}) 2>&1`, async () => {}, { wf: "snapshot", id: event.instanceId });
        if (r.exitCode !== 0) throw new Error(`setup command failed with exit code ${r.exitCode}`);
      }
      await step.do("scrub", STEP, () => boat.exec(vm, "rm -f ~/.robin/gh.env; history -c || true", 30));

      // Named inside the step, so a replay after a sleep keeps the same name.
      ref = await step.do("save", STEP, () => boat.saveSnapshot(vm, `robin-${repo.name.replace("/", "-")}-${Date.now()}`));
      for (let i = 0; i < 120; i++) {
        const st = await step.do(`save:poll:${i}`, () => boat.snapshotStatus(ref));
        if (st === "ready") break;
        if (st === "failed") throw new Error(`snapshot ${ref} is ${st}`);
        await step.sleep(`save:wait:${i}`, "15 seconds");
      }
      await step.do("record", async () => {
        await this.env.DB.prepare("UPDATE repos SET snapshot = ?, snapshot_at = ? WHERE name = ?")
          .bind(ref, new Date().toISOString(), repo.name)
          .run();
        if (repo.snapshot) await boat.deleteSnapshot(repo.snapshot);
      });
      return { snapshot: ref };
    } finally {
      // A kept sandbox is the snapshot itself (boat.dev trial); delete it only when it is not.
      if (ref !== `sandbox:${vm}`) await step.do("cleanup", () => boat.delete(vm).catch(() => {}));
    }
  }
}
