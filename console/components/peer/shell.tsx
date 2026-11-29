import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { useAgent } from "agents/react";
import { toast } from "sonner";
import {
  Check, ChevronRight, Keyboard, Loader2, LogOut, MessagesSquare, Monitor, Moon, MoreHorizontal, PanelLeft, Plus, Search, Settings, Sun, Trash2,
  type LucideIcon,
} from "lucide-react";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Kbd } from "@/components/ui/kbd";
import { CommandDialog, Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList, CommandSeparator, CommandShortcut } from "@/components/ui/command";
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { api, useApi, type SetupState, type TaskRow, type User } from "@/lib/api";
import { Link, navigate, useLocation } from "@/lib/router";
import { useTheme } from "@/lib/theme";
import { age, initials } from "@/lib/format";
import { cn } from "@/lib/utils";
import { RobinIcon, SourceIcon } from "./brand";
import { setupSteps } from "./setup";
import { SettingsPanel } from "@/pages/settings";
import { StatusDot, isActive } from "./status";

type Target = { id: string; title: string };
type Shell = {
  user: User; sessions: TaskRow[] | undefined; setup: SetupState | undefined; reloadSessions: () => void; reloadSetup: () => void; deleteSession: (t: Target) => void;
  sidebarOpen: boolean; toggleSidebar: () => void; openSearch: () => void; openSettings: (focus?: string) => void;
};
const ShellCtx = createContext<Shell | null>(null);
export const useShell = () => useContext(ShellCtx)!;

export function AppShell({ user, setup, reloadSetup, children }: { user: User; setup?: SetupState; reloadSetup: () => void; children: ReactNode }) {
  // The first list comes over HTTP; after that the Sessions agent pushes every change.
  const { data, reload } = useApi<TaskRow[]>("/tasks");
  const [sessions, setSessions] = useState<TaskRow[]>();
  useEffect(() => {
    if (data) setSessions(data);
  }, [data]);
  useAgent({
    agent: "sessions",
    name: "main",
    onMessage: (m: MessageEvent) => {
      try {
        const msg = JSON.parse(m.data);
        if (msg.type === "tasks") setSessions(msg.rows);
      } catch {
        // Not a list push.
      }
    },
  });
  const [target, setTarget] = useState<Target | null>(null);
  const [searching, setSearching] = useState(false);
  // The inner sidebar's open state is a per-viewer convenience; storage can be unavailable.
  // On narrow screens it floats over the page, so it starts closed there.
  const narrow = () => window.matchMedia("(max-width: 767px)").matches;
  const [sidebarOpen, setSidebarOpen] = useState(() => {
    if (narrow()) return false;
    try { return localStorage.getItem("robin.sidebar") !== "closed"; } catch { return true; }
  });
  const toggleSidebar = () => setSidebarOpen((o) => {
    try { localStorage.setItem("robin.sidebar", o ? "closed" : "open"); } catch { /* not stored */ }
    return !o;
  });
  // ⌘K / Ctrl+K opens the palette from anywhere, including inside inputs.
  useEffect(() => {
    const on = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setSearching((o) => !o);
      }
    };
    window.addEventListener("keydown", on);
    return () => window.removeEventListener("keydown", on);
  }, []);
  const { path, search } = useLocation();
  // A pick in the floating sidebar opens its page, so get out of the way.
  useEffect(() => {
    if (narrow()) setSidebarOpen(false);
  }, [path]);
  // `undefined` = closed; "" = open on the first open step; a key = open on that step.
  const [settings, setSettings] = useState<string | undefined>(undefined);
  // /settings (and ?connected= after a GitHub, Slack, or Linear install) opens the modal over the home page.
  useEffect(() => {
    if (!path.startsWith("/settings")) return;
    const c = new URLSearchParams(search).get("connected");
    if (c) {
      toast.success(`${c[0].toUpperCase()}${c.slice(1)} connected`);
      reloadSetup();
    }
    setSettings("");
    navigate("/", true);
  }, [path, search]);

  return (
    <ShellCtx.Provider value={{ user, sessions, setup, reloadSessions: reload, reloadSetup, deleteSession: setTarget, sidebarOpen, toggleSidebar, openSearch: () => setSearching(true), openSettings: (f) => setSettings(f ?? "") }}>
      {/* The rail is the outer shell; one bordered panel holds the section's sidebar and the page. */}
      <div className="flex h-svh bg-sidebar">
        <Rail />
        <div className="relative my-2 mr-2 flex min-w-0 flex-1 overflow-hidden rounded-xl border bg-background shadow-sm">
          {sidebarOpen && (
            <>
              {/* Below md the section sidebar floats over the page; the backdrop closes it. */}
              <button aria-label="Close sidebar" onClick={toggleSidebar} className="absolute inset-0 z-20 bg-background/60 md:hidden" />
              <aside className="absolute inset-y-0 left-0 z-30 flex w-72 shrink-0 flex-col border-r bg-sidebar/50 backdrop-blur md:static md:z-auto md:bg-sidebar/40 md:backdrop-blur-none">
                <SessionsNav />
              </aside>
            </>
          )}
          <main className="flex min-w-0 flex-1 flex-col overflow-y-auto">{children}</main>
        </div>
      </div>
      <CommandPalette open={searching} setOpen={setSearching} />
      <Dialog open={settings !== undefined} onOpenChange={(o) => !o && setSettings(undefined)}>
        <DialogContent className="max-h-[85svh] overflow-y-auto sm:max-w-2xl">
          <DialogHeader>
            <DialogTitle>Settings</DialogTitle>
            <DialogDescription>Your account, and the connections Robin works through.</DialogDescription>
          </DialogHeader>
          {settings !== undefined && <SettingsPanel focus={settings || undefined} />}
        </DialogContent>
      </Dialog>
      <DeleteDialog target={target} onClose={() => setTarget(null)} onDeleted={reload} />
    </ShellCtx.Provider>
  );
}

