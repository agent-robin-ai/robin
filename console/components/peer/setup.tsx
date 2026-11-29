import { useEffect, useMemo, useState, type ReactNode } from "react";
import { toast } from "sonner";
import { Check, ChevronDown, ChevronsUpDown, Copy, FolderGit2, Hash, KeyRound, Loader2, Lock, RefreshCw, Sparkles, Split, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Checkbox } from "@/components/ui/checkbox";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from "@/components/ui/command";
import { api, useApi, type Repo, type SetupState } from "@/lib/api";
import { age } from "@/lib/format";
import { cn } from "@/lib/utils";
import { GitHubIcon, LinearIcon, SandboxIcon, SlackIcon } from "./brand";

type Props = { setup: SetupState; reload: () => void };

const run = async (p: Promise<unknown>, ok: string, reload?: () => void) => {
  try {
    await p;
    toast.success(ok);
    reload?.();
    return true;
  } catch (e) {
    toast.error((e as Error).message);
    return false;
  }
};

// ---------------- The checklist ----------------

type Item = { key: string; icon: ReactNode; title: string; summary: string; done: boolean; optional?: boolean; body: ReactNode };

function items(s: SetupState, reload: () => void): Item[] {
  const list: Item[] = [
    {
      key: "github", icon: <GitHubIcon className="size-3.5" />, title: "GitHub", done: !!s.github.account,
      summary: s.github.account ? `Installed on ${s.github.account}` : "Install the GitHub App so Robin can read code and open PRs",
      body: <GitHubSetup setup={s} reload={reload} />,
    },
    {
      key: "agent", icon: <KeyRound className="size-3.5" />, title: "Claude Code", done: s.secrets.claude_token,
      summary: s.secrets.claude_token ? "Token saved" : "Add the token that Robin runs Claude Code with",
      body: <CredentialsSetup setup={s} reload={reload} />,
    },
    {
      key: "orchestrator", icon: <Sparkles className="size-3.5" />, title: "Orchestrator", optional: true,
      done: s.secrets.anthropic_api_key || s.orchestrator.envKey,
      summary: s.secrets.anthropic_api_key || s.orchestrator.envKey
        ? `${MODELS[s.orchestrator.model] ?? s.orchestrator.model}${s.secrets.anthropic_api_key ? "" : " · key from the Worker secret"}${s.orchestrator.lastUsed ? ` · last answered ${age(s.orchestrator.lastUsed)} ago` : ""}`
        : "Answer greetings and code questions without starting a VM",
      body: <OrchestratorSetup setup={s} reload={reload} />,
    },
    {
      key: "sandbox", icon: <SandboxIcon provider={s.sandbox.provider} className="size-3.5" />, title: "Sandbox",
      done: s.secrets[SANDBOXES[s.sandbox.provider].secret],
      summary: `${SANDBOXES[s.sandbox.provider].name}${s.secrets[SANDBOXES[s.sandbox.provider].secret] ? " · API key saved" : " · add the API key"}`,
      body: <SandboxSetup setup={s} reload={reload} />,
    },
    {
      key: "repos", icon: <FolderGit2 className="size-3.5" />, title: "Repositories", done: s.repos.some((r) => r.snapshot),
      summary: s.repos.length ? `${s.repos.length} repo${s.repos.length > 1 ? "s" : ""}${s.repos.some((r) => r.snapshot) ? "" : " · snapshot not ready"}` : "Pick the repos Robin works on",
      body: <ReposSetup setup={s} reload={reload} />,
    },
    {
      key: "slack", icon: <SlackIcon className="size-3.5" />, title: "Slack", done: !!s.slack.team, optional: !!s.linear.org,
      summary: s.slack.team ? `Connected${s.alertChannels.length ? ` · ${s.alertChannels.length} alert channel${s.alertChannels.length > 1 ? "s" : ""}` : ""}` : "Mentions and alert channels",
      body: <SlackSetup setup={s} reload={reload} />,
    },
    {
      key: "linear", icon: <LinearIcon className="size-3.5" />, title: "Linear", done: !!s.linear.org, optional: !!s.slack.team,
      summary: s.linear.org ? "Connected" : "Mention or assign Robin on issues",
      body: <LinearSetup setup={s} reload={reload} />,
    },
  ];
  // Routing only matters when Robin has to choose between repos.
  if (s.repos.length > 1 && (s.slack.team || s.linear.org)) {
    const routed = s.repos.some((r) => r.slack_channels.length || r.linear_teams.length);
    list.push({
      key: "routing", icon: <Split className="size-3.5" />, title: "Routing", done: routed, optional: true,
      summary: routed ? "Channels and teams mapped to repos" : "Tell Robin which repo each channel or team talks about",
      body: <RoutingSetup setup={s} reload={reload} />,
    });
  }
  return list;
}

