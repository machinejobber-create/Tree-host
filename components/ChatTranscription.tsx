"use client";

import { useState, useEffect, useLayoutEffect, useMemo, useRef } from "react";
import { cn } from "@/lib/utils";
import { AudioLines, Briefcase, UserRound } from "lucide-react";
import { CaptionTranslationSelect } from "@/components/CaptionTranslationSelect";
import { translationLanguage, useTranslationLanguage, useTranslations, useTranslatorStatus } from "@/lib/translation";
import { NO_LIVE_WORDS, continuesBubble, type LiveWords } from "@/lib/transcriptionManager";

export interface ChatMessage {
  id: string;
  text: string;
  timestamp: string;
  updatedAt?: string;
  speaker: 'user' | 'system' | 'external';
  isInterim?: boolean;
}

/** A speaker's round avatar: the interviewer (briefcase, blue) or you (person, green). */
function SpeakerAvatar({ me, live = false }: { me: boolean; live?: boolean }) {
  const Icon = me ? UserRound : Briefcase;
  return (
    <span
      aria-hidden
      className={cn(
        "mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-full shadow-sm ring-2 ring-white",
        me ? "bg-gradient-to-br from-emerald-500 to-green-600" : "bg-gradient-to-br from-blue-500 to-indigo-600",
        live && "animate-pulse",
      )}
    >
      <Icon className="h-3.5 w-3.5 text-white" strokeWidth={2.25} />
    </span>
  );
}

function formatTime(timestamp: string) {
  const date = new Date(timestamp);
  if (Number.isNaN(date.getTime())) return timestamp;
  return date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });
}

export function formatChatTranscript(messages: ChatMessage[]) {
  return messages.map(message => `[${formatTime(message.timestamp)}] ${message.text}`).join("\n");
}

interface ChatTranscriptionProps {
  messages: ChatMessage[];
  className?: string;
  // Words each speaker is saying right now, streamed live: inside the newest bubble when they
  // continue it, else in a live bubble of their own.
  interim?: LiveWords;
}

