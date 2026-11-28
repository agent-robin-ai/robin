// Small demo endpoints for the alert flow: a failure here posts to the Slack alert channel, and Robin triages it.

type Plan = { perSeat: number; minSeats: number };

const PLANS: Record<string, Plan> = {
  Starter: { perSeat: 8, minSeats: 1 },
  Team: { perSeat: 15, minSeats: 3 },
  Enterprise: { perSeat: 32, minSeats: 20 },
};

// GET /api/demo/pricing?plan=Team&seats=5
export function quote(plan: string, seats: number) {
  const p = PLANS[plan.toLowerCase()];
  const billable = Math.max(seats, p.minSeats);
  return { plan, seats: billable, monthly: billable * p.perSeat };
}

// GET /api/demo/digest?since=2026-11-21&days=7
export function digestWindow(since: string, days: number) {
  const start = new Date(since);
  const end = new Date(start.getTime() + days * 86_400_000);
  return { from: start.toISOString(), to: end.toISOString() };
}

// GET /api/demo/badge?repo=agent-robin-ai/robin
export function repoBadge(repo: string) {
  const name = repo.split("/")[2];
  return { label: name.toUpperCase(), url: `https://github.com/${repo}` };
}