function RailButton({ icon: Icon, label, active, onClick, to }: { icon: LucideIcon; label: string; active?: boolean; onClick?: () => void; to?: string }) {
  const cls = cn(
    "grid size-8 place-items-center rounded-lg transition-colors",
    active ? "bg-background text-foreground shadow-xs ring-1 ring-border" : "text-muted-foreground hover:bg-background/70 hover:text-foreground",
  );
  const icon = <Icon className="size-4" />;
  return to ? (
    <Link to={to} className={cls} aria-label={label} title={label} aria-current={active ? "page" : undefined}>{icon}</Link>
  ) : (
    <button onClick={onClick} className={cls} aria-label={label} title={label}>{icon}</button>
  );
}

function Rail() {
  const { user, openSearch, openSettings, toggleSidebar } = useShell();
  return (
    <nav aria-label="Sections" className="flex w-12 shrink-0 flex-col items-center gap-1 py-3">
      <Link to="/" aria-label="Robin home" className="mb-3 grid size-8 place-items-center"><RobinIcon className="size-6" /></Link>
      <RailButton icon={MessagesSquare} label="Sessions" active onClick={toggleSidebar} />
      <RailButton icon={Search} label="Search (⌘K)" onClick={openSearch} />
      <RailButton icon={Settings} label="Settings" onClick={() => openSettings()} />
      <div className="mt-auto flex flex-col items-center gap-2 pb-1">
        <Shortcuts />
        <UserMenu user={user} />
      </div>
    </nav>
  );
}

function NavHeader({ title, children }: { title: string; children?: ReactNode }) {
  const { toggleSidebar } = useShell();
  return (
    <div className="flex h-12 shrink-0 items-center gap-1 px-3">
      <h2 className="flex-1 text-[13px] font-medium">{title}</h2>
      {children}
      <Button size="icon-sm" variant="ghost" className="text-muted-foreground" onClick={toggleSidebar} aria-label="Close sidebar" title="Close sidebar"><PanelLeft /></Button>
    </div>
  );
}

function SessionsNav() {
  const { sessions, setup, openSearch } = useShell();
  const { path } = useLocation();
  const [active, inactive] = useMemo(() => [(sessions ?? []).filter((s) => isActive(s.status)), (sessions ?? []).filter((s) => !isActive(s.status))], [sessions]);
  return (
    <>
      <NavHeader title="Sessions">
        <Button size="icon-sm" variant="ghost" className="text-muted-foreground" onClick={openSearch} aria-label="Search sessions" title="Search (⌘K)"><Search /></Button>
      </NavHeader>
      <div className="px-2">
        <Link to="/" className={cn("flex items-center gap-2 rounded-lg px-2.5 py-1.5 text-[13px] font-medium hover:bg-sidebar-accent", path === "/" ? "bg-sidebar-accent" : "bg-sidebar-accent/50")}>
          <Plus className="size-3.5" /> New session
        </Link>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto pb-3">
        {!sessions && <p className="px-4 py-3 text-xs text-muted-foreground">Loading…</p>}
        {sessions && !sessions.length && <p className="px-4 py-3 text-xs text-muted-foreground">No sessions yet. Start one, or mention @robin in Slack.</p>}
        {active.length > 0 && <Section title="Active" count={active.length}><SessionList items={active} path={path} /></Section>}
        {inactive.length > 0 && <Section title="Recent" count={inactive.length}><SessionList items={inactive} path={path} muted /></Section>}
      </div>
      {setup && <SetupChecklist setup={setup} />}
    </>
  );
}