// The steps without their forms, for the sidebar checklist.
export const setupSteps = (s: SetupState) => items(s, () => {}).map(({ key, title, done, optional, icon }) => ({ key, title, done, optional, icon }));

export function SetupList({ setup, reload, focus }: Props & { focus?: string }) {
  const list = items(setup, reload);
  const [open, setOpen] = useState<string | null>(() => focus ?? list.find((i) => !i.done && !i.optional)?.key ?? null);
  const done = list.filter((i) => i.done).length;
  return (
    <div>
      <p className="mb-2 text-[12px] text-muted-foreground">{done} of {list.length} done</p>
      <ul className="divide-y rounded-xl border bg-background">
        {list.map((it, n) => (
          <li key={it.key} id={it.key} className="scroll-mt-16">
            <button onClick={() => setOpen(open === it.key ? null : it.key)} className="flex w-full items-center gap-3 px-4 py-3 text-left">
              <span className={cn("grid size-5 shrink-0 place-items-center rounded-full border text-[11px]", it.done ? "border-foreground bg-foreground text-background" : "text-muted-foreground")}>
                {it.done ? <Check className="size-3" strokeWidth={3} /> : n + 1}
              </span>
              <span className="min-w-0 flex-1">
                <span className="flex items-center gap-1.5 text-[14px] font-medium">
                  {it.icon}
                  {it.title}
                  {it.optional && !it.done && <span className="text-[12px] font-normal text-muted-foreground">optional</span>}
                </span>
                <span className="block truncate text-[12px] text-muted-foreground">{it.summary}</span>
              </span>
              <ChevronDown className={cn("size-4 shrink-0 text-muted-foreground transition-transform", open === it.key && "rotate-180")} />
            </button>
            {open === it.key && <div className="px-4 pb-4 pl-12">{it.body}</div>}
          </li>
        ))}
      </ul>
    </div>
  );
}

// ---------------- Pieces ----------------

const Note = ({ children }: { children: ReactNode }) => <p className="text-[12px] leading-relaxed text-muted-foreground">{children}</p>;
const Code = ({ children }: { children: ReactNode }) => <code className="rounded bg-muted px-1 py-px font-mono text-[11px]">{children}</code>;

function NotConfigured({ vars }: { vars: string[] }) {
  return (
    <Note>
      The server is missing {vars.map((v, i) => <span key={v}>{i > 0 && ", "}<Code>{v}</Code></span>)}. Set {vars.length > 1 ? "them" : "it"} with <Code>wrangler secret put</Code> (or in <Code>.dev.vars</Code> locally), then reload this page.
    </Note>
  );
}

function CopyField({ label, value }: { label: string; value: string }) {
  return (
    <div className="space-y-1">
      <Note>{label}</Note>
      <div className="flex gap-1.5">
        <Input readOnly value={value} className="h-8 font-mono text-[12px] md:text-[12px]" />
        <Button size="icon-sm" variant="outline" aria-label="Copy" onClick={() => navigator.clipboard.writeText(value).then(() => toast.success("Copied"))}>
          <Copy />
        </Button>
      </div>
    </div>
  );
}