export function ChatTranscription({ messages, className, interim = NO_LIVE_WORDS }: ChatTranscriptionProps) {
  const live = { external: interim.interviewer.trim(), user: interim.me.trim() };
  const lastMessage = messages[messages.length - 1];
  // Live words that continue the newest bubble are shown inside it.
  const inlineSpeaker = (["external", "user"] as const).find(speaker => live[speaker] && continuesBubble(lastMessage, speaker));
  const scrollRef = useRef<HTMLDivElement>(null);
  // Follow the newest caption unless the user scrolled up to read earlier ones.
  const [followLatest, setFollowLatest] = useState(true);
  const lastMessageId = messages[messages.length - 1]?.id;

  // Translation of finished captions (in-progress ones are translated once final).
  const [language] = useTranslationLanguage();
  // The language, while its translator is working (nothing is shown under captions before).
  const translatorReady = useTranslatorStatus(language).kind === "ready";
  const target = translatorReady ? translationLanguage(language) : undefined;
  const finalTexts = useMemo(
    () => messages.filter(m => !m.isInterim).map(m => m.text.trim()).filter(Boolean),
    [messages],
  );
  const translations = useTranslations(finalTexts, language);
  const translationCount = Object.keys(translations).length;

  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (el && followLatest) el.scrollTop = el.scrollHeight;
  }, [lastMessageId, interim, messages, followLatest, translationCount]);

  // Keep the newest caption visible when the panel is resized.
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const observer = new ResizeObserver(() => {
      if (followLatest) el.scrollTop = el.scrollHeight;
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [followLatest]);

  const handleScroll = () => {
    const el = scrollRef.current;
    if (!el) return;
    setFollowLatest(el.scrollHeight - el.scrollTop - el.clientHeight < 40);
  };

  const jumpToLatest = () => {
    const el = scrollRef.current;
    if (el) el.scrollTo({ top: el.scrollHeight, behavior: "smooth" });
    setFollowLatest(true);
  };


  // The candidate: captions of the microphone (or the candidate's voice in the computer's sound).
  const getSpeakerInfo = (speaker: string) => speaker === "user"
    ? { me: true, name: "Me", textColor: "text-emerald-700" }
    : { me: false, name: "Interviewer", textColor: "text-blue-700" };

  return (
    <div data-testid="live-captions" className={cn("flex flex-col h-full", className)}>
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-2 p-2 border-b bg-gray-50">
        <div className="flex flex-wrap items-center gap-1.5">
          <div className="w-3 h-3 bg-green-500 rounded-full animate-pulse"></div>
          <h3 className="font-medium text-gray-700">Live Transcription</h3>
          <span className="text-xs text-gray-500">({messages.length} messages)</span>
        </div>
      </div>

      {/* Legend */}
      <div className="px-3 py-2 bg-gray-50 border-b text-xs text-gray-600">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <span className="flex items-center gap-1.5"><span className="h-2 w-2 rounded-full bg-blue-500" />Interviewer</span>
            <span className="flex items-center gap-1.5"><span className="h-2 w-2 rounded-full bg-emerald-500" />Me</span>
          </div>
          <CaptionTranslationSelect compact />
        </div>
      </div>

      {/* Messages */}
      <div className="relative flex-1 min-h-0">
      <div
        ref={scrollRef}
        onScroll={handleScroll}
        className="h-full overflow-y-auto p-3 space-y-3"
      >
        {messages.length === 0 && !live.external && !live.user ? (
          <div className="flex items-center justify-center h-full text-gray-500">
            <div className="text-center">
              <AudioLines aria-hidden className="mx-auto mb-2 h-7 w-7 text-gray-400" />
              <p className="text-sm">Start listening to see transcription...</p>
              <p className="text-xs mt-1">Interviewer audio will appear here</p>
            </div>
          </div>
        ) : (
          messages.map((message) => {
            const speakerInfo = getSpeakerInfo(message.speaker);

            return (
              <div
                key={message.id}
                className={cn("flex items-start gap-2", speakerInfo.me && "flex-row-reverse")}
              >
                <SpeakerAvatar me={speakerInfo.me} />
                <div
                  className={cn(
                    "max-w-[85%] rounded-2xl px-3 py-2 shadow-sm",
                    speakerInfo.me
                      ? "rounded-tr-sm bg-emerald-50 ring-1 ring-emerald-100"
                      : "rounded-tl-sm bg-blue-50 ring-1 ring-blue-100",
                    message.isInterim && "opacity-70 italic"
                  )}
                >
                  {/* Speaker header */}
                  <div className={cn(
                    "flex items-center gap-2 mb-0.5 text-xs font-semibold",
                    speakerInfo.textColor
                  )}>
                    <span>{speakerInfo.name}</span>
                    <span className="ml-auto font-normal tabular-nums text-gray-400">
                      {formatTime(message.timestamp)}
                    </span>
                  </div>

                  {/* Message text */}
                  <div className={cn(
                    "text-sm text-gray-800",
                    message.isInterim && "text-gray-600"
                  )}>
                    {message.text}
                    {message.id === lastMessageId && inlineSpeaker && (
                      <span className="ml-1 italic text-gray-500" aria-live="off">
                        {live[inlineSpeaker]}
                        <span className="ml-1 inline-block h-1.5 w-1.5 animate-pulse rounded-full bg-current align-middle" />
                      </span>
                    )}
                    {message.isInterim && (
                      <span className="ml-1 text-gray-400">...</span>
                    )}
                  </div>

                  {/* Translation of the finished caption */}
                  {target && !message.isInterim && translations[message.text.trim()] !== "" && (
                    <div
                      data-testid="caption-translation"
                      lang={target.code}
                      dir={target.rtl ? "rtl" : "ltr"}
                      className="mt-1 border-t border-black/10 pt-1 text-sm text-gray-500"
                    >
                      {translations[message.text.trim()] ?? <span className="text-gray-400">…</span>}
                    </div>
                  )}
                </div>
              </div>
            );
          })
        )}
        {(["external", "user"] as const).filter(speaker => live[speaker] && speaker !== inlineSpeaker).map(speaker => {
          const me = speaker === "user";
          return (
            <div key={speaker} className={cn("flex items-start gap-2", me && "flex-row-reverse")} aria-live="off">
              <SpeakerAvatar me={me} live />
              <div className={cn(
                "max-w-[85%] rounded-2xl border border-dashed px-3 py-2",
                me ? "rounded-tr-sm border-emerald-300 bg-emerald-50/60" : "rounded-tl-sm border-blue-300 bg-blue-50/60",
              )}>
                <div className={cn("flex items-center gap-2 mb-0.5 text-xs font-semibold", me ? "text-emerald-700" : "text-blue-700")}>
                  <span>{me ? "Me" : "Interviewer"}</span>
                  <span className="ml-auto flex items-center gap-1 font-normal text-gray-400">
                    <span className={cn("h-1.5 w-1.5 rounded-full animate-pulse", me ? "bg-emerald-500" : "bg-blue-500")} />
                    speaking…
                  </span>
                </div>
                <div className="text-sm italic text-gray-600">{live[speaker]}</div>
              </div>
            </div>
          );
        })}
      </div>
      {!followLatest && messages.length > 0 && (
        <button
          type="button"
          onClick={jumpToLatest}
          className="absolute bottom-3 left-1/2 -translate-x-1/2 rounded-full bg-blue-600 px-3 py-1 text-xs text-white shadow hover:bg-blue-700"
        >
          ↓ Latest
        </button>
      )}
      </div>
    </div>
  );
}
