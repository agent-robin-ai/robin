import { useState, type ReactNode } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { ArrowUp, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

export function Composer({ placeholder, onSend, footer, hint, autoFocus, className, initialText = "" }: {
  placeholder: string;
  initialText?: string;
  onSend: (text: string) => Promise<unknown>;
  footer?: ReactNode;
  hint?: ReactNode;
  autoFocus?: boolean;
  className?: string;
}) {
  const [text, setText] = useState(initialText);
  const [busy, setBusy] = useState(false);
  const send = async () => {
    if (!text.trim() || busy) return;
    setBusy(true);
    try {
      await onSend(text.trim());
      setText("");
    } finally {
      setBusy(false);
    }
  };
  const sendButton = (
    <Button size="icon-sm" className="shrink-0 rounded-full" onClick={send} disabled={!text.trim() || busy} aria-label="Send">
      {busy ? <Loader2 className="animate-spin" /> : <ArrowUp />}
    </Button>
  );
  return (
    <div className={className}>
      <div className="rounded-2xl border bg-card shadow-[0_4px_24px_-8px_rgb(0_0_0/0.18)] transition-colors focus-within:border-foreground/25">
        {/* Without a footer it is one row, like a chat input; with one, the footer sits under the text. */}
        <div className={cn("flex items-end gap-2", footer ? "px-4 pt-3" : "py-2 pl-4 pr-2")}>
          <textarea
            autoFocus={autoFocus}
            value={text}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault();
                send();
              }
            }}
            placeholder={placeholder}
            rows={1}
            className={cn("block max-h-48 w-full resize-none bg-transparent text-sm leading-6 outline-none placeholder:text-muted-foreground field-sizing-content", footer ? "min-h-12" : "py-1")}
          />
          {!footer && sendButton}
        </div>
        {footer && (
          <div className="flex items-center gap-2 px-2.5 pb-2.5">
            <div className="flex min-w-0 flex-1 items-center gap-2">{footer}</div>
            {sendButton}
          </div>
        )}
      </div>
      {hint && <p className="mt-2 px-1 text-center text-[11px] text-muted-foreground">{hint}</p>}
    </div>
  );
}

export function Markdown({ children, className }: { children: string; className?: string }) {
  return (
    <div className={cn("prose prose-sm max-w-none dark:prose-invert prose-p:my-1.5 prose-pre:my-2 prose-pre:bg-muted prose-pre:text-foreground prose-code:before:content-none prose-code:after:content-none prose-code:rounded prose-code:bg-muted prose-code:px-1 prose-code:py-px prose-code:font-normal prose-headings:my-2 prose-ul:my-1.5 prose-li:my-0.5", className)}>
      <ReactMarkdown remarkPlugins={[remarkGfm]} components={{ a: (p) => <a {...p} target="_blank" rel="noreferrer" /> }}>
        {children}
      </ReactMarkdown>
    </div>
  );
}