function Connect({ icon, connected, href, label }: { icon: ReactNode; connected: boolean; href: string; label: string }) {
  return (
    <Button size="sm" variant={connected ? "outline" : "default"} asChild>
      <a href={href}>{icon} {connected ? "Reconnect" : label}</a>
    </Button>
  );
}

// ---------------- Sections ----------------

export function GitHubSetup({ setup }: Props) {
  if (!setup.github.configured) return <NotConfigured vars={["GITHUB_APP_ID", "GITHUB_APP_PRIVATE_KEY", "GITHUB_APP_SLUG"]} />;
  return (
    <div className="space-y-3">
      <Note>An organization admin installs the app and picks the repos. Robin gets a token for one repo at a time, and each token expires after one hour.</Note>
      <Connect icon={<GitHubIcon />} connected={!!setup.github.account} href="/oauth/github/start" label="Install on GitHub" />
    </div>
  );
}

function SecretField({ k, label, help, set, reload }: { k: keyof SetupState["secrets"]; label: string; help: ReactNode; set: boolean; reload: () => void }) {
  const [v, setV] = useState("");
  const [busy, setBusy] = useState(false);
  const save = async () => {
    setBusy(true);
    if (await run(api("/setup/secret", { body: { key: k, value: v } }), `${label} saved`, reload)) setV("");
    setBusy(false);
  };
  return (
    <div className="space-y-1.5">
      <p className="text-[13px] font-medium">
        {label} {set && <span className="ml-1 text-[12px] font-normal text-muted-foreground">· saved</span>}
      </p>
      <div className="flex gap-2">
        <Input type="password" autoComplete="off" value={v} onChange={(e) => setV(e.target.value)} onKeyDown={(e) => e.key === "Enter" && v.trim() && save()} placeholder={set ? "Paste a new value to replace it" : "Paste here"} className="h-8 font-mono text-[12px] md:text-[12px]" />
        <Button size="sm" onClick={save} disabled={!v.trim() || busy}>{busy && <Loader2 className="animate-spin" />} Save</Button>
      </div>
      <Note>{help}</Note>
    </div>
  );
}

export function CredentialsSetup({ setup, reload }: Props) {
  return (
    <div className="space-y-4">
      <SecretField
        k="claude_token" label="Claude Code token" set={setup.secrets.claude_token} reload={reload}
        help={<>On a machine signed in to the team seat that Robin uses, run <Code>claude setup-token</Code>. Robin encrypts the token and never shows it again.</>}
      />
    </div>
  );
}

const MODELS: Record<string, string> = { "claude-sonnet-5-5": "Sonnet 5.5", "claude-haiku-5-5": "Haiku 5.5" };

