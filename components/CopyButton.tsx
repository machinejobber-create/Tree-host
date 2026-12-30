"use client";

import { useEffect, useState } from "react";
import { AlertTriangle, Check, Copy } from "lucide-react";
import { Button } from "@/components/ui/button";

/** Small button that copies text to the clipboard and briefly confirms. */
export function CopyButton({ text, label = "Copy", className = "" }: { text: string; label?: string; className?: string }) {
  const [pending, setPending] = useState(false);
  const [feedback, setFeedback] = useState<{ text: string; success: boolean } | null>(null);
  const result = feedback?.text === text ? feedback : null;
  useEffect(() => {
    if (!feedback) return;
    const timer = window.setTimeout(() => setFeedback(null), 1500);
    return () => window.clearTimeout(timer);
  }, [feedback]);

  async function copy() {
    setPending(true);
    try {
      await navigator.clipboard.writeText(text);
      setFeedback({ text, success: true });
    } catch {
      setFeedback({ text, success: false });
    } finally {
      setPending(false);
    }
  }

  const Icon = result ? (result.success ? Check : AlertTriangle) : Copy;
  return (
    <Button
      type="button"
      variant="toolbar"
      size="compact"
      disabled={!text || pending}
      onClick={copy}
      className={className}
    >
      <Icon aria-hidden size={16} />
      <span aria-live="polite">{result ? (result.success ? "Copied" : "Copy failed") : label}</span>
    </Button>
  );
}
