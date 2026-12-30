"use client";

import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { ChevronDown, ChevronUp } from "lucide-react";
import { cn } from "@/lib/utils";

// Two areas side by side (or one above the other) with a handle between them to drag
// their sizes; double-click the handle to restore the default. The size is remembered.

interface SplitProps {
  /** "horizontal": side by side; "vertical": one above the other. */
  direction: "horizontal" | "vertical";
  /** Remembers the size under this name (localStorage). */
  id: string;
  /** The first area's default share, in percent. */
  defaultSize: number;
  /** The smallest share either area can get, in percent. */
  minSize?: number;
  secondCollapsed?: boolean;
  onToggleSecond?: () => void;
  first: ReactNode;
  second: ReactNode;
  className?: string;
  /** Accessible name of the handle, for example "Resize answer and captions". */
  label: string;
}

const STORAGE_PREFIX = "splitSize:";

function savedSize(id: string, fallback: number) {
  try {
    const value = Number(localStorage.getItem(STORAGE_PREFIX + id));
    return Number.isFinite(value) && value > 0 && value < 100 ? value : fallback;
  } catch {
    return fallback;
  }
}

export function Split({ direction, id, defaultSize, minSize = 15, secondCollapsed = false, onToggleSecond, first, second, className, label }: SplitProps) {
  const [size, setSize] = useState(defaultSize);
  const [dragging, setDragging] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);
  const horizontal = direction === "horizontal";
  const clamp = useCallback((value: number) => Math.min(100 - minSize, Math.max(minSize, value)), [minSize]);

  // The saved size, once on this computer (not during server rendering).
  useEffect(() => setSize(clamp(savedSize(id, defaultSize))), [id, defaultSize, clamp]);

  const save = useCallback((value: number) => {
    try { localStorage.setItem(STORAGE_PREFIX + id, String(Math.round(value * 10) / 10)); } catch { /* not remembered */ }
  }, [id]);

  const startDrag = (event: React.PointerEvent<HTMLDivElement>) => {
    const container = containerRef.current;
    if (!container) return;
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    setDragging(true);
    const box = container.getBoundingClientRect();
    let latest = size;
    const move = (e: PointerEvent) => {
      const share = horizontal ? ((e.clientX - box.left) / box.width) * 100 : ((e.clientY - box.top) / box.height) * 100;
      latest = clamp(share);
      setSize(latest);
    };
    const end = () => {
      setDragging(false);
      save(latest);
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", end);
      window.removeEventListener("pointercancel", end);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", end);
    window.addEventListener("pointercancel", end);
  };

  const onKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    const step = event.shiftKey ? 10 : 2;
    const back = horizontal ? "ArrowLeft" : "ArrowUp";
    const forward = horizontal ? "ArrowRight" : "ArrowDown";
    if (event.key !== back && event.key !== forward) return;
    event.preventDefault();
    const next = clamp(size + (event.key === forward ? step : -step));
    setSize(next);
    save(next);
  };

  const reset = () => {
    setSize(defaultSize);
    save(defaultSize);
  };

  return (
    <div
      ref={containerRef}
      className={cn("flex min-h-0 min-w-0", horizontal ? "flex-row" : "flex-col", dragging && "select-none", className)}
    >
      <div className="min-h-0 min-w-0 overflow-hidden" style={{ flex: secondCollapsed ? "1 1 0%" : `0 0 calc(${size}% - 4px)` }}>
        {first}
      </div>
      <div className={cn("relative flex shrink-0", horizontal ? "w-2 flex-col" : "h-2 flex-row", onToggleSecond && "h-6 items-center")}>
      <div
        hidden={secondCollapsed}
        role="separator"
        aria-label={label}
        aria-orientation={horizontal ? "vertical" : "horizontal"}
        aria-valuenow={Math.round(size)}
        aria-valuemin={minSize}
        aria-valuemax={100 - minSize}
        tabIndex={0}
        title="Drag to resize · double-click to reset"
        onPointerDown={startDrag}
        onDoubleClick={reset}
        onKeyDown={onKeyDown}
        className={cn(
          "group relative flex flex-1 items-center justify-center rounded transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-400",
          secondCollapsed && "!hidden",
          horizontal ? "w-2 cursor-col-resize" : "h-2 cursor-row-resize",
          dragging ? "bg-blue-200" : "hover:bg-blue-100",
        )}
      >
        <span className={cn(
          "rounded-full bg-gray-300 transition-colors group-hover:bg-blue-400",
          horizontal ? "h-8 w-1" : "h-1 w-8",
          dragging && "bg-blue-500",
        )} />
      </div>
      {onToggleSecond && (
        <button type="button" aria-expanded={!secondCollapsed} aria-label={secondCollapsed ? "Show tools" : "Hide tools"}
          title={secondCollapsed ? "Show tools" : "Hide tools"} onClick={onToggleSecond}
          className="absolute left-1/2 top-1/2 flex h-6 w-14 -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full border border-gray-300 bg-white text-gray-600 hover:border-blue-400 hover:text-blue-700">
          {secondCollapsed ? <ChevronUp size={16} /> : <ChevronDown size={16} />}
        </button>
      )}
      </div>
      <div hidden={secondCollapsed} className="min-h-0 min-w-0 flex-1 overflow-hidden">
        {second}
      </div>
    </div>
  );
}