export function OrchestratorSetup({ setup, reload }: Props) {
  const pick = (model: string) => model !== setup.orchestrator.model && run(api("/setup/orchestrator", { body: { model } }), `Orchestrator: ${MODELS[model]}`, reload);
  return (
    <div className="space-y-4">
      <Note>
        The orchestrator reads every message first. It answers greetings and questions about the code itself (it reads code through the GitHub App), and starts a VM only for investigations, fixes, and builds. It uses the Claude API, billed per token, separately from the Claude Code seat. Without a key, every message goes to a VM.
      </Note>
      <SecretField
        k="anthropic_api_key" label="Claude API key" set={setup.secrets.anthropic_api_key} reload={reload}
        help={<>Create one in the <a className="underline underline-offset-2" href="https://platform.claude.com/settings/keys" target="_blank" rel="noreferrer">Claude Console</a> → <b>API keys</b>. Robin checks the key before it saves it.{setup.orchestrator.envKey && !setup.secrets.anthropic_api_key ? " The ANTHROPIC_API_KEY Worker secret is in use until you save a key here." : ""}</>}
      />
      <div className="space-y-1.5">
        <p className="text-[13px] font-medium">Model</p>
        <div role="radiogroup" aria-label="Orchestrator model" className="grid grid-cols-2 gap-2">
          {Object.entries(MODELS).map(([id, name]) => (
            <button key={id} role="radio" aria-checked={setup.orchestrator.model === id} onClick={() => pick(id)}
              className={cn("rounded-lg border p-2.5 text-left transition-colors hover:bg-muted/50", setup.orchestrator.model === id && "border-ring ring-3 ring-ring/20")}>
              <span className="block text-[13px] font-medium">{name}</span>
              <span className="block text-[12px] text-muted-foreground">{id === "claude-sonnet-5-5" ? "Better answers and briefs. The default." : "Faster and cheaper for simple questions."}</span>
            </button>
          ))}
        </div>
      </div>
      {setup.orchestrator.model === "claude-sonnet-5-5" && (
        <label className="flex items-start gap-2.5 text-[13px]">
          <Checkbox
            className="mt-0.5"
            checked={setup.orchestrator.quick}
            onCheckedChange={(v) => run(api("/setup/orchestrator", { body: { quick: v === true } }), v === true ? "Quick first reply on" : "Quick first reply off", reload)}
          />
          <span>
            <span className="font-medium">Quick first reply</span>
            <span className="block text-[12px] text-muted-foreground">Sonnet skips thinking before its first answer and thinks only between tool calls. The first words come about 1–2 s sooner; answers to hard questions can be thinner.</span>
          </span>
        </label>
      )}
    </div>
  );
}

const SANDBOXES = {
  boat: {
    name: "boat.dev", secret: "boat_api_key", blurb: "Full Ubuntu VMs with Docker. Claude Code is preinstalled.",
    help: <>Run <Code>boat api-key create robin</Code>, or create one in the <a className="underline underline-offset-2" href="https://boat.dev/dashboard" target="_blank" rel="noreferrer">boat.dev dashboard</a>.</>,
  },
  daytona: {
    name: "Daytona", secret: "daytona_api_key", blurb: "Fast sandboxes. Robin installs Claude Code in the snapshot.",
    help: <>Create one in the <a className="underline underline-offset-2" href="https://app.daytona.io/dashboard/keys" target="_blank" rel="noreferrer">Daytona dashboard</a> → <b>API Keys</b>, with the sandbox and snapshot permissions.</>,
  },
} as const;

export function SandboxSetup({ setup, reload }: Props) {
  const current = setup.sandbox.provider;
  const pick = async (provider: keyof typeof SANDBOXES) => {
    if (provider === current) return;
    // Snapshots belong to one provider, so the server clears them on a switch.
    if (setup.repos.some((r) => r.snapshot) && !confirm(`Switch to ${SANDBOXES[provider].name}? Robin will need a new snapshot of each repo.`)) return;
    await run(api("/setup/sandbox", { body: { provider } }), `Sandbox: ${SANDBOXES[provider].name}`, reload);
  };
  const p = SANDBOXES[current];
  return (
    <div className="space-y-4">
      <div role="radiogroup" aria-label="Sandbox provider" className="grid grid-cols-2 gap-2">
        {(Object.keys(SANDBOXES) as (keyof typeof SANDBOXES)[]).map((id) => (
          <button
            key={id} role="radio" aria-checked={id === current} onClick={() => pick(id)}
            className={cn("flex flex-col gap-1.5 rounded-lg border p-3 text-left transition-colors hover:bg-muted/50", id === current && "border-ring ring-3 ring-ring/20")}
          >
            <span className="flex items-center gap-2 text-[13px] font-medium"><SandboxIcon provider={id} className="size-4" /> {SANDBOXES[id].name}</span>
            <span className="text-[12px] leading-snug text-muted-foreground">{SANDBOXES[id].blurb}</span>
          </button>
        ))}
      </div>
      <SecretField key={current} k={p.secret} label={`${p.name} API key`} set={setup.secrets[p.secret]} reload={reload} help={p.help} />
    </div>
  );
}

