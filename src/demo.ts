// Demo session for local development (POST /api/dev/seed). Fake data only: shows the conversation,
// the investigation, and a review across two repos without a VM.

const API = "supergrow/supergrow-ai-api";
const FE = "supergrow/supergrow-ai-fe";

export const demoState = {
  title: "Checkout returns 500 for EU customers since 10:00",
  source: "slack" as const,
  kind: "alert" as const,
  mode: "triage" as const,
  status: "pr_open" as const,
  live: false,
  demo: true,
  threadId: "demo",
  tenantId: "",
  repo: API,
  base: "main",
  repos: [API, FE],
  bases: { [API]: "main", [FE]: "dev" },
  branch: "robin/eu-currency",
  report: "Reported by Sentry via slack (alert):\n\n[prod] TypeError: Cannot read properties of undefined (reading 'currency') in checkout — 412 events, 96 users",
  occurrences: 3,
  prUrl: "https://github.com/supergrow/supergrow-ai-api/pull/1842",
  prs: {
    [API]: "https://github.com/supergrow/supergrow-ai-api/pull/1842",
    [FE]: "https://github.com/supergrow/supergrow-ai-fe/pull/977",
  },
  prTitles: {
    [API]: "Fix EU checkout currency fallback",
    [FE]: "Show a dash instead of NaN for missing prices",
  },
  findings: `**Summary** — Checkout throws for EU customers because \`resolveCurrency\` returns \`undefined\` when an account has a VAT ID but no billing country. Every EU checkout since the 10:00 deploy fails.

**Severity** — high. 412 errors from 96 users in 2 hours, still happening.

**Root cause** — \`src/billing/currency.ts:14\` reads \`account.billingCountry\`, which the 10:00 migration made optional. \`src/billing/checkout.ts:31\` then reads \`.currency\` on \`undefined\`.

**Proposed fix**
1. Fall back to the VAT ID country prefix, then to EUR, in \`resolveCurrency\`.
2. Remove the dead \`legacy-vat.ts\` path that hid the problem.
3. In the frontend, stop formatting a missing amount as \`NaN\`.`,
};

const text = (t: string, parent: string | null = null) => ({ type: "assistant", parent_tool_use_id: parent, message: { content: [{ type: "text", text: t }] } });
const tool = (id: string, name: string, input: unknown, parent: string | null = null) => ({ type: "assistant", parent_tool_use_id: parent, message: { content: [{ type: "tool_use", id, name, input }] } });
const result = (id: string, content: string, parent: string | null = null) => ({ type: "user", parent_tool_use_id: parent, message: { content: [{ type: "tool_result", tool_use_id: id, content }] } });
const todos = (s: string[]) => tool(`todo-${s.join("")}`, "TodoWrite", {
  todos: [
    { content: "Triage the alert and find the failing code path", status: s[0] },
    { content: "Reproduce and confirm the root cause", status: s[1] },
    { content: "Fix currency resolution in the API", status: s[2] },
    { content: "Fix NaN prices in the checkout UI", status: s[3] },
    { content: "Review both changes and open PRs", status: s[4] },
  ],
});

