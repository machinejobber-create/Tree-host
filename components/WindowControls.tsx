"use client";

import { Focus, Pin, ShieldCheck, type LucideIcon } from "lucide-react";
import { useEffect, useState } from "react";
import { Switch } from "@/components/ui/switch";
import { isDesktopApp, type WindowState } from "@/lib/desktop";

type Toggle = "alwaysOnTop" | "stealth" | "preserveFocus";

const ROWS: { key: Toggle; title: string; detail: string; shortcut?: string }[] = [
  {
    key: "preserveFocus",
    title: "Preserve focus in other apps",
    detail: "Click the assistant while keeping keyboard input in the active app. Turn this off to type here.",
    shortcut: "Ctrl+Shift+F",
  },
  {
    key: "alwaysOnTop",
    title: "Keep on top",
    detail: "The window stays above other apps, including full-screen calls.",
    shortcut: "Ctrl+Shift+T",
  },
  {
    key: "stealth",
    title: "Stealth",
    detail: "Hides the window from screen sharing, recordings and screenshots, and from the taskbar.",
    shortcut: "Ctrl+Shift+S",
  },
];

/** The window's state, kept current (also when a keyboard shortcut changes it). Desktop app only. */
function useWindowState() {
  const [state, setState] = useState<WindowState | null>(null);
  const [error, setError] = useState("");

  useEffect(() => {
    const bridge = window.interviewDesktop;
    if (!bridge) return;
    bridge.getWindowState().then(setState).catch(() => setError("Could not read the window settings."));
    return bridge.onWindowState(setState);
  }, []);

  const change = (key: Toggle, value: boolean) => {
    setError("");
    window.interviewDesktop?.setWindowState({ [key]: value }).then(setState).catch(() => setError("Could not change the window."));
  };
  return { state: isDesktopApp() ? state : null, error, change };
}

const BADGES: { key: Toggle; label: string; Icon: LucideIcon; shortcut?: string }[] = [
  { key: "preserveFocus", label: "Keep focus", Icon: Focus, shortcut: "Ctrl+Shift+F" },
  { key: "alwaysOnTop", label: "On top", Icon: Pin, shortcut: "Ctrl+Shift+T" },
  { key: "stealth", label: "Stealth", Icon: ShieldCheck, shortcut: "Ctrl+Shift+S" },
];

/** Buttons showing whether each window mode is on; a click turns it on or off. */
export function WindowStatusButtons({ collapsed = false }: { collapsed?: boolean }) {
  const { state, change } = useWindowState();
  if (!state) return null;
  return (
    <div className={`grid w-full min-w-0 gap-1 ${collapsed ? "grid-cols-1" : "grid-cols-3"}`} role="group" aria-label="Window modes">
      {BADGES.map(({ key, label, Icon, shortcut }) => {
        const on = state[key];
        return (
          <button
            key={key}
            type="button"
            onClick={() => change(key, !on)}
            aria-label={label}
            aria-pressed={on}
            title={`${label}: ${on ? "on" : "off"}${shortcut ? ` (${shortcut})` : ""}`}
            className={`relative flex min-w-0 flex-col items-center justify-center gap-1 rounded-md px-1 py-2 text-[11px] font-medium transition-colors ${on ? "bg-emerald-600/25 text-emerald-300 hover:bg-emerald-600/35" : "bg-white/5 text-gray-500 hover:bg-white/10 hover:text-gray-300"}`}
          >
            <Icon aria-hidden className="h-3.5 w-3.5 shrink-0" strokeWidth={2} />
            {!collapsed && <span className="leading-tight">{label}</span>}
            <span aria-hidden className={`absolute right-1 top-1 h-1.5 w-1.5 rounded-full ${on ? "bg-emerald-400" : "bg-gray-600"}`} />
          </button>
        );
      })}
    </div>
  );
}

/** Desktop window settings. */
export function WindowControls() {
  const { state, error, change } = useWindowState();
  if (!state) return null;

  return (
    <section className="rounded-lg border border-gray-200 bg-white p-4">
      <h3 className="text-sm font-semibold text-gray-800">Window</h3>
      <div className="mt-3 space-y-3">
        {ROWS.map(row => (
          <div key={row.key} className="flex items-center justify-between gap-4">
            <div>
              <p className="text-sm font-medium text-gray-800">
                {row.title}
                {row.shortcut && <kbd className="ml-2 rounded border border-gray-300 bg-gray-50 px-1.5 py-0.5 text-[11px] font-normal text-gray-600">{row.shortcut}</kbd>}
              </p>
              <p className="text-xs text-gray-500">{row.detail}</p>
            </div>
            <Switch checked={state[row.key]} onCheckedChange={value => change(row.key, value)} aria-label={row.title} />
          </div>
        ))}
      </div>
      <p className="mt-3 text-xs text-gray-500">
        <kbd className="rounded border border-gray-300 bg-gray-50 px-1.5 py-0.5 text-[11px]">Ctrl+Shift+H</kbd> hides or shows the window instantly, from any app.
      </p>
      {error && <p className="mt-2 text-xs text-red-600">{error}</p>}
    </section>
  );
}
