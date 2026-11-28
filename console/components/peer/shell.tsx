import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { useAgent } from "agents/react";
import { toast } from "sonner";
import { Keyboard, Loader2, LogOut, Monitor, Moon, MoreHorizontal, Plus, Search, Settings, Sun, Trash2, X } from "lucide-react";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Kbd } from "@/components/ui/kbd";
import { Sidebar, SidebarContent, SidebarFooter, SidebarHeader, SidebarInset, SidebarProvider, SidebarTrigger } from "@/components/ui/sidebar";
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
import { SourceIcon, Wordmark } from "./brand";
import { StatusDot, isActive } from "./status";

type Target = { id: string; title: string };
type Shell = { user: User; sessions: TaskRow[] | undefined; setup: SetupState | undefined; reloadSessions: () => void; reloadSetup: () => void; deleteSession: (t: Target) => void };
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
  return (
    <ShellCtx.Provider value={{ user, sessions, setup, reloadSessions: reload, reloadSetup, deleteSession: setTarget }}>
      <SidebarProvider style={{ "--sidebar-width": "18rem" } as React.CSSProperties}>
        <SessionSidebar />
        <SidebarInset className="min-w-0">{children}</SidebarInset>
      </SidebarProvider>
      <DeleteDialog target={target} onClose={() => setTarget(null)} onDeleted={reload} />
    </ShellCtx.Provider>
  );
}

function SessionSidebar() {
  const { sessions, user } = useShell();
  const { path } = useLocation();
  const [q, setQ] = useState("");
  const [searching, setSearching] = useState(false);
  const [active, inactive] = useMemo(() => {
    const list = (sessions ?? []).filter((s) => !q || `${s.title} ${s.repo ?? ""}`.toLowerCase().includes(q.toLowerCase()));
    return [list.filter((s) => isActive(s.status)), list.filter((s) => !isActive(s.status))];
  }, [sessions, q]);
  const closeSearch = () => {
    setQ("");
    setSearching(false);
  };

  return (
    <Sidebar collapsible="offcanvas">
      {/* Bottom border inside the 48px header, like the page header, so the two lines meet. */}
      <SidebarHeader className="h-12 shrink-0 justify-center border-b px-3 py-0">
        {searching ? (
          // Search expands in place, styled like the composer, and closes on Esc or when left empty.
          <label className="flex h-8 items-center gap-2 rounded-full border bg-background px-3 shadow-sm focus-within:border-foreground/25">
            <Search className="size-3.5 shrink-0 text-muted-foreground" />
            <input
              autoFocus
              value={q}
              onChange={(e) => setQ(e.target.value)}
              onKeyDown={(e) => e.key === "Escape" && closeSearch()}
              onBlur={() => !q && setSearching(false)}
              placeholder="Search sessions…"
              className="w-full bg-transparent text-[13px] outline-none placeholder:text-muted-foreground"
            />
            <button onMouseDown={(e) => e.preventDefault()} onClick={closeSearch} aria-label="Close search" className="text-muted-foreground hover:text-foreground">
              <X className="size-3.5" />
            </button>
          </label>
        ) : (
          <div className="flex items-center justify-between">
            <Link to="/" className="px-1" aria-label="Robin home">
              <Wordmark className="h-6" />
            </Link>
            <div className="flex items-center gap-0.5">
              <Button size="icon-sm" variant="ghost" onClick={() => setSearching(true)} aria-label="Search sessions" title="Search sessions">
                <Search />
              </Button>
              <Button size="icon-sm" variant="ghost" asChild aria-label="New session" title="New session">
                <Link to="/"><Plus /></Link>
              </Button>
              <UserMenu user={user} />
            </div>
          </div>
        )}
      </SidebarHeader>
      {/* Separators run edge to edge; padding lives on the content inside. */}
      <SidebarContent className="gap-0 pb-4">
        {!sessions && <p className="px-4 py-4 text-xs text-muted-foreground">Loading…</p>}
        {sessions && !active.length && !inactive.length && <p className="px-4 py-4 text-xs text-muted-foreground">{q ? "No matching sessions." : "No sessions yet."}</p>}
        {active.length > 0 && <div className="px-2 py-2"><SessionList items={active} path={path} /></div>}
        {inactive.length > 0 && (
          <div className={cn("px-2 pb-2", active.length > 0 ? "border-t pt-3" : "pt-2")}>
            <p className="px-2 pb-1 text-[11px] text-muted-foreground">Inactive</p>
            <SessionList items={inactive} path={path} muted />
          </div>
        )}
      </SidebarContent>
      <SidebarFooter className="flex-row items-center gap-1 border-t p-2">
        <Link to="/settings" className={cn("flex w-fit items-center gap-2 rounded-md px-2 py-1.5 text-[13px] text-muted-foreground hover:bg-sidebar-accent hover:text-foreground", path.startsWith("/settings") && "bg-sidebar-accent text-foreground")}>
          <Settings className="size-3.5" /> Settings
        </Link>
        <ThemeSwitch />
        <div className="ml-auto"><Shortcuts /></div>
      </SidebarFooter>
    </Sidebar>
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
        <Button size="icon-sm" variant="ghost" className="text-muted-foreground" aria-label="Keyboard shortcuts" title="Keyboard shortcuts">
          <Keyboard />
        </Button>
      </PopoverTrigger>
      <PopoverContent side="top" align="start" className="w-72 p-3">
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
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button aria-label="Account" className="rounded-full outline-none ring-ring/50 focus-visible:ring-2">
          <Avatar className="size-7">
            <AvatarFallback className="text-[10px]">{initials(user.name)}</AvatarFallback>
          </Avatar>
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-56">
        <DropdownMenuLabel className="font-normal">
          <p className="text-[13px] font-medium">{user.name}</p>
          <p className="text-xs text-muted-foreground">{user.email}</p>
        </DropdownMenuLabel>
        <DropdownMenuSeparator />
        <DropdownMenuItem asChild><Link to="/settings"><Settings /> Settings</Link></DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem asChild><a href="/auth/logout"><LogOut /> Sign out</a></DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

// Symmetric padding keeps `center` exactly centered; the outer buttons shift so their icons line up with the sidebar header.
// With `center`, three columns keep the middle content exactly centered whatever the sides hold.
export function PageHeader({ children, actions, center, bordered = true }: { children?: ReactNode; actions?: ReactNode; center?: ReactNode; bordered?: boolean }) {
  return (
    <header className={cn("sticky top-0 z-10 grid h-12 shrink-0 items-center gap-2 bg-background/90 px-2 backdrop-blur", center ? "grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)]" : "grid-cols-[minmax(0,1fr)_auto]", bordered && "border-b")}>
      <div className="flex min-w-0 items-center gap-2">
        <SidebarTrigger className="ml-0.5 shrink-0 text-muted-foreground" />
        {children}
      </div>
      {center}
      <div className="-mr-0.5 flex items-center justify-end gap-1.5">{actions}</div>
    </header>
  );
}
