import { useEffect, useRef } from "react";
import { toast } from "sonner";
import { Monitor, Moon, Sun } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { PageHeader, useShell } from "@/components/peer/shell";
import { SetupList } from "@/components/peer/setup";
import { navigate, useLocation } from "@/lib/router";
import { useTheme } from "@/lib/theme";
import { cn } from "@/lib/utils";

export function SettingsPage() {
  const { setup, reloadSetup, user } = useShell();
  const { theme, setTheme } = useTheme();
  const { search } = useLocation();
  const announced = useRef(false);

  // Back from a GitHub, Slack, or Linear install that started here.
  useEffect(() => {
    const c = new URLSearchParams(search).get("connected");
    if (!c || announced.current) return;
    announced.current = true;
    toast.success(`${c[0].toUpperCase()}${c.slice(1)} connected`);
    reloadSetup();
    navigate("/settings", true);
  }, [search]);

  return (
    <div className="min-h-svh">
      <PageHeader><h1 className="text-[15px] font-medium">Settings</h1></PageHeader>
      <div className="mx-auto max-w-xl space-y-10 px-4 py-6">
        <section>
          <h2 className="mb-2 text-[13px] font-medium">Account</h2>
          <div className="divide-y rounded-xl border">
            <div className="flex items-center justify-between px-4 py-3">
              <div>
                <p className="text-[14px] font-medium">{user.name}</p>
                <p className="text-[12px] text-muted-foreground">{user.email}</p>
              </div>
              <Button size="sm" variant="outline" asChild><a href="/auth/logout">Sign out</a></Button>
            </div>
            <div className="flex items-center justify-between px-4 py-3">
              <p className="text-[14px]">Theme</p>
              <div className="flex rounded-lg border p-0.5">
                {[
                  { v: "light", icon: Sun, label: "Light" },
                  { v: "dark", icon: Moon, label: "Dark" },
                  { v: "system", icon: Monitor, label: "System" },
                ].map((t) => (
                  <button key={t.v} onClick={() => setTheme(t.v)} aria-label={t.label} title={t.label}
                    className={cn("rounded-md px-2.5 py-1", theme === t.v ? "bg-muted text-foreground" : "text-muted-foreground hover:text-foreground")}>
                    <t.icon className="size-3.5" />
                  </button>
                ))}
              </div>
            </div>
          </div>
        </section>
        <section>
          <h2 className="mb-2 text-[13px] font-medium">Workspace</h2>
          {setup ? <SetupList setup={setup} reload={reloadSetup} /> : <Skeleton className="h-64 rounded-xl" />}
        </section>
      </div>
    </div>
  );
}
