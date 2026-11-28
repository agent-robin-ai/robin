import { useEffect, useRef } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Wordmark } from "@/components/peer/brand";
import { SetupList } from "@/components/peer/setup";
import { api, type SetupState } from "@/lib/api";
import { navigate, useLocation } from "@/lib/router";

export function OnboardingPage({ setup, reload }: { setup: SetupState; reload: () => void }) {
  const { search } = useLocation();
  const announced = useRef(false);

  // Back from a GitHub, Slack, or Linear install. Installs started in Settings return to Settings.
  useEffect(() => {
    if (setup.onboardedAt) return navigate(`/settings${search}`, true);
    const c = new URLSearchParams(search).get("connected");
    if (!c || announced.current) return;
    announced.current = true;
    toast.success(`${c[0].toUpperCase()}${c.slice(1)} connected`);
    navigate("/onboarding", true);
  }, [search]);

  const finish = async () => {
    await api("/setup/complete", { body: {} });
    reload();
    navigate("/", true);
  };

  return (
    <div className="min-h-svh bg-sidebar px-4 py-12 flex flex-col items-center justify-center">
      <div className="mx-auto max-w-xl">
        <Wordmark className="mb-8 h-8" />
        <h1 className="text-xl font-semibold tracking-tight">Set up Robin</h1>
        <p className="mb-6 mt-1 text-[13px] text-muted-foreground">
          Robin listens to Slack and Linear, investigates issues in its own VM, and opens pull requests. Connect these once. You can change them later in Settings.
        </p>
        <SetupList setup={setup} reload={reload} />
        <div className="mt-6 flex items-center justify-between">
          <button onClick={finish} className="text-[13px] text-muted-foreground hover:text-foreground">Skip for now</button>
          <Button onClick={finish} disabled={!setup.ready}>{setup.ready ? "Open Robin" : "Finish the required steps"}</Button>
        </div>
      </div>
    </div>
  );
}
