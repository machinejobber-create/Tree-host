"use client";

import { useEffect, useMemo, useState } from "react";
import { ANSWER_MODELS, modelName } from "@/lib/models";
import { providerName, type CaptionProvider } from "@/lib/captions";
import {
  FREE, GROQ_PLAN_TPM, PART_NAMES, PRICES, captionCostAllTime, clearUsage, dayCost, dayKey, emptyDayUsage, freeEmbedTokens, groqCost, groqTokens,
  minuteLeft, monthUsage, onFreeGroqPlan, requestsLeftNow, sumTotals, type UsageStore,
  type DayUsage, type GroqTotals,
} from "@/lib/usage";
import type { GroqPart } from "@/lib/usageReport";


/** "$0.42", "$0.0031", "$0" */
export function formatCost(dollars: number) {
  if (!dollars) return "$0";
  if (dollars < 0.0001) return "under $0.0001";
  if (dollars < 0.01) return `$${dollars.toFixed(4)}`;
  return `$${dollars.toFixed(2)}`;
}

const number = (n: number) => Math.round(n).toLocaleString("en-US");

function minutes(seconds: number) {
  const total = Math.round(seconds / 60);
  return total < 60 ? `${total} min` : `${Math.floor(total / 60)} h ${total % 60} min`;
}

function monthName(month: string) {
  const [year, m] = month.split("-").map(Number);
  return new Date(year, m - 1, 1).toLocaleDateString(undefined, { month: "long", year: "numeric" });
}

function groqTotals(day: DayUsage): GroqTotals {
  return sumTotals(Object.values(day.groq).flatMap(parts => Object.values(parts).filter((t): t is GroqTotals => !!t)));
}

function Card({ label, value, detail }: { label: string; value: string; detail?: string }) {
  return (
    <div className="rounded-lg border border-gray-200 bg-white p-4">
      <div className="text-xs uppercase tracking-wide text-gray-500">{label}</div>
      <div className="mt-1 text-2xl font-semibold tabular-nums text-gray-800">{value}</div>
      {detail && <div className="mt-1 text-xs text-gray-500">{detail}</div>}
    </div>
  );
}

function Section({ title, children, note }: { title: string; children: React.ReactNode; note?: string }) {
  return (
    <section className="rounded-lg border border-gray-200 bg-white">
      <div className="border-b bg-gray-50 px-4 py-2">
        <h3 className="font-semibold text-gray-800">{title}</h3>
        {note && <p className="text-xs text-gray-500">{note}</p>}
      </div>
      <div className="overflow-x-auto p-4">{children}</div>
    </section>
  );
}

const th = "px-2 py-1 text-left text-xs font-medium uppercase tracking-wide text-gray-500";
const td = "px-2 py-1.5 tabular-nums text-gray-700";

function duration(ms: number) {
  const minutesLeft = Math.max(1, Math.round(ms / 60_000));
  return minutesLeft < 60 ? `${minutesLeft} min` : `${Math.floor(minutesLeft / 60)} h ${minutesLeft % 60} min`;
}

/** One allowance: a bar of what is left, "N of M left", and a note. */
function Allowance({ id, label, left, limit, unit, note }: {
  id: string; label: string; left: number; limit: number; unit: string; note?: string;
}) {
  const shown = Math.max(0, Math.min(limit, left));
  const share = limit ? shown / limit : 0;
  const money = unit === "$";
  return (
    <div data-testid={`allowance-${id}`}>
      <div className="mb-1 flex flex-wrap justify-between gap-x-3 text-sm">
        <span className="text-gray-700">{label}</span>
        <span className="tabular-nums text-gray-600">
          {money ? `$${shown.toFixed(2)} of $${number(limit)}` : `${number(shown)} of ${number(limit)} ${unit}`} left
        </span>
      </div>
      <div className="h-2 rounded bg-gray-200" role="meter" aria-label={`${label}: left`} aria-valuemin={0} aria-valuemax={limit} aria-valuenow={shown}>
        <div className={`h-2 rounded ${share < 0.1 ? "bg-red-500" : share < 0.25 ? "bg-amber-500" : "bg-emerald-500"}`} style={{ width: `${Math.round(share * 100)}%` }} />
      </div>
      {note && <p className="mt-0.5 text-xs text-gray-500">{note}</p>}
    </div>
  );
}

