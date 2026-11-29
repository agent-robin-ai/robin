import { flushSync } from "react-dom";

// Animates a layout change with the View Transitions API where the browser has it; otherwise it changes at once.
// Elements with the same view-transition-name (the composer) glide between their old and new places.
// The promise settles when the animation ends, so a following transition does not cut it short.
export function transition(update: () => void): Promise<void> {
  const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  if (!document.startViewTransition || reduce) {
    update();
    return Promise.resolve();
  }
  // A skipped transition rejects; the update itself still happens, so that is not an error here.
  return document.startViewTransition(() => flushSync(update)).finished.catch(() => {});
}
