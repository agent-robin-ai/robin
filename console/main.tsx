import { StrictMode, useEffect } from "react";
import { createRoot } from "react-dom/client";
import { ThemeProvider } from "@/lib/theme";
import { TooltipProvider } from "@/components/ui/tooltip";
import { Toaster } from "@/components/ui/sonner";
import { AppShell } from "@/components/peer/shell";
import { RobinIcon } from "@/components/peer/brand";
import { HomePage } from "@/pages/home";
import { SessionPage } from "@/pages/session";
import { SettingsPage } from "@/pages/settings";
import { OnboardingPage } from "@/pages/onboarding";
import { ForgotPage, LoginPage, ResetPage, SignupPage } from "@/pages/auth";
import { useApi, type SetupState, type User } from "@/lib/api";
import { navigate, useLocation } from "@/lib/router";
import "./index.css";

const PUBLIC: Partial<Record<string, () => React.JSX.Element>> = { "/login": LoginPage, "/signup": SignupPage, "/forgot": ForgotPage, "/reset": ResetPage };

function App() {
  const { path } = useLocation();
  const Public = PUBLIC[path];
  const me = useApi<User>(Public ? null : "/me");
  const setup = useApi<SetupState>(me.data ? "/setup" : null);

  // First visit goes to onboarding until someone finishes or skips it.
  useEffect(() => {
    if (setup.data && !setup.data.onboardedAt && path !== "/onboarding") navigate("/onboarding", true);
  }, [setup.data, path]);

  if (Public) return <Public />;
  if (me.error?.status === 401) return <LoginPage />;
  if (me.error) return <div className="p-8 text-destructive">Robin is unavailable: {me.error.message}</div>;
  if (!me.data || !setup.data) {
    return <div className="grid min-h-svh place-items-center"><RobinIcon className="size-8 animate-pulse" /></div>;
  }
  if (path === "/onboarding") return <OnboardingPage setup={setup.data} reload={setup.reload} />;

  const session = path.match(/^\/s\/(.+)$/)?.[1];
  return (
    <AppShell user={me.data} setup={setup.data} reloadSetup={setup.reload}>
      {session ? <SessionPage key={session} id={decodeURIComponent(session)} /> : path.startsWith("/settings") ? <SettingsPage /> : <HomePage />}
    </AppShell>
  );
}

// Monaco cancels a pending diff when you switch files fast; that rejection is expected, not an error.
window.addEventListener("unhandledrejection", (e: PromiseRejectionEvent) => {
  if (e.reason?.name === "Canceled" || e.reason?.message === "Canceled") e.preventDefault();
});

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <ThemeProvider>
      <TooltipProvider delayDuration={300}>
        <App />
        <Toaster position="bottom-right" />
      </TooltipProvider>
    </ThemeProvider>
  </StrictMode>,
);