function SnapshotStatus({ repo, onDone }: { repo: Repo; onDone: () => void }) {
  // Poll only while a build runs; a rebuild gives the repo a new job and polls again.
  const [ended, setEnded] = useState(false);
  useEffect(() => setEnded(false), [repo.snapshot_job]);
  const { data } = useApi<{ status: string; error: string | null }>(repo.snapshot_job ? `/repos/${encodeURIComponent(repo.name)}/snapshot` : null, ended ? undefined : 3000);
  const running = data && ["queued", "running", "waiting", "paused"].includes(data.status);
  useEffect(() => {
    if (data && !running) setEnded(true);
    if (data?.status === "complete") onDone();
  }, [data?.status]);
  if (running) return <span className="inline-flex items-center gap-1 text-[12px] text-muted-foreground"><Loader2 className="size-3 animate-spin" /> Building snapshot…</span>;
  if (data?.status === "errored") return <span className="text-[12px] text-destructive" title={data.error ?? ""}>Snapshot failed{data.error ? `: ${data.error.slice(0, 80)}` : ""}</span>;
  if (repo.snapshot_at) return <span className="text-[12px] text-muted-foreground">Snapshot {age(repo.snapshot_at)} ago</span>;
  return <span className="text-[12px] text-muted-foreground">No snapshot yet</span>;
}

export function ReposSetup({ setup, reload }: Props) {
  const installed = !!setup.github.account;
  const { data: available, error } = useApi<{ name: string; defaultBranch: string }[]>(installed ? "/github/repos" : null);
  const [pick, setPick] = useState<string[]>([]);
  const [cmd, setCmd] = useState("");
  const [busy, setBusy] = useState(false);
  const known = new Set(setup.repos.map((r) => r.name));

  const add = async () => {
    setBusy(true);
    for (const name of pick) {
      if (await run(api("/repos", { body: { name, setup_command: cmd } }), `Added ${name}`)) {
        await run(api(`/repos/${encodeURIComponent(name)}/snapshot`, { body: {} }), `Building a snapshot of ${name}`);
      }
    }
    setPick([]);
    setBusy(false);
    reload();
  };

  if (!installed) return <Note>Install the GitHub App first.</Note>;

  return (
    <div className="space-y-3">
      {setup.repos.length > 0 && (
        <ul className="divide-y rounded-lg border">
          {setup.repos.map((r) => (
            <li key={r.name} className="flex items-center gap-2 px-3 py-2">
              <div className="min-w-0 flex-1">
                <p className="truncate font-mono text-[12px]">{r.name}</p>
                <SnapshotStatus repo={r} onDone={reload} />
              </div>
              <Button size="icon-sm" variant="ghost" title="Rebuild snapshot" aria-label="Rebuild snapshot" onClick={() => run(api(`/repos/${encodeURIComponent(r.name)}/snapshot`, { body: {} }), "Snapshot build started", reload)}>
                <RefreshCw />
              </Button>
              <Button size="icon-sm" variant="ghost" title="Remove" aria-label="Remove" onClick={() => confirm(`Remove ${r.name} from Robin?`) && run(api(`/repos/${encodeURIComponent(r.name)}`, { method: "DELETE" }), "Removed", reload)}>
                <Trash2 />
              </Button>
            </li>
          ))}
        </ul>
      )}
      {error && <p className="text-[12px] text-destructive">{error.message}</p>}
      <MultiSelect
        placeholder={available ? "Add repos from the installation…" : "Loading repos…"}
        options={(available ?? []).filter((r) => !known.has(r.name)).map((r) => ({ value: r.name, label: r.name, hint: r.defaultBranch }))}
        value={pick}
        onChange={setPick}
        mono
      />
      {pick.length > 0 && (
        <div className="flex gap-2">
          <Input value={cmd} onChange={(e) => setCmd(e.target.value)} placeholder="Setup command, e.g. npm ci (optional)" className="h-8 font-mono text-[12px] md:text-[12px]" />
          <Button size="sm" onClick={add} disabled={busy}>{busy && <Loader2 className="animate-spin" />} Add</Button>
        </div>
      )}
      <Note>Robin builds a snapshot of each repo with its dependencies, so a session starts in seconds. Snapshots refresh every night.</Note>
    </div>
  );
}