export const demoRows: { stage: string; event: unknown }[] = [
  { stage: "user", event: { type: "user_message", intent: "chat", author: "Sentry", text: demoState.report.split("\n\n")[1] } },
  { stage: "peer", event: { type: "peer_say", text: "On it (triage). Follow along in the console." } },
  { stage: "triage", event: { type: "system", subtype: "init", session_id: "demo-session", model: "claude-opus" } },
  { stage: "triage", event: todos(["in_progress", "pending", "pending", "pending", "pending"]) },
  { stage: "triage", event: text("I will start with the triager to scope the alert, then confirm the cause with the investigator.") },
  { stage: "triage", event: tool("t1", "Task", { subagent_type: "triager", description: "Scope the checkout TypeError" }) },
  { stage: "triage", event: tool("t1a", "Grep", { pattern: "\\.currency" }, "t1") },
  { stage: "triage", event: result("t1a", "src/billing/checkout.ts:31\nsrc/billing/currency.ts:9", "t1") },
  { stage: "triage", event: tool("t1b", "Bash", { command: "git log --since='2026-11-28 09:30' --oneline -- src/billing migrations" }, "t1") },
  { stage: "triage", event: result("t1b", "a41c2e9 Make billing_country optional for VAT accounts (#1838)", "t1") },
  { stage: "triage", event: text("The 10:00 deploy made `billing_country` optional. Checkout reads `.currency` on the result of `resolveCurrency`.", "t1") },
  { stage: "triage", event: result("t1", "Severity high. Suspected area: src/billing/currency.ts:14, src/billing/checkout.ts:31.") },
  { stage: "triage", event: todos(["completed", "in_progress", "pending", "pending", "pending"]) },
  { stage: "triage", event: tool("t2", "Task", { subagent_type: "investigator", description: "Reproduce with an EU VAT account" }) },
  { stage: "triage", event: tool("t2a", "Read", { file_path: "src/billing/currency.ts" }, "t2") },
  { stage: "triage", event: tool("t2b", "Bash", { command: "npm test -- checkout --reporter=dot" }, "t2") },
  { stage: "triage", event: result("t2b", "TypeError: Cannot read properties of undefined (reading 'currency')\n  at createCheckout (src/billing/checkout.ts:31:42)", "t2") },
  { stage: "triage", event: text("Reproduced with a VAT account that has no billing country. `resolveCurrency` returns undefined.", "t2") },
  { stage: "triage", event: result("t2", "Root cause confirmed at src/billing/currency.ts:14.") },
  { stage: "triage", event: { type: "result", subtype: "success", result: demoState.findings, duration_ms: 142_000, num_turns: 18, total_cost_usd: 0.61 } },
  { stage: "peer", event: { type: "peer_say", text: demoState.findings } },
  { stage: "peer", event: { type: "peer_say", text: "", buttons: ["peer_fix", "peer_self"] } },
  { stage: "user", event: { type: "user_message", intent: "fix", author: "Shashank", text: "" } },
  { stage: "fix", event: todos(["completed", "completed", "in_progress", "pending", "pending"]) },
  { stage: "fix", event: tool("t3", "Task", { subagent_type: "implementer", description: "Fix currency resolution and the UI fallback" }) },
  { stage: "fix", event: tool("t3a", "Edit", { file_path: "src/billing/currency.ts" }, "t3") },
  { stage: "fix", event: tool("t3b", "Write", { file_path: "src/billing/__tests__/checkout.test.ts" }, "t3") },
  { stage: "fix", event: tool("t3c", "Bash", { command: "git rm src/billing/legacy-vat.ts" }, "t3") },
  { stage: "fix", event: tool("t3d", "Edit", { file_path: "../supergrow-ai-fe/src/lib/formatMoney.ts" }, "t3") },
  { stage: "fix", event: tool("t3e", "Bash", { command: "npm test -- checkout" }, "t3") },
  { stage: "fix", event: result("t3e", "✓ 14 passed", "t3") },
  { stage: "fix", event: result("t3", "Committed on robin/eu-currency in both repos.") },
  { stage: "fix", event: todos(["completed", "completed", "completed", "completed", "in_progress"]) },
  { stage: "fix", event: tool("t4", "Task", { subagent_type: "reviewer", description: "Review both diffs" }) },
  { stage: "fix", event: text("APPROVE. Every caller of resolveCurrency handles the new fallback; the test fails without the fix.", "t4") },
  { stage: "fix", event: result("t4", "APPROVE") },
  { stage: "fix", event: todos(["completed", "completed", "completed", "completed", "completed"]) },
  { stage: "fix", event: { type: "result", subtype: "success", result: "Fix EU checkout currency fallback", duration_ms: 236_000, num_turns: 27, total_cost_usd: 0.94 } },
  {
    stage: "peer",
    event: {
      type: "peer_say",
      text: `Fixed in two repos and opened PRs:\n\n- **API** — fall back to the VAT country, then EUR, and add a regression test: ${demoState.prs[API]}\n- **Frontend** — show "—" instead of NaN when a price is missing: ${demoState.prs[FE]}\n\nOpen **Changes** to review the diffs.`,
    },
  },
];

