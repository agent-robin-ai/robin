import { useState, type FormEvent, type ReactNode } from "react";
import { Loader2, MailCheck } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Wordmark } from "@/components/peer/brand";
import { Link, navigate } from "@/lib/router";

async function post(path: string, body: unknown) {
  const r = await fetch(path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const data = (await r.json().catch(() => ({}))) as { error?: string; devLink?: string };
  if (!r.ok) throw new Error(data.error ?? r.statusText);
  return data;
}

function useForm(run: (data: Record<string, string>) => Promise<unknown>) {
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const onSubmit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setBusy(true);
    setError("");
    try {
      await run(Object.fromEntries(new FormData(e.currentTarget)) as Record<string, string>);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return { error, busy, onSubmit };
}

function AuthCard({ title, subtitle, children, footer }: { title: string; subtitle?: string; children: ReactNode; footer?: ReactNode }) {
  return (
    <div className="grid min-h-svh place-items-center bg-sidebar px-4">
      <div className="w-full max-w-sm">
        <div className="flex justify-center pb-6">
          <Wordmark className="h-8" />
        </div>
        <div className="rounded-xl border bg-background p-6 shadow-sm">
          <h1 className="text-lg font-semibold tracking-tight">{title}</h1>
          {subtitle && <p className="mt-1 text-[13px] text-muted-foreground">{subtitle}</p>}
          <div className="mt-5">{children}</div>
        </div>
        {footer && <div className="mt-4 text-center text-[13px] text-muted-foreground">{footer}</div>}
      </div>
    </div>
  );
}

function Field({ label, name, type = "text", autoComplete, placeholder, hint, extra }: { label: string; name: string; type?: string; autoComplete?: string; placeholder?: string; hint?: string; extra?: ReactNode }) {
  return (
    <div className="grid gap-1.5">
      <div className="flex items-center justify-between">
        <Label htmlFor={name} className="text-[13px]">{label}</Label>
        {extra}
      </div>
      <Input id={name} name={name} type={type} autoComplete={autoComplete} placeholder={placeholder} required className="h-9" />
      {hint && <p className="text-[11px] text-muted-foreground">{hint}</p>}
    </div>
  );
}

const Err = ({ error }: { error: string }) => (error ? <p className="rounded-md border border-destructive/30 bg-destructive/10 px-3 py-2 text-[12px] text-destructive">{error}</p> : null);

function Sent({ title, text, devLink }: { title: string; text: string; devLink?: string }) {
  return (
    <AuthCard title={title} footer={<Link to="/login" className="text-foreground hover:underline">Back to sign in</Link>}>
      <div className="flex gap-3">
        <MailCheck className="mt-0.5 size-5 shrink-0 text-muted-foreground" />
        <p className="text-[13px] text-muted-foreground">{text}</p>
      </div>
      {devLink && (
        <p className="mt-4 rounded-md border border-dashed p-3 text-[12px]">
          Dev mode: <a href={devLink} className="break-all text-foreground underline">{devLink}</a>
        </p>
      )}
    </AuthCard>
  );
}

export function LoginPage() {
  const initial = new URLSearchParams(location.search).get("error") ?? "";
  const f = useForm(async (d) => {
    await post("/auth/login", d);
    location.href = "/";
  });
  return (
    <AuthCard
      title="Sign in"
      subtitle="Use your Supergrow account."
      footer={<>No account yet? <Link to="/signup" className="text-foreground hover:underline">Create one</Link></>}
    >
      <form onSubmit={f.onSubmit} className="grid gap-4">
        <Err error={f.error || initial} />
        <Field label="Email" name="email" type="email" autoComplete="email" placeholder="you@supergrow.ai" />
        <Field label="Password" name="password" type="password" autoComplete="current-password" extra={<Link to="/forgot" className="text-[12px] text-muted-foreground hover:text-foreground">Forgot?</Link>} />
        <Button disabled={f.busy} className="h-9">{f.busy && <Loader2 className="animate-spin" />} Sign in</Button>
      </form>
    </AuthCard>
  );
}

export function SignupPage() {
  const [sent, setSent] = useState<{ email: string; devLink?: string } | null>(null);
  const f = useForm(async (d) => {
    const r = await post("/auth/signup", d);
    setSent({ email: d.email, devLink: r.devLink });
  });
  if (sent) return <Sent title="Check your inbox" text={`We sent a verification link to ${sent.email}. Open it to finish creating your account.`} devLink={sent.devLink} />;
  return (
    <AuthCard
      title="Create your account"
      subtitle="Only @supergrow.ai email addresses can sign up."
      footer={<>Have an account? <Link to="/login" className="text-foreground hover:underline">Sign in</Link></>}
    >
      <form onSubmit={f.onSubmit} className="grid gap-4">
        <Err error={f.error} />
        <Field label="Name" name="name" autoComplete="name" placeholder="Ada Lovelace" />
        <Field label="Work email" name="email" type="email" autoComplete="email" placeholder="you@supergrow.ai" />
        <Field label="Password" name="password" type="password" autoComplete="new-password" hint="At least 10 characters." />
        <Button disabled={f.busy} className="h-9">{f.busy && <Loader2 className="animate-spin" />} Create account</Button>
      </form>
    </AuthCard>
  );
}

export function ForgotPage() {
  const [sent, setSent] = useState<{ devLink?: string } | null>(null);
  const f = useForm(async (d) => setSent(await post("/auth/forgot", d)));
  if (sent) return <Sent title="Check your inbox" text="If an account exists for that email, we sent a link to set a new password. The link works for one hour." devLink={sent.devLink} />;
  return (
    <AuthCard title="Reset your password" subtitle="We will email you a link." footer={<Link to="/login" className="text-foreground hover:underline">Back to sign in</Link>}>
      <form onSubmit={f.onSubmit} className="grid gap-4">
        <Err error={f.error} />
        <Field label="Email" name="email" type="email" autoComplete="email" placeholder="you@supergrow.ai" />
        <Button disabled={f.busy} className="h-9">{f.busy && <Loader2 className="animate-spin" />} Send link</Button>
      </form>
    </AuthCard>
  );
}

export function ResetPage() {
  const token = new URLSearchParams(location.search).get("token") ?? "";
  const f = useForm(async (d) => {
    await post("/auth/reset", { token, password: d.password });
    navigate("/", true);
    location.reload();
  });
  return (
    <AuthCard title="Set a new password" footer={<Link to="/login" className="text-foreground hover:underline">Back to sign in</Link>}>
      <form onSubmit={f.onSubmit} className="grid gap-4">
        <Err error={f.error || (!token ? "This link is incomplete. Request a new one." : "")} />
        <Field label="New password" name="password" type="password" autoComplete="new-password" hint="At least 10 characters. This signs you out everywhere else." />
        <Button disabled={f.busy || !token} className="h-9">{f.busy && <Loader2 className="animate-spin" />} Save password</Button>
      </form>
    </AuthCard>
  );
}