type Channel = { id: string; name: string; isPrivate: boolean; isMember: boolean };
type Team = { key: string; name: string };

export function SlackSetup({ setup, reload }: Props) {
  const connected = !!setup.slack.team;
  const { data: channels, error } = useApi<Channel[]>(connected ? "/slack/channels" : null);
  const [alerts, setAlerts] = useState<string[]>(setup.alertChannels);
  useEffect(() => setAlerts(setup.alertChannels), [setup.alertChannels.join()]);
  if (!setup.slack.configured) return <NotConfigured vars={["SLACK_CLIENT_ID", "SLACK_CLIENT_SECRET", "SLACK_SIGNING_SECRET"]} />;
  const missing = alerts.filter((id) => channels?.find((c) => c.id === id && !c.isMember));
  return (
    <div className="space-y-3">
      <Connect icon={<SlackIcon />} connected={connected} href="/oauth/slack/start" label="Add to Slack" />
      {connected && (
        <div className="space-y-1.5">
          <p className="text-[13px] font-medium">Alert channels</p>
          <Note>Robin investigates every new message in these channels, for example posts from Sentry or Datadog.</Note>
          {error && <p className="text-[12px] text-destructive">{error.message}</p>}
          <div className="flex gap-2">
            <div className="min-w-0 flex-1">
              <MultiSelect
                placeholder={channels ? "Pick channels…" : "Loading channels…"}
                options={(channels ?? []).map((c) => ({ value: c.id, label: c.name, icon: c.isPrivate ? Lock : Hash }))}
                value={alerts}
                onChange={setAlerts}
              />
            </div>
            <Button size="sm" disabled={alerts.join() === setup.alertChannels.join()} onClick={() => run(api("/setup/alert-channels", { body: { channels: alerts } }), "Alert channels saved", reload)}>Save</Button>
          </div>
          {missing.length > 0 && <Note>Invite @robin to {missing.map((id) => `#${channels?.find((c) => c.id === id)?.name}`).join(", ")} so it can read them.</Note>}
        </div>
      )}
      <CopyField label="Request URL for the Slack app (Event Subscriptions and Interactivity)" value={setup.webhookUrls.slack} />
    </div>
  );
}

export function LinearSetup({ setup }: Props) {
  if (!setup.linear.configured) return <NotConfigured vars={["LINEAR_CLIENT_ID", "LINEAR_CLIENT_SECRET", "LINEAR_WEBHOOK_SECRET"]} />;
  return (
    <div className="space-y-3">
      <Connect icon={<LinearIcon />} connected={!!setup.linear.org} href="/oauth/linear/start" label="Connect Linear" />
      <CopyField label="Webhook URL for the Linear app (turn on Agent session events)" value={setup.webhookUrls.linear} />
    </div>
  );
}

export function RoutingSetup({ setup, reload }: Props) {
  const { data: channels } = useApi<Channel[]>(setup.slack.team ? "/slack/channels" : null);
  const { data: teams } = useApi<Team[]>(setup.linear.org ? "/linear/teams" : null);
  return (
    <div className="space-y-3">
      <Note>When a message comes from a mapped channel or team, Robin uses that repo. Otherwise people can write <Code>repo=owner/name</Code>.</Note>
      <ul className="divide-y rounded-lg border">
        {setup.repos.map((r) => (
          <RouteRow key={r.name} repo={r} reload={reload}
            channels={(channels ?? []).map((c) => ({ value: c.id, label: c.name, icon: c.isPrivate ? Lock : Hash }))}
            teams={(teams ?? []).map((t) => ({ value: t.key, label: t.name, hint: t.key }))}
            showSlack={!!setup.slack.team} showLinear={!!setup.linear.org} />
        ))}
      </ul>
    </div>
  );
}

