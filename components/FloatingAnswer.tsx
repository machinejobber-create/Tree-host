"use client";

import { useEffect, useRef, useState, type PointerEvent } from "react";
import { createPortal } from "react-dom";
import { Maximize2, Minimize2, MoveDiagonal2, PictureInPicture2, X } from "lucide-react";
import { isDesktopApp } from "@/lib/desktop";

interface Props {
  onBody: (body: HTMLDivElement | null) => void;
  hasAnswer: boolean;
  loading: boolean;
  active: boolean;
}

const opacityKey = "floatingAnswerOpacity";
const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value));

export function FloatingAnswer({ onBody, hasAnswer, loading, active }: Props) {
  const [host, setHost] = useState<HTMLElement | null>(null);
  const popup = useRef<Window | null>(null);
  const panel = useRef<HTMLElement>(null);
  const [opacity, setOpacity] = useState(90);
  const [expanded, setExpanded] = useState(false);
  const [bounds, setBounds] = useState({ x: 20, y: 70, width: 550, height: 245 });
  const prior = useRef(bounds);
  const drag = useRef<{ resize: boolean; x: number; y: number; box: typeof bounds } | null>(null);
  const [error, setError] = useState("");

  useEffect(() => {
    const saved = Number(localStorage.getItem(opacityKey));
    if (saved >= 20 && saved <= 100) setOpacity(saved);
    return () => { popup.current?.close(); };
  }, []);

  const close = () => {
    popup.current?.close();
    popup.current = null;
    setHost(null);
    setExpanded(false);
  };

  function open() {
    if (host) return close();
    setError("");
    if (!isDesktopApp()) {
      setBounds({ x: 12, y: 60, width: Math.min(550, innerWidth - 24), height: Math.min(245, innerHeight - 60) });
      setHost(document.body);
      return;
    }
    const child = window.open("about:blank", "interview-floating-answer", "popup,width=550,height=245");
    if (!child) { setError("Could not open the floating answer window."); return; }
    popup.current = child;
    child.document.title = "Floating answer";
    child.document.body.style.margin = "0";
    child.addEventListener("pagehide", () => {
      if (popup.current !== child) return;
      popup.current = null;
      setHost(null);
      setExpanded(false);
    }, { once: true });
    setHost(child.document.body);
  }

  function startDrag(e: PointerEvent<HTMLElement>, resize: boolean) {
    if (expanded || e.button !== 0 || (!resize && (popup.current || (e.target as Element).closest("button,label")))) return;
    const rect = panel.current!.getBoundingClientRect();
    drag.current = { resize, x: e.screenX, y: e.screenY, box: { x: rect.x, y: rect.y, width: rect.width, height: rect.height } };
    e.currentTarget.setPointerCapture(e.pointerId);
  }
  function move(e: PointerEvent<HTMLElement>) {
    const d = drag.current;
    if (!d || !e.currentTarget.hasPointerCapture(e.pointerId)) return;
    const dx = e.screenX - d.x, dy = e.screenY - d.y;
    if (d.resize && popup.current) {
      popup.current.resizeTo(Math.max(300, d.box.width + dx), Math.max(155, d.box.height + dy));
    } else if (d.resize) {
      setBounds({ ...d.box, width: clamp(d.box.width + dx, Math.min(280, innerWidth - d.box.x), innerWidth - d.box.x),
        height: clamp(d.box.height + dy, Math.min(150, innerHeight - d.box.y), innerHeight - d.box.y) });
    } else {
      setBounds({ ...d.box, x: clamp(d.box.x + dx, 0, innerWidth - d.box.width), y: clamp(d.box.y + dy, 0, innerHeight - d.box.height) });
    }
  }
  function expand() {
    const child = popup.current;
    if (child) {
      if (expanded) {
        const b = prior.current;
        child.resizeTo(b.width, b.height);
        child.moveTo(b.x, b.y);
      } else {
        prior.current = { x: child.screenX, y: child.screenY, width: child.outerWidth, height: child.outerHeight };
        const display = child.screen as Screen & { availLeft?: number; availTop?: number };
        child.moveTo(display.availLeft ?? 0, display.availTop ?? 0);
        child.resizeTo(child.screen.availWidth, child.screen.availHeight);
      }
    }
    setExpanded(!expanded);
  }
  const full = expanded || !!popup.current;
  return <>
    <button type="button" aria-pressed={!!host} onClick={open}
      className="flex items-center gap-2 rounded-lg px-2 py-2 text-sm text-gray-700 hover:bg-gray-50 aria-pressed:bg-indigo-50">
      <PictureInPicture2 aria-hidden size={16} />Floating answer
    </button>
    {error && <span role="alert">{error}</span>}
    {host && (active || popup.current) && createPortal(<>
      <link rel="stylesheet" href={new URL("/floating-answer.css", window.location.href).href} />
      <section ref={panel} className="floating-answer" role="dialog" aria-label="Floating answer"
        data-native={!!popup.current} style={{ backgroundColor: `rgb(25 27 31 / ${opacity}%)`,
          left: full ? 0 : bounds.x, top: full ? 0 : bounds.y, width: full ? "100vw" : bounds.width, height: full ? "100vh" : bounds.height }}>
        <header onPointerDown={e => startDrag(e, false)} onPointerMove={move} onLostPointerCapture={() => { drag.current = null; }}>
          <span className="fa-language">English</span>
          <label>Opacity <input type="range" min="20" max="100" value={opacity} onChange={e => {
            const value = Number(e.target.value); setOpacity(value); localStorage.setItem(opacityKey, String(value));
          }} /><output>{opacity}%</output></label>
          <button type="button" aria-label={expanded ? "Restore size" : "Expand answer"} onClick={expand}>{expanded ? <Minimize2 /> : <Maximize2 />}</button>
          <button type="button" aria-label="Close floating answer" onClick={close}><X /></button>
        </header>
        <div className="fa-scroll">
          {!hasAnswer && <p>{loading ? "Preparing answer…" : "Waiting for the current answer…"}</p>}
          <div ref={onBody} />
        </div>
        {!expanded && <button type="button" aria-label="Resize floating answer" className="fa-grip"
          onPointerDown={e => startDrag(e, true)} onPointerMove={move} onLostPointerCapture={() => { drag.current = null; }}>
          <MoveDiagonal2 /></button>}
      </section>
    </>, host)}
  </>;
}