// Until every required step is done, the sidebar ends with the setup steps; each opens its step in Settings.
function SetupChecklist({ setup }: { setup: SetupState }) {
  const { openSettings } = useShell();
  const steps = setupSteps(setup);
  const required = steps.filter((st) => !st.optional);
  const done = required.filter((st) => st.done).length;
  if (setup.ready && done === required.length) return null;
  return (
    <div className="m-2 rounded-lg border bg-background p-2 shadow-xs">
      <div className="flex items-center justify-between px-1.5 pb-1.5 pt-0.5">
        <p className="text-[12px] font-medium">Set up Robin</p>
        <span className="text-[11px] tabular-nums text-muted-foreground">{done} of {required.length}</span>
      </div>
      <div className="mx-1.5 mb-1.5 h-1 overflow-hidden rounded-full bg-muted">
        <div className="h-full rounded-full bg-brand transition-all" style={{ width: `${(done / Math.max(1, required.length)) * 100}%` }} />
      </div>
      <ul>
        {steps.map((st) => (
          <li key={st.key}>
            <button onClick={() => openSettings(st.key)} className="group flex w-full items-center gap-2 rounded-md px-1.5 py-1 text-left text-[12px] hover:bg-muted">
              <span className={cn("grid size-4 shrink-0 place-items-center rounded-full border", st.done ? "border-transparent bg-st-done text-white" : "border-muted-foreground/40")}>
                {st.done && <Check className="size-2.5" strokeWidth={3} />}
              </span>
              <span className={cn("flex-1 truncate", st.done ? "text-muted-foreground line-through decoration-muted-foreground/40" : "text-foreground")}>{st.title}</span>
              {st.optional && !st.done && <span className="text-[10px] text-muted-foreground">optional</span>}
              <ChevronRight className="size-3 text-muted-foreground opacity-0 group-hover:opacity-100" />
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}

function Section({ title, count, children }: { title: string; count: number; children: ReactNode }) {
  return (
    <div className="px-2 pt-3">
      <p className="flex items-center gap-1.5 px-2 pb-1 text-[11px] font-medium text-muted-foreground">
        {title} <span className="rounded-full bg-sidebar-accent px-1.5 text-[10px] tabular-nums">{count}</span>
      </p>
      {children}
    </div>
  );
}

function CommandPalette({ open, setOpen }: { open: boolean; setOpen: (o: boolean) => void }) {
  const { sessions, openSettings } = useShell();
  const { setTheme } = useTheme();
  const go = (to: string) => {
    setOpen(false);
    navigate(to);
  };
  return (
    <CommandDialog open={open} onOpenChange={setOpen} title="Search" description="Search sessions or run a command" className="sm:max-w-xl">
      <Command>
        <CommandInput placeholder="Search sessions or commands…" />
        <CommandList className="max-h-[min(26rem,60svh)]">
          <CommandEmpty>Nothing matches.</CommandEmpty>
          <CommandGroup heading="Actions">
            <CommandItem onSelect={() => go("/")}><Plus /> New session</CommandItem>
            <CommandItem onSelect={() => { setOpen(false); openSettings(); }}><Settings /> Settings</CommandItem>
            {THEMES.map((t) => (
              <CommandItem key={t.value} onSelect={() => { setTheme(t.value); setOpen(false); }}>
                <t.icon /> {t.label} theme
              </CommandItem>
            ))}
          </CommandGroup>
          {!!sessions?.length && (
            <>
              <CommandSeparator />
              <CommandGroup heading="Sessions">
                {sessions.map((s) => (
                  <CommandItem key={s.id} value={`${s.title} ${s.repo ?? ""} ${s.id}`} onSelect={() => go(`/s/${encodeURIComponent(s.id)}`)}>
                    <StatusDot status={s.status} />
                    <span className="min-w-0 flex-1 truncate">{s.title}</span>
                    <CommandShortcut className="tracking-normal">{s.repo?.split("/").pop() ?? ""} · {age(s.updated_at)}</CommandShortcut>
                  </CommandItem>
                ))}
              </CommandGroup>
            </>
          )}
        </CommandList>
      </Command>
    </CommandDialog>
  );
}

function SessionList({ items, path, muted }: { items: TaskRow[]; path: string; muted?: boolean }) {
  return (
    <ul className="space-y-px">
      {items.map((s) => {
        const href = `/s/${encodeURIComponent(s.id)}`;
        const pr = s.pr_url?.split("/").pop();
        return (
          <li key={s.id} className="group/row relative">
            <RowMenu target={s} />
            <Link to={href} className={cn("block rounded-md py-1.5 pl-2 pr-8 hover:bg-sidebar-accent", path === href && "bg-sidebar-accent")}>
              <span className={cn("flex items-center gap-1.5 truncate text-[13px]", muted ? "text-muted-foreground" : "text-foreground")}>
                {!muted && <StatusDot status={s.status} />}
                <span className="truncate">{s.title}</span>
              </span>
              <span className="mt-0.5 flex items-center gap-1 truncate text-[11px] text-muted-foreground">
                <SourceIcon source={s.source} className="size-3" />
                {age(s.updated_at)}
                {s.repo && <> · {s.repo.split("/").pop()}</>}
                {pr && <> #{pr}</>}
              </span>
            </Link>
          </li>
        );
      })}
    </ul>
  );
}

// Step 1 of a delete: the row menu. Step 2 is the confirmation dialog.
function RowMenu({ target }: { target: Target }) {
  const { deleteSession } = useShell();
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button aria-label="Session actions" className="absolute right-1 top-1.5 z-10 rounded p-1 text-muted-foreground opacity-0 hover:bg-background hover:text-foreground focus-visible:opacity-100 group-hover/row:opacity-100 data-[state=open]:opacity-100">
          <MoreHorizontal className="size-3.5" />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-44">
        <DropdownMenuItem variant="destructive" onSelect={() => deleteSession(target)}><Trash2 /> Delete session…</DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function DeleteDialog({ target, onClose, onDeleted }: { target: Target | null; onClose: () => void; onDeleted: () => void }) {
  const [busy, setBusy] = useState(false);
  const { path } = useLocation();
  const confirm = async () => {
    if (!target) return;
    setBusy(true);
    try {
      await api(`/tasks/${encodeURIComponent(target.id)}`, { method: "DELETE" });
      toast.success("Session deleted");
      if (path === `/s/${encodeURIComponent(target.id)}`) navigate("/", true);
      onDeleted();
      onClose();
    } catch (e) {
      toast.error("Could not delete the session", { description: (e as Error).message });
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog open={!!target} onOpenChange={(o) => !o && !busy && onClose()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Delete this session?</DialogTitle>
          <DialogDescription className="line-clamp-2">“{target?.title}”</DialogDescription>
        </DialogHeader>
        <ul className="list-disc space-y-1 pl-5 text-[13px] text-muted-foreground">
          <li>Robin stops working on it, and its VM is deleted.</li>
          <li>The conversation and the investigation log are deleted.</li>
          <li>A pull request on GitHub stays open. Close it there if you do not need it.</li>
        </ul>
        <p className="text-[13px] font-medium">You cannot undo this.</p>
        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={busy}>Cancel</Button>
          <Button variant="destructive" onClick={confirm} disabled={busy}>{busy && <Loader2 className="animate-spin" />} Delete session</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

const SHORTCUTS: { title: string; keys: [string[], string][] }[] = [
  {
    title: "Reviewing changes",
    keys: [
      [["j"], "Next file"],
      [["k"], "Previous file"],
      [["n"], "Next change"],
      [["p"], "Previous change"],
      [["v"], "Mark file as viewed"],
      [["c"], "Comment on the cursor line"],
      [["⌘", "↵"], "Add the comment"],
      [["Esc"], "Cancel the comment"],
    ],
  },
  {
    title: "Anywhere",
    keys: [[["⌘", "K"], "Search sessions or run a command"]],
  },
  {
    title: "Composer",
    keys: [
      [["↵"], "Send"],
      [["⇧", "↵"], "New line"],
    ],
  },
];

function Shortcuts() {
  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button size="icon-sm" variant="ghost" className="size-8 text-muted-foreground" aria-label="Keyboard shortcuts" title="Keyboard shortcuts">
          <Keyboard />
        </Button>
      </PopoverTrigger>
      <PopoverContent side="right" align="end" className="w-72 p-3">
        {SHORTCUTS.map((g) => (
          <div key={g.title} className="mb-3 last:mb-0">
            <p className="mb-1.5 text-[11px] font-medium text-muted-foreground">{g.title}</p>
            <ul className="space-y-1">
              {g.keys.map(([keys, label]) => (
                <li key={label} className="flex items-center justify-between text-[13px]">
                  {label}
                  <span className="flex gap-0.5">{keys.map((k) => <Kbd key={k}>{k}</Kbd>)}</span>
                </li>
              ))}
            </ul>
          </div>
        ))}
        <p className="mt-3 border-t pt-2 text-[11px] text-muted-foreground">
          In a diff, hover a line and click <span className="rounded bg-brand px-1 font-semibold text-brand-foreground">+</span> to comment on it.
        </p>
      </PopoverContent>
    </Popover>
  );
}

const THEMES = [
  { value: "light", label: "Light", icon: Sun },
  { value: "dark", label: "Dark", icon: Moon },
  { value: "system", label: "System", icon: Monitor },
] as const;

function ThemeSwitch() {
  const { theme, setTheme } = useTheme();
  return (
    <div className="flex items-center rounded-md border p-0.5" role="radiogroup" aria-label="Theme">
      {THEMES.map((t) => (
        <button
          key={t.value}
          role="radio"
          aria-checked={theme === t.value}
          aria-label={t.label}
          title={t.label}
          onClick={() => setTheme(t.value)}
          className={cn("grid size-6 place-items-center rounded", theme === t.value ? "bg-sidebar-accent text-foreground" : "text-muted-foreground hover:text-foreground")}
        >
          <t.icon className="size-3.5" />
        </button>
      ))}
    </div>
  );
}

function UserMenu({ user }: { user: User }) {
  const { openSettings } = useShell();
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button aria-label="Account" className="rounded-full outline-none ring-ring/50 focus-visible:ring-2">
          <Avatar className="size-7 ring-1 ring-border">
            <AvatarFallback className="text-[10px]">{initials(user.name)}</AvatarFallback>
          </Avatar>
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent side="right" align="end" className="w-60">
        <DropdownMenuLabel className="font-normal">
          <p className="text-[13px] font-medium">{user.name}</p>
          <p className="text-xs text-muted-foreground">{user.email}</p>
        </DropdownMenuLabel>
        <DropdownMenuSeparator />
        <DropdownMenuItem onSelect={() => openSettings()}><Settings /> Settings</DropdownMenuItem>
        <div className="flex items-center justify-between px-2 py-1.5 text-[13px]">
          Theme
          <ThemeSwitch />
        </div>
        <DropdownMenuSeparator />
        <DropdownMenuItem asChild><a href="/auth/logout"><LogOut /> Sign out</a></DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

// With `center`, three columns keep the middle content exactly centered whatever the sides hold.
export function PageHeader({ children, actions, center, bordered = true }: { children?: ReactNode; actions?: ReactNode; center?: ReactNode; bordered?: boolean }) {
  return (
    // Below md the center (the tabs) drops to a second row, so it never runs into the actions.
    <header className={cn("sticky top-0 z-10 grid min-h-12 shrink-0 grid-cols-[minmax(0,1fr)_auto] items-center gap-x-2 bg-background/90 px-4 backdrop-blur md:h-12", center && "md:grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)]", bordered && "border-b")}>
      <div className="flex min-w-0 items-center gap-2">
        <SidebarButton />
        {children}
      </div>
      {center && <div className="col-span-2 row-start-2 flex justify-center pb-2 md:col-span-1 md:col-start-2 md:row-start-1 md:pb-0">{center}</div>}
      <div className={cn("flex items-center justify-end gap-1.5", center && "md:col-start-3 md:row-start-1")}>{actions}</div>
    </header>
  );
}

function SidebarButton() {
  const { sidebarOpen, toggleSidebar } = useShell();
  if (sidebarOpen) return null;
  return <Button size="icon-sm" variant="ghost" className="-ml-1.5 shrink-0 text-muted-foreground" onClick={toggleSidebar} aria-label="Open sidebar" title="Open sidebar"><PanelLeft /></Button>;
}
