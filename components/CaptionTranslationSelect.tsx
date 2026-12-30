"use client";

import { cn } from "@/lib/utils";
import {
  TRANSLATION_LANGUAGES, prepareTranslator, translationLanguage, useTranslationLanguage, useTranslatorStatus,
} from "@/lib/translation";

interface CaptionTranslationSelectProps {
  className?: string;
  // Compact: for the caption panel header (status in a short line next to the menu).
  compact?: boolean;
}

/** "Translate: Off / language" menu with the translator's status. */
export function CaptionTranslationSelect({ className, compact = false }: CaptionTranslationSelectProps) {
  const [language, setLanguage] = useTranslationLanguage();
  const status = useTranslatorStatus(language);
  const name = translationLanguage(language)?.name ?? "";

  const choose = (code: string) => {
    setLanguage(code);
    if (code) void prepareTranslator(code);
  };

  const statusText =
    status.kind === "loading" ? `Preparing ${name}…`
      : status.kind === "error" ? status.message
        : status.kind === "ready"
          ? compact ? "via LLM" : `Ready: translated into ${name} by the LLM on Groq, with your key.`
          : "";

  return (
    <div className={cn("flex min-w-0 max-w-full flex-wrap items-center gap-2 text-xs", className)}>
      <label className="flex min-w-0 max-w-full flex-wrap items-center gap-1 text-gray-600">
        <span>Translate</span>
        <select
          aria-label="Translate captions into"
          value={language}
          onChange={event => choose(event.target.value)}
          className="min-w-0 max-w-full rounded border border-gray-300 bg-white px-1.5 py-1 text-xs text-gray-800 focus:border-blue-400 focus:outline-none"
        >
          <option value="">Off</option>
          {TRANSLATION_LANGUAGES.map(option => (
            <option key={option.code} value={option.code}>
              {option.name}
            </option>
          ))}
        </select>
      </label>
      {statusText && (
        <span role="status" className={cn(status.kind === "error" ? "text-amber-700" : "text-gray-500")}>
          {statusText}
        </span>
      )}
    </div>
  );
}
