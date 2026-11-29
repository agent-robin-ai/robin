// Small demo endpoints for the alert flow: a failure here posts to the Slack alert channel, and Robin triages it.

import { HttpError } from "./http-error.ts";

type Plan = { perSeat: number; minSeats: number };

const PLANS: Record<string, Plan> = {
  Starter: { perSeat: 8, minSeats: 1 },
  Team: { perSeat: 15, minSeats: 3 },
  Enterprise: { perSeat: 32, minSeats: 20 },
};

// GET /api/demo/pricing?plan=Team&seats=5
export function quote(plan: string, seats: number) {
  const key = Object.keys(PLANS).find((k) => k.toLowerCase() === plan.toLowerCase());
  if (!key) throw new HttpError(400, `Unknown plan: ${plan}. Use one of ${Object.keys(PLANS).join(", ")}.`);
  if (!Number.isInteger(seats) || seats < 1) throw new HttpError(400, "Seats must be a whole number of at least 1.");
  const p = PLANS[key];
  const billable = Math.max(seats, p.minSeats);
  return { plan: key, seats: billable, monthly: billable * p.perSeat };
}

// GET /api/demo/digest?since=2026-11-21&days=7
export function digestWindow(since: string, days: number) {
  const start = new Date(since);
  if (Number.isNaN(start.getTime())) throw new HttpError(400, "since must be a valid date, e.g. 2026-11-21.");
  if (!Number.isFinite(days) || days < 1 || days > 365) throw new HttpError(400, "days must be a number between 1 and 365.");
  const end = new Date(start.getTime() + days * 86_400_000);
  return { from: start.toISOString(), to: end.toISOString() };
}

// GET /api/demo/badge?repo=agent-robin-ai/robin
export function repoBadge(repo: string) {
  const name = repo.split("/")[2];
  return { label: name.toUpperCase(), url: `https://github.com/${repo}` };
}
