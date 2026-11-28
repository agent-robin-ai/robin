import { cn } from "@/lib/utils";
import { TerminalSquare } from "lucide-react";

// Images live in public/ (copied from assets/). The icon already has rounded corners.
export function RobinIcon({ className }: { className?: string }) {
  return <img src="/icon.png" alt="" draggable={false} className={cn("size-5 shrink-0 select-none", className)} />;
}

// The wordmark has dark text for light mode and white text for dark mode.
export function Wordmark({ className }: { className?: string }) {
  return (
    <span className={cn("inline-flex h-6 shrink-0", className)}>
      <img src="/logo-light.png" alt="Robin" draggable={false} className="h-full w-auto select-none dark:hidden" />
      <img src="/logo-dark.png" alt="Robin" draggable={false} className="hidden h-full w-auto select-none dark:block" />
    </span>
  );
}

export function SlackIcon({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" className={cn("size-3.5", className)} aria-hidden>
      <path fill="#E01E5A" d="M5.04 15.17a2.52 2.52 0 1 1-2.52-2.52h2.52v2.52Zm1.27 0a2.52 2.52 0 0 1 5.04 0v6.31a2.52 2.52 0 1 1-5.04 0v-6.31Z" />
      <path fill="#36C5F0" d="M8.83 5.04a2.52 2.52 0 1 1 2.52-2.52v2.52H8.83Zm0 1.27a2.52 2.52 0 0 1 0 5.04H2.52a2.52 2.52 0 0 1 0-5.04h6.31Z" />
      <path fill="#2EB67D" d="M18.96 8.83a2.52 2.52 0 1 1 2.52 2.52h-2.52V8.83Zm-1.27 0a2.52 2.52 0 0 1-5.04 0V2.52a2.52 2.52 0 1 1 5.04 0v6.31Z" />
      <path fill="#ECB22E" d="M15.17 18.96a2.52 2.52 0 1 1-2.52 2.52v-2.52h2.52Zm0-1.27a2.52 2.52 0 0 1 0-5.04h6.31a2.52 2.52 0 0 1 0 5.04h-6.31Z" />
    </svg>
  );
}

export function LinearIcon({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" className={cn("size-3.5 text-[#5E6AD2]", className)} aria-hidden>
      <path
        fill="currentColor"
        d="M2.9 13.95 10.05 21.1a9.5 9.5 0 0 1-7.15-7.15Zm-.4-2.3 9.85 9.85a9.4 9.4 0 0 0 2.2-.43L2.93 9.45a9.4 9.4 0 0 0-.43 2.2Zm.95-3.6 12.5 12.5c.5-.24.97-.52 1.42-.84L4.29 6.63c-.32.45-.6.92-.84 1.42Zm2.1-3.02a9.5 9.5 0 1 1 13.42 13.42L5.55 5.03Z"
      />
    </svg>
  );
}

export function GitHubIcon({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" className={cn("size-3.5", className)} aria-hidden>
      <path
        fill="currentColor"
        d="M12 .5a11.5 11.5 0 0 0-3.64 22.41c.58.1.79-.25.79-.56v-2c-3.2.7-3.87-1.37-3.87-1.37-.53-1.33-1.28-1.69-1.28-1.69-1.04-.71.08-.7.08-.7 1.16.08 1.77 1.19 1.77 1.19 1.03 1.76 2.7 1.25 3.35.96.1-.75.4-1.25.73-1.54-2.55-.29-5.24-1.28-5.24-5.69 0-1.26.45-2.28 1.19-3.09-.12-.29-.52-1.46.11-3.05 0 0 .97-.31 3.17 1.18a11 11 0 0 1 5.77 0c2.2-1.49 3.17-1.18 3.17-1.18.63 1.59.23 2.76.11 3.05.74.81 1.19 1.83 1.19 3.09 0 4.42-2.7 5.39-5.26 5.68.41.36.78 1.06.78 2.14v3.17c0 .31.21.67.8.56A11.5 11.5 0 0 0 12 .5Z"
      />
    </svg>
  );
}

export function BoatIcon({ className }: { className?: string }) {
  return <img src="/brands/boat.svg" alt="" draggable={false} className={cn("size-3.5 shrink-0 select-none object-contain", className)} />;
}

// A mask paints the transparent Daytona mark in the text color, so it works in both themes.
export function DaytonaIcon({ className }: { className?: string }) {
  return (
    <span
      aria-hidden
      className={cn("inline-block size-3.5 shrink-0 bg-current", className)}
      style={{ maskImage: "url(/brands/daytona.png)", maskSize: "contain", WebkitMaskImage: "url(/brands/daytona.png)", WebkitMaskSize: "contain" }}
    />
  );
}

export function SandboxIcon({ provider, className }: { provider: "boat" | "daytona"; className?: string }) {
  return provider === "daytona" ? <DaytonaIcon className={className} /> : <BoatIcon className={className} />;
}

export function SourceIcon({ source, className }: { source: string; className?: string }) {
  if (source === "slack") return <SlackIcon className={className} />;
  if (source === "linear") return <LinearIcon className={className} />;
  return <TerminalSquare className={cn("size-3.5 text-muted-foreground", className)} aria-hidden />;
}