function RouteRow({ repo, channels, teams, showSlack, showLinear, reload }: { repo: Repo; channels: Option[]; teams: Option[]; showSlack: boolean; showLinear: boolean; reload: () => void }) {
  const [slack, setSlack] = useState(repo.slack_channels);
  const [linear, setLinear] = useState(repo.linear_teams);
  const dirty = slack.join() !== repo.slack_channels.join() || linear.join() !== repo.linear_teams.join();
  return (
    <li className="space-y-2 px-3 py-2.5">
      <div className="flex items-center justify-between">
        <p className="font-mono text-[12px]">{repo.name}</p>
        {dirty && <Button size="xs" onClick={() => run(api("/repos", { body: { ...repo, slack_channels: slack, linear_teams: linear } }), `Saved routing for ${repo.name}`, reload)}>Save</Button>}
      </div>
      {showSlack && <MultiSelect placeholder="Slack channels" options={channels} value={slack} onChange={setSlack} icon={<SlackIcon className="size-3" />} />}
      {showLinear && <MultiSelect placeholder="Linear teams" options={teams} value={linear} onChange={setLinear} icon={<LinearIcon className="size-3" />} />}
    </li>
  );
}

// ---------------- Multi-select (popover + command) ----------------

type Option = { value: string; label: string; hint?: string; icon?: React.ComponentType<{ className?: string }> };

export function MultiSelect({ options, value, onChange, placeholder, mono, icon }: { options: Option[]; value: string[]; onChange: (v: string[]) => void; placeholder: string; mono?: boolean; icon?: ReactNode }) {
  const [open, setOpen] = useState(false);
  const byValue = useMemo(() => new Map(options.map((o) => [o.value, o])), [options]);
  const toggle = (v: string) => onChange(value.includes(v) ? value.filter((x) => x !== v) : [...value, v]);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button className="flex min-h-8 w-full items-center gap-1.5 rounded-md border bg-background px-2 py-1 text-left text-[12px] hover:bg-muted/50">
          {icon}
          {value.length === 0 && <span className="text-muted-foreground">{placeholder}</span>}
          <span className="flex flex-1 flex-wrap gap-1">
            {value.map((v) => {
              const o = byValue.get(v);
              return (
                <span key={v} className={cn("inline-flex items-center gap-1 rounded bg-muted px-1.5 py-0.5", mono && "font-mono")}>
                  {o?.icon && <o.icon className="size-3" />}
                  {o?.label ?? v}
                </span>
              );
            })}
          </span>
          <ChevronsUpDown className="size-3.5 shrink-0 text-muted-foreground" />
        </button>
      </PopoverTrigger>
      <PopoverContent className="w-[--radix-popover-trigger-width] min-w-72 p-0" align="start">
        <Command>
          <CommandInput placeholder="Search…" />
          <CommandList>
            <CommandEmpty>Nothing found.</CommandEmpty>
            <CommandGroup>
              {options.map((o) => (
                <CommandItem key={o.value} value={`${o.label} ${o.value}`} onSelect={() => toggle(o.value)}>
                  <Checkbox checked={value.includes(o.value)} className="pointer-events-none" />
                  {o.icon && <o.icon className="size-3.5 text-muted-foreground" />}
                  <span className={cn("truncate", mono && "font-mono text-[12px]")}>{o.label}</span>
                  {o.hint && <span className="ml-auto text-[11px] text-muted-foreground">{o.hint}</span>}
                </CommandItem>
              ))}
            </CommandGroup>
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
}
