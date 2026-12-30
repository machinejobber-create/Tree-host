import {
  AlertTriangle, Brain, Check, CheckCircle2, FileText, Lightbulb, Loader2, PenLine, Trash2, XCircle, type LucideIcon,
} from "lucide-react";
import { cn } from "@/lib/utils";

// Status messages are written with a leading symbol ("✅ Uploaded", "❌ Failed"). Shown
// here with a matching icon instead of the emoji, so every status reads the same way.
const MARKS: [string, LucideIcon, string][] = [
  ["✅", CheckCircle2, "text-green-600"],
  ["❌", XCircle, "text-red-600"],
  ["⚠️", AlertTriangle, "text-amber-600"],
  ["⚠", AlertTriangle, "text-amber-600"],
  ["⏳", Loader2, "animate-spin text-gray-500"],
  ["📄", FileText, "text-gray-500"],
  ["✓", Check, "text-green-600"],
  ["🧠", Brain, "text-indigo-600"],
  ["✍️", PenLine, "text-gray-500"],
  ["💡", Lightbulb, "text-amber-500"],
  ["🗑️", Trash2, "text-red-600"],
];

/** `text` with its leading status symbol (if any) shown as an icon. */
export function StatusText({ text, className }: { text: string; className?: string }) {
  const trimmed = text.trimStart();
  const mark = MARKS.find(([symbol]) => trimmed.startsWith(symbol));
  if (!mark) return <span className={className}>{text}</span>;
  const [symbol, Icon, color] = mark;
  return (
    <span className={cn("inline-flex items-start gap-1.5", className)}>
      <Icon aria-hidden className={cn("mt-[0.15em] h-[1.05em] w-[1.05em] shrink-0", color)} />
      <span>{trimmed.slice(symbol.length).trimStart()}</span>
    </span>
  );
}