function PlanAllowances({ store, scope }: { store: UsageStore; scope: string }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  const today = store.days[dayKey()];
  const month = dayKey().slice(0, 7);
  const thisMonth = monthUsage(store, month);
  const embedFree = freeEmbedTokens(month);

  return (
    <div className="grid gap-6 lg:grid-cols-2">
      {ANSWER_MODELS.map(({ id }) => {
        const budget = store.limits[id];
        const free = onFreeGroqPlan(budget);
        const used = groqTokens(today, id);
        const requestsLeft = budget ? requestsLeftNow(budget, now) : null;
        const resetIn = budget?.requestsResetAt ? budget.requestsResetAt - now : 0;
        return (
          <div key={id} className="space-y-3 rounded border border-gray-100 p-3">
            <div className="flex items-baseline justify-between">
              <h4 className="font-semibold text-gray-800">Groq · {modelName(id)}</h4>
              <span className="text-xs text-gray-500">{free ? "Free plan" : "Developer plan"}</span>
            </div>
            {requestsLeft !== null && budget?.requestsLimit ? (
              <Allowance
                id={`${modelName(id)}-requests`}
                label="Requests today"
                left={requestsLeft}
                limit={budget.requestsLimit}
                unit="requests"
                note={`From Groq${resetIn > 0 ? ` · all back in ${duration(resetIn)}` : ""}`}
              />
            ) : free ? (
              <Allowance
                id={`${modelName(id)}-requests`}
                label="Requests today"
                left={FREE.groq.requestsPerDay - used.requests}
                limit={FREE.groq.requestsPerDay}
                unit="requests"
                note={`Counted ${scope} until Groq reports it with your next reply`}
              />
            ) : (
              <p className="text-sm text-gray-700">{number(used.requests)} requests recorded today · {number(budget?.requestsLimit || 500_000)} requests per day</p>
            )}
            {free ? (
              <Allowance
                id={`${modelName(id)}-tokens-day`}
                label="Tokens today"
                left={FREE.groq.tokensPerDay - used.tokens}
                limit={FREE.groq.tokensPerDay}
                unit="tokens"
                note={`Counted ${scope} · about ${number(Math.max(0, FREE.groq.tokensPerDay - used.tokens) / 12_000)} more answers`}
              />
            ) : (
              <div data-testid={`allowance-${modelName(id)}-tokens-day`}>
                <p className="text-sm text-gray-700">{number(used.tokens)} tokens recorded today</p>
                <p className="text-xs text-gray-500">Groq lists no separate daily token cap for this model on the Developer Plan.</p>
              </div>
            )}
            {!free && <p className="text-xs text-gray-500">Published rate of 1,000 requests per minute.</p>}
            {budget?.limit ? (
              <Allowance
                id={`${modelName(id)}-minute`}
                label="Tokens this minute"
                left={minuteLeft(budget, now)}
                limit={budget.limit}
                unit="tokens"
                note="From Groq, refilling over the minute"
              />
            ) : (
              <p className="text-xs text-gray-500">Configured limit of {number(GROQ_PLAN_TPM)} tokens per minute. Remaining tokens appear after the next reply.</p>
            )}
          </div>
        );
      })}

      <div className="space-y-3 rounded border border-gray-100 p-3">
        <h4 className="font-semibold text-gray-800">Pinecone · llama-text-embed-v2</h4>
        <Allowance
          id="pinecone-embeddings"
          label={`Embedding tokens in ${monthName(month)}`}
          left={embedFree - thisMonth.embedTokens}
          limit={embedFree}
          unit="tokens"
          note={`Starter plan${embedFree > 5_000_000 ? " (doubled until 31 December 2026)" : ""} · counted ${scope}`}
        />
        <h4 className="pt-2 font-semibold text-gray-800">Tavily · web search</h4>
        <Allowance
          id="tavily-searches"
          label={`Searches in ${monthName(month)}`}
          left={FREE.tavilySearchesPerMonth - thisMonth.webSearches}
          limit={FREE.tavilySearchesPerMonth}
          unit="searches"
          note={`Free plan, renewed on the 1st · counted ${scope}`}
        />
      </div>

      <div className="space-y-3 rounded border border-gray-100 p-3">
        <h4 className="font-semibold text-gray-800">Live captions</h4>
        {Object.entries(FREE.captionCredit).map(([provider, credit]) => {
          const { cost } = captionCostAllTime(store, provider);
          const left = credit - cost;
          const hours = left / (PRICES.captionsPerHour[provider] || 1);
          return (
            <Allowance
              key={provider}
              id={`${provider}-credit`}
              label={`${providerName(provider as CaptionProvider)} free credit`}
              left={left}
              limit={credit}
              unit="$"
              note={`One-time credit for new accounts · about ${number(Math.max(0, hours))} hours of captions left · counted ${scope}`}
            />
          );
        })}
        <p className="text-xs text-gray-500">Sherpa-ONNX runs on your own computer: free, with no limit.</p>
      </div>
    </div>
  );
}