export const demoDiffs: { repo: string; path: string; status: "A" | "M" | "D"; original: string; modified: string }[] = [
  {
    repo: API, path: "src/billing/currency.ts", status: "M",
    original: `import type { Account } from "../accounts/types";
import { COUNTRY_CURRENCY } from "./tables";

export type Currency = { code: string; minorUnits: number };

// Picks the charge currency for an account.
export function resolveCurrency(account: Account): Currency | undefined {
  if (account.forcedCurrency) {
    return { code: account.forcedCurrency, minorUnits: 2 };
  }

  // Billing country decides the currency.
  const code = COUNTRY_CURRENCY[account.billingCountry];
  return code ? { code, minorUnits: 2 } : undefined;
}
`,
    modified: `import type { Account } from "../accounts/types";
import { COUNTRY_CURRENCY, EU_COUNTRIES } from "./tables";

export type Currency = { code: string; minorUnits: number };

// Picks the charge currency for an account. Never returns undefined: checkout cannot proceed without one.
export function resolveCurrency(account: Account): Currency {
  if (account.forcedCurrency) {
    return { code: account.forcedCurrency, minorUnits: 2 };
  }

  // billing_country became optional for VAT accounts (#1838); the VAT ID prefix is the next best signal.
  const country = account.billingCountry ?? account.vatId?.slice(0, 2).toUpperCase();
  const code = country ? COUNTRY_CURRENCY[country] : undefined;
  if (code) return { code, minorUnits: 2 };

  return { code: country && EU_COUNTRIES.has(country) ? "EUR" : "USD", minorUnits: 2 };
}
`,
  },
  {
    repo: API, path: "src/billing/checkout.ts", status: "M",
    original: `import { resolveCurrency } from "./currency";
import { legacyVatCurrency } from "./legacy-vat";
import { stripe } from "../lib/stripe";
import type { Account } from "../accounts/types";

export async function createCheckout(account: Account, priceId: string) {
  const price = await stripe.prices.retrieve(priceId);

  // Legacy VAT accounts went through the old path before #1201.
  const currency = account.vatId && !account.billingCountry
    ? legacyVatCurrency(account)
    : resolveCurrency(account);

  return stripe.checkout.sessions.create({
    mode: "subscription",
    customer: account.stripeCustomerId,
    line_items: [{ price: price.id, quantity: 1 }],
    currency: currency.code.toLowerCase(),
    automatic_tax: { enabled: true },
  });
}
`,
    modified: `import { resolveCurrency } from "./currency";
import { stripe } from "../lib/stripe";
import type { Account } from "../accounts/types";

export async function createCheckout(account: Account, priceId: string) {
  const price = await stripe.prices.retrieve(priceId);
  const currency = resolveCurrency(account);

  return stripe.checkout.sessions.create({
    mode: "subscription",
    customer: account.stripeCustomerId,
    line_items: [{ price: price.id, quantity: 1 }],
    currency: currency.code.toLowerCase(),
    automatic_tax: { enabled: true },
  });
}
`,
  },
  {
    repo: API, path: "src/billing/__tests__/checkout.test.ts", status: "A",
    original: "",
    modified: `import { describe, expect, it } from "vitest";
import { resolveCurrency } from "../currency";

const base = { id: "acc_1", stripeCustomerId: "cus_1", forcedCurrency: null };

describe("resolveCurrency", () => {
  it("uses the billing country when present", () => {
    expect(resolveCurrency({ ...base, billingCountry: "GB" }).code).toBe("GBP");
  });

  it("falls back to the VAT ID country when billing country is missing (#1838)", () => {
    expect(resolveCurrency({ ...base, billingCountry: undefined, vatId: "de123456789" }).code).toBe("EUR");
  });

  it("never returns undefined", () => {
    expect(resolveCurrency({ ...base, billingCountry: undefined })).toEqual({ code: "USD", minorUnits: 2 });
  });
});
`,
  },
  {
    repo: API, path: "src/billing/legacy-vat.ts", status: "D",
    original: `import type { Account } from "../accounts/types";

// Deprecated: kept for VAT accounts created before #1201. Remove after the 2026 migration.
export function legacyVatCurrency(account: Account) {
  return account.vatCurrency ? { code: account.vatCurrency, minorUnits: 2 } : undefined;
}
`,
    modified: "",
  },
  {
    repo: FE, path: "src/lib/formatMoney.ts", status: "M",
    original: `export function formatMoney(amountMinor: number, currency: string, locale = navigator.language) {
  return new Intl.NumberFormat(locale, { style: "currency", currency }).format(amountMinor / 100);
}
`,
    modified: `// Missing amounts render as an em dash, not "NaN €", while the API fills the currency in.
export function formatMoney(amountMinor: number | null | undefined, currency: string | null | undefined, locale = navigator.language) {
  if (amountMinor == null || !currency) return "—";
  return new Intl.NumberFormat(locale, { style: "currency", currency }).format(amountMinor / 100);
}
`,
  },
  {
    repo: FE, path: "src/features/checkout/PriceSummary.tsx", status: "M",
    original: `import { formatMoney } from "@/lib/formatMoney";
import type { Quote } from "./types";

export function PriceSummary({ quote }: { quote: Quote }) {
  return (
    <dl className="grid grid-cols-2 gap-2 text-sm">
      <dt>Subtotal</dt>
      <dd className="text-right">{formatMoney(quote.subtotal, quote.currency.code)}</dd>
      <dt>VAT</dt>
      <dd className="text-right">{formatMoney(quote.tax, quote.currency.code)}</dd>
      <dt className="font-medium">Total</dt>
      <dd className="text-right font-medium">{formatMoney(quote.total, quote.currency.code)}</dd>
    </dl>
  );
}
`,
    modified: `import { formatMoney } from "@/lib/formatMoney";
import type { Quote } from "./types";

export function PriceSummary({ quote }: { quote: Quote }) {
  const currency = quote.currency?.code;
  return (
    <dl className="grid grid-cols-2 gap-2 text-sm">
      <dt>Subtotal</dt>
      <dd className="text-right">{formatMoney(quote.subtotal, currency)}</dd>
      <dt>VAT</dt>
      <dd className="text-right">{formatMoney(quote.tax, currency)}</dd>
      <dt className="font-medium">Total</dt>
      <dd className="text-right font-medium">{formatMoney(quote.total, currency)}</dd>
    </dl>
  );
}
`,
  },
];
