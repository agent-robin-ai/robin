import { useState } from "react";
import { toast } from "sonner";
import { ChevronDown, FolderGit2 } from "lucide-react";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from "@/components/ui/command";
import { Checkbox } from "@/components/ui/checkbox";
import { Composer } from "@/components/peer/composer";
import { PageHeader, useShell } from "@/components/peer/shell";
import { api, type Repo } from "@/lib/api";
import { Link, navigate } from "@/lib/router";

const EXAMPLES = [
  "Why does checkout return 500 for EU customers since this morning?",
  "Explain how the billing proration job decides the cutoff date",
  "Fix the flaky SubscriptionService renewal test",
];

export function HomePage() {
  const { setup, reloadSessions } = useShell();
  const repos = setup?.repos ?? [];
  const [picked, setPicked] = useState<string[]>(repos[0] ? [repos[0].name] : []);
  const [seed, setSeed] = useState(0);
  const [draft, setDraft] = useState("");

  const start = async (text: string) => {
    // The first repo's snapshot starts the VM, so repos with a snapshot go first.
    const ordered = [...picked].sort((a, b) => Number(!repos.find((r) => r.name === a)?.snapshot) - Number(!repos.find((r) => r.name === b)?.snapshot));
    try {
      const r = await api<{ taskId: string | null }>("/tasks", { body: { text, kind: "mention", repos: ordered } });
      reloadSessions();
      // The queue creates the session a moment later; the session page waits for it.
      if (r.taskId) navigate(`/s/${encodeURIComponent(r.taskId)}`);
    } catch (e) {
      toast.error("Could not start the session", { description: (e as Error).message });
      throw e;
    }
  };

  return (
    <div className="flex min-h-svh flex-col">
      <PageHeader bordered={false} />
      <div className="mx-auto flex w-full max-w-2xl flex-1 flex-col justify-center px-4 pb-24">
        <h1 className="mb-1 text-xl font-semibold tracking-tight">What should Robin look at?</h1>
        <p className="mb-5 text-sm text-muted-foreground">Ask a question, describe a bug, or say “fix …”. Robin works in its own VM, across one or more repos, and reports back here.</p>
        <Composer
          key={seed}
          autoFocus
          placeholder="Ask or build anything"
          initialText={draft}
          onSend={start}
          footer={
            repos.length > 0 ? (
              <RepoPicker repos={repos} value={picked} onChange={setPicked} />
            ) : (
              <Link to="/settings" className="text-xs text-muted-foreground underline-offset-2 hover:underline">Add a repository first</Link>
            )
          }
          hint="Enter to send · Shift+Enter for a new line · write repo=owner/name later to add a repo"
        />
        <div className="mt-4 flex flex-wrap gap-2">
          {EXAMPLES.map((e) => (
            <button key={e} onClick={() => { setDraft(e); setSeed((n) => n + 1); }} className="rounded-full border px-3 py-1 text-xs text-muted-foreground hover:bg-muted hover:text-foreground">
              {e}
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}

// Compact multi-repo picker for the composer footer.
function RepoPicker({ repos, value, onChange }: { repos: Repo[]; value: string[]; onChange: (v: string[]) => void }) {
  const short = (n: string) => n.split("/").pop();
  const label = value.length === 0 ? "Repo: auto" : value.length === 1 ? short(value[0]) : `${short(value[0])} +${value.length - 1}`;
  const toggle = (n: string) => onChange(value.includes(n) ? value.filter((x) => x !== n) : [...value, n]);
  return (
    <Popover>
      <PopoverTrigger asChild>
        <button className="flex h-7 items-center gap-1.5 rounded-md px-1.5 text-xs text-muted-foreground hover:bg-muted hover:text-foreground" title={value.join(", ") || "Robin picks the repo from the channel mapping"}>
          <FolderGit2 className="size-3.5" />
          {label}
          <ChevronDown className="size-3" />
        </button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-80 p-0">
        <Command>
          <CommandInput placeholder="Search repos…" />
          <CommandList>
            <CommandEmpty>No repos.</CommandEmpty>
            <CommandGroup heading="Repos for this session">
              {repos.map((r) => (
                <CommandItem key={r.name} value={r.name} onSelect={() => toggle(r.name)}>
                  <Checkbox checked={value.includes(r.name)} className="pointer-events-none" />
                  <span className="truncate font-mono text-[12px]">{r.name}</span>
                  {!r.snapshot && <span className="ml-auto shrink-0 whitespace-nowrap text-[10px] text-muted-foreground">no snapshot</span>}
                </CommandItem>
              ))}
            </CommandGroup>
          </CommandList>
        </Command>
        <p className="border-t px-3 py-2 text-[11px] text-muted-foreground">Pick none to let Robin choose from the channel mapping.</p>
      </PopoverContent>
    </Popover>
  );
}
