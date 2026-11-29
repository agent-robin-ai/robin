import { useEffect, useState } from "react";
import { toast } from "sonner";
import { ChevronDown, FolderGit2, Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { RobinIcon } from "@/components/peer/brand";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from "@/components/ui/command";
import { Checkbox } from "@/components/ui/checkbox";
import { Composer } from "@/components/peer/composer";
import { PageHeader, useShell } from "@/components/peer/shell";
import { api, type Repo } from "@/lib/api";
import { navigate } from "@/lib/router";
import { firstMessage } from "@/pages/session";

export function HomePage() {
  const { setup, reloadSessions, openSettings, user } = useShell();
  const repos = setup?.repos ?? [];
  const [picked, setPicked] = useState<string[]>(repos[0] ? [repos[0].name] : []);
  useEffect(() => {
    document.title = "Robin · The AI engineer you tag to investigate, fix, and build";
  }, []);

  const start = async (text: string) => {
    // The first repo's snapshot starts the VM, so repos with a snapshot go first.
    const ordered = [...picked].sort((a, b) => Number(!repos.find((r) => r.name === a)?.snapshot) - Number(!repos.find((r) => r.name === b)?.snapshot));
    try {
      const r = await api<{ taskId: string | null }>("/tasks", { body: { text, kind: "mention", repos: ordered } });
      reloadSessions();
      // The queue creates the session a moment later; the session page shows this message until then.
      if (r.taskId) {
        firstMessage.set(r.taskId, { text, author: user.name, at: new Date().toISOString() });
        navigate(`/s/${encodeURIComponent(r.taskId)}`);
      }
    } catch (e) {
      toast.error("Could not start the session", { description: (e as Error).message });
      throw e;
    }
  };

  return (
    <div className="flex min-h-full flex-col">
      <PageHeader bordered={false} />
      <div className="mx-auto flex w-full max-w-2xl flex-1 flex-col items-center justify-center px-4 pb-24">
        <RobinIcon className="mb-4 size-12 opacity-60 grayscale" />
        <h1 className="mb-6 text-lg font-medium tracking-tight text-foreground/80">What should Robin look at?</h1>
        <Composer
          className="w-full"
          autoFocus
          placeholder="Ask, investigate, or fix anything"
          onSend={start}
          footer={
            repos.length > 0 ? (
              <RepoPicker repos={repos} value={picked} onChange={setPicked} />
            ) : (
              <Button size="xs" variant="outline" onClick={() => openSettings("repos")} className="text-muted-foreground">
                <Plus /> Add a repository
              </Button>
            )
          }
          hint="Enter to send · Shift+Enter for a new line"
        />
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
