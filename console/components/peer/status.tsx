import { cn } from "@/lib/utils";
import type { Status } from "@/lib/api";

type Tone = "idle" | "progress" | "attention" | "done" | "failed";

export const STATUS: Record<Status, { label: string; tone: Tone }> = {
  new: { label: "Starting", tone: "progress" },
  triaging: { label: "Investigating", tone: "progress" },
  fixing: { label: "Fixing", tone: "progress" },
  working: { label: "Working", tone: "progress" },
  awaiting_decision: { label: "Needs your decision", tone: "attention" },
  idle: { label: "Waiting for you", tone: "idle" },
  pr_open: { label: "PR open", tone: "attention" },
  declined: { label: "Handed off", tone: "idle" },
  done: { label: "Closed", tone: "done" },
  failed: { label: "Failed", tone: "failed" },
};

const DOT: Record<Tone, string> = {
  idle: "bg-st-idle",
  progress: "bg-st-progress animate-pulse",
  attention: "bg-st-attention",
  done: "bg-st-done",
  failed: "bg-st-failed",
};

export const isWorking = (s: Status) => STATUS[s]?.tone === "progress";
export const isActive = (s: Status) => !["done", "failed", "declined"].includes(s);

export function StatusDot({ status, className }: { status: Status; className?: string }) {
  return <span className={cn("inline-block size-1.5 shrink-0 rounded-full", DOT[STATUS[status]?.tone ?? "idle"], className)} />;
}

export function StatusPill({ status }: { status: Status }) {
  return (
    <span className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full border bg-background px-2 py-0.5 text-xs text-muted-foreground">
      <StatusDot status={status} />
      {STATUS[status]?.label ?? status}
    </span>
  );
}