export function UsageView({ store, shared }: { store: UsageStore; shared: boolean }) {
  const scope = shared ? "by API key on this server" : "in this browser";
  const today = dayKey();
  const months = useMemo(() => {
    const list = new Set([today.slice(0, 7), ...Object.keys(store.days).map(day => day.slice(0, 7))]);
    return Array.from(list).sort().reverse();
  }, [store.days, today]);
  const [month, setMonth] = useState(today.slice(0, 7));
  const usage = useMemo(() => monthUsage(store, month), [store, month]);
  const cost = dayCost(usage);
  const todayUsage = store.days[today] ?? emptyDayUsage();
  const days = Object.keys(store.days).filter(day => day.startsWith(month)).sort().reverse();
  const groq = groqTotals(usage);
  const captionSeconds = Object.values(usage.captionSeconds).reduce((a, b) => a + b, 0);

  const groqRows = Object.entries(usage.groq).flatMap(([model, parts]) =>
    (Object.entries(parts) as [GroqPart, GroqTotals | undefined][])
      .filter((entry): entry is [GroqPart, GroqTotals] => !!entry[1])
      .map(([part, totals]) => ({ model, part, totals, cost: groqCost(model, totals) })));

  return (
    <div className="space-y-4 p-4">
      <div className="flex flex-wrap items-center gap-3">
        <h2 className="flex-1 text-xl font-bold text-gray-800 font-poppins">Usage</h2>
        <label className="flex items-center gap-2 text-sm text-gray-600">
          Month
          <select value={month} onChange={e => setMonth(e.target.value)} className="rounded border border-gray-300 bg-white px-2 py-1 text-sm">
            {months.map(m => <option key={m} value={m}>{monthName(m)}</option>)}
          </select>
        </label>
        {!shared && <button
          type="button"
          onClick={() => { if (window.confirm("Clear all usage counted in this browser?")) clearUsage(); }}
          className="rounded border border-gray-300 px-3 py-1.5 text-sm text-gray-700 hover:bg-gray-50"
        >
          Clear usage
        </button>}
      </div>
      <p className="text-sm text-gray-600">
        {shared
          ? "Usage for the configured API keys, counted on this computer. Your providers show the actual bill and remaining credit."
          : "Usage estimates come from this browser. Your providers show the actual bill and remaining credit."}
      </p>

      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <Card label="Today" value={formatCost(dayCost(todayUsage).total)} detail={`${number(todayUsage.answers)} answer${todayUsage.answers === 1 ? "" : "s"}`} />
        <Card label={monthName(month)} value={formatCost(cost.total)} detail={`${days.length} day${days.length === 1 ? "" : "s"} used`} />
        <Card label="Answers" value={number(usage.answers)} detail={`${number(groq.prompt + groq.completion)} Groq tokens`} />
        <Card label="Captions" value={minutes(captionSeconds)} detail="Free credits or local transcription" />
      </div>

      <Section
        title="Plan allowances"
        note={`Groq reports request and per-minute token limits. Other balances are estimated from usage recorded ${scope}.`}
      >
        <PlanAllowances store={store} scope={scope} />
        <a href="https://console.groq.com/settings/limits" target="_blank" rel="noreferrer" className="mt-3 inline-block text-sm text-blue-700 underline">View your organization’s limits in Groq Console</a>
      </Section>

      <Section title="Groq models" note="Cached input is reused by Groq from earlier requests and billed at half price.">
        {groqRows.length ? (
          <table className="w-full text-sm">
            <thead>
              <tr><th className={th}>Model</th><th className={th}>Used for</th><th className={th}>Requests</th><th className={th}>Input</th><th className={th}>Cached</th><th className={th}>Output</th><th className={th}>Cost</th></tr>
            </thead>
            <tbody className="divide-y">
              {groqRows.map(row => (
                <tr key={`${row.model}|${row.part}`}>
                  <td className={td}>{modelName(row.model)}</td>
                  <td className={td}>{PART_NAMES[row.part] ?? row.part}</td>
                  <td className={td}>{number(row.totals.requests)}</td>
                  <td className={td}>{number(row.totals.prompt)}</td>
                  <td className={td}>{number(row.totals.cached)}</td>
                  <td className={td}>{number(row.totals.completion)}</td>
                  <td className={td}>{formatCost(row.cost)}</td>
                </tr>
              ))}
              <tr className="font-semibold">
                <td className={td} colSpan={2}>Total</td>
                <td className={td}>{number(groq.requests)}</td>
                <td className={td}>{number(groq.prompt)}</td>
                <td className={td}>{number(groq.cached)}</td>
                <td className={td}>{number(groq.completion)}</td>
                <td className={td}>{formatCost(Object.values(cost.groq).reduce((a, b) => a + b, 0))}</td>
              </tr>
            </tbody>
          </table>
        ) : <p className="text-sm text-gray-500">No Groq requests this month.</p>}
      </Section>

      <Section title="Other services" note="Estimated spend includes Groq only. Other services assume free-tier accounts or remaining trial credits.">
        <table className="w-full text-sm">
          <thead><tr><th className={th}>Service</th><th className={th}>Used</th><th className={th}>Plan</th></tr></thead>
          <tbody className="divide-y">
            <tr>
              <td className={td}>Pinecone embeddings (document search)</td>
              <td className={td}>{number(usage.embedTokens)} tokens</td>
              <td className={td}>Starter</td>
            </tr>
            <tr>
              <td className={td}>Tavily web search</td>
              <td className={td}>{number(usage.webSearches)} search{usage.webSearches === 1 ? "" : "es"}</td>
              <td className={td}>Free</td>
            </tr>
            {Object.entries(usage.captionSeconds).map(([provider, seconds]) => (
              <tr key={provider}>
                <td className={td}>Captions: {providerName(provider as CaptionProvider)}</td>
                <td className={td}>{minutes(seconds)}</td>
                <td className={td}>{provider === "sherpa" ? "Local" : "Trial credit"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </Section>

      <Section title="By day">
        {days.length ? (
          <table className="w-full text-sm">
            <thead><tr><th className={th}>Day</th><th className={th}>Answers</th><th className={th}>Groq tokens</th><th className={th}>Captions</th><th className={th}>Web searches</th><th className={th}>Cost</th></tr></thead>
            <tbody className="divide-y">
              {days.map(day => {
                const d = store.days[day]!;
                const t = groqTotals(d);
                return (
                  <tr key={day}>
                    <td className={td}>{new Date(`${day}T12:00:00`).toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" })}</td>
                    <td className={td}>{number(d.answers)}</td>
                    <td className={td}>{number(t.prompt + t.completion)}</td>
                    <td className={td}>{minutes(Object.values(d.captionSeconds).reduce((a, b) => a + b, 0))}</td>
                    <td className={td}>{number(d.webSearches)}</td>
                    <td className={td}>{formatCost(dayCost(d).total)}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        ) : <p className="text-sm text-gray-500">Nothing used in {monthName(month)} yet.</p>}
      </Section>
    </div>
  );
}
