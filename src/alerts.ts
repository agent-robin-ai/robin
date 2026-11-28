// Posts Robin's own failures to a Slack incoming webhook, so an alert channel (and Robin's triage) sees them.

// The first line stays stable for one failure (no ids, no times), so Robin groups repeats into one session.
export async function sendAlert(env: Env, title: string, details: string) {
  if (!env.SLACK_ALERT_WEBHOOK_URL) return;
  const environment = env.PUBLIC_URL.includes("localhost") ? "development" : "production";
  const text = `:rotating_light: [${environment}] ${title}\n${details.slice(0, 2500)}\ntime: ${new Date().toISOString()}`;
  try {
    const res = await fetch(env.SLACK_ALERT_WEBHOOK_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text }),
    });
    if (!res.ok) console.warn("slack alert failed", res.status, await res.text());
  } catch (err) {
    console.warn("slack alert failed", err);
  }
}

// The message and the top frames of the stack, which point Robin at the failing code.
export function describeError(err: unknown): string {
  if (!(err instanceof Error)) return String(err);
  const frames = (err.stack ?? "").split("\n").slice(1, 6).map((l) => l.trim()).join("\n");
  return `${err.name}: ${err.message}${frames ? `\n${frames}` : ""}`;
}
