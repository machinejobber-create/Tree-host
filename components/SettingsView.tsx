"use client";
import { CheckCircle2, Loader2, XCircle } from "lucide-react";

import { useEffect, useState } from "react";
import { isDesktopApp } from "@/lib/desktop";
import { Switch } from "@/components/ui/switch";
import { MIC_SETTING, DEFAULT_INDEX_NAME, type ApiKeys } from "@/lib/settings";
import { CAPTION_PROVIDERS, DEFAULT_SHERPA_URL, testSherpaServer, type CaptionProvider } from "@/lib/captions";
import { ANSWER_MODELS, type AnswerModel } from "@/lib/models";
import { WindowControls } from "@/components/WindowControls";
import { CaptionTranslationSelect } from "@/components/CaptionTranslationSelect";

type Service = "groq" | "deepgram" | "assemblyai" | "pinecone" | "tavily";
type Tested = Service | "sherpa";

interface TestState {
  status: "idle" | "testing" | "ok" | "error";
  message?: string;
  missingIndex?: boolean;
}

interface ServiceInfo {
  id: Service;
  name: string;
  purpose: string;
  required: string;
  url: string;
  hint: string;
}

const SERVICES: Record<Service, ServiceInfo> = {
  groq: {
    id: "groq",
    name: "Groq",
    purpose: "Writes the answers.",
    required: "Required",
    url: "https://console.groq.com/keys",
    hint: "console.groq.com → API Keys → Create API Key in your Developer Plan organization.",
  },
  deepgram: {
    id: "deepgram",
    name: "Deepgram",
    purpose: "Live captions of the interviewer.",
    required: "Required for Deepgram captions",
    url: "https://console.deepgram.com",
    hint: "console.deepgram.com → API Keys → Create a New API Key. Includes free credit.",
  },
  assemblyai: {
    id: "assemblyai",
    name: "AssemblyAI",
    purpose: "Live captions of the interviewer.",
    required: "Required for AssemblyAI captions",
    url: "https://www.assemblyai.com/app/api-keys",
    hint: "assemblyai.com → Dashboard → API Keys. Includes free credit. Billed for the time captions are connected, so click Disconnect when the interview ends.",
  },
  pinecone: {
    id: "pinecone",
    name: "Pinecone",
    purpose: "Stores and searches each session's documents (resume, notes).",
    required: "Recommended",
    url: "https://app.pinecone.io",
    hint: "app.pinecone.io → API Keys → Create API key. Free tier available. Without it, answers work but cannot use documents.",
  },
  tavily: {
    id: "tavily",
    name: "Tavily",
    purpose: "Web search for general questions your documents do not cover.",
    required: "Optional",
    url: "https://app.tavily.com",
    hint: "app.tavily.com → API Keys. Optional. Each test uses one search credit.",
  },
};

interface SettingsViewProps {
  keys: ApiKeys;
  onSave: (keys: ApiKeys) => void | Promise<void>;
  onClear: () => void | Promise<void>;
}

function statusLine(state: TestState | undefined) {
  if (!state || state.status === "idle") return null;
  return (
    <p
      role="status"
      className={`mt-2 text-sm ${state.status === "ok" ? "text-green-700" : state.status === "error" ? "text-red-700" : "text-gray-600"}`}
    >
      {state.status === "ok" ? <CheckCircle2 aria-hidden className="inline h-[1.05em] w-[1.05em] shrink-0 align-[-0.15em] mr-1 text-green-600" /> : state.status === "error" ? <XCircle aria-hidden className="inline h-[1.05em] w-[1.05em] shrink-0 align-[-0.15em] mr-1 text-red-600" /> : <Loader2 aria-hidden className="inline h-[1.05em] w-[1.05em] shrink-0 align-[-0.15em] mr-1 animate-spin" />}
      {state.message}
    </p>
  );
}

export function SettingsView({ keys, onSave, onClear }: SettingsViewProps) {
  const [draft, setDraft] = useState<ApiKeys>(keys);
  const [visible, setVisible] = useState<Partial<Record<Service, boolean>>>({});
  const [tests, setTests] = useState<Partial<Record<Tested, TestState>>>({});
  const [saved, setSaved] = useState(false);
  useEffect(() => { setDraft(keys); }, [keys]);

  const changed = JSON.stringify(draft) !== JSON.stringify(keys);
  const setTest = (id: Tested, state: TestState) => setTests(prev => ({ ...prev, [id]: state }));

  const update = (name: keyof ApiKeys, value: string) => {
    setDraft(prev => ({ ...prev, [name]: value.trim() }));
    setSaved(false);
    // A switch, not a key: nothing to test again.
    if (name === "rerank") return;
    const tested: Tested = name === "pineconeIndex" ? "pinecone" : name === "sherpaUrl" ? "sherpa" : (name as Service);
    setTest(tested, { status: "idle" });
  };

  const test = async (service: Service, createIndex = false) => {
    const key = draft[service];
    if (!key) {
      setTest(service, { status: "error", message: "Enter a key first." });
      return false;
    }
    setTest(service, { status: "testing", message: createIndex ? "Creating the index (up to a minute)…" : "Testing…" });
    try {
      const response = await fetch("/api/keys/test", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ service, key, indexName: draft.pineconeIndex || DEFAULT_INDEX_NAME, createIndex }),
      });
      const result = await response.json();
      setTest(service, { status: result.ok ? "ok" : "error", message: result.message, missingIndex: result.missingIndex });
      return !!result.ok;
    } catch {
      setTest(service, { status: "error", message: "Network error. Try again." });
      return false;
    }
  };

  // The Sherpa-ONNX server usually runs on the customer's own computer, so the browser
  // (not this app's server) checks that it answers.
  const testSherpa = async () => {
    setTest("sherpa", { status: "testing", message: "Connecting…" });
    const ok = await testSherpaServer(draft.sherpaUrl || DEFAULT_SHERPA_URL);
    setTest("sherpa", ok
      ? { status: "ok", message: "Sherpa-ONNX server is reachable." }
      : { status: "error", message: "No server answered at this address. Start the Sherpa-ONNX streaming server (see below) and check the address." });
    return ok;
  };

  const save = async () => {
    const next = {
      ...draft,
      pineconeIndex: draft.pineconeIndex || DEFAULT_INDEX_NAME,
      sherpaUrl: draft.sherpaUrl || DEFAULT_SHERPA_URL,
    };
    setDraft(next);
    try { await onSave(next); } catch {
      window.alert("Could not save the keys. Check your credential store and try again.");
      return false;
    }
    setSaved(true);
    return true;
  };

  const saveAndTest = async () => {
    if (!await save()) return;
    const services: Service[] = ["groq", "pinecone", "tavily"];
    if (draft.captionProvider === "deepgram") services.push("deepgram");
    if (draft.captionProvider === "assemblyai") services.push("assemblyai");
    await Promise.all([
      ...services.filter(s => draft[s]).map(s => test(s)),
      ...(draft.captionProvider === "sherpa" ? [testSherpa()] : []),
    ]);
  };

  const clearAll = async () => {
    if (!window.confirm("Remove all API keys and caption settings from this app?")) return;
    try { await onClear(); } catch {
      window.alert("Could not remove the saved keys.");
      return;
    }
    setTests({});
    setSaved(false);
  };

  const keyField = (service: ServiceInfo, framed = true) => {
    const state = tests[service.id];
    return (
      <section key={service.id} className={framed ? "rounded-lg border border-gray-200 bg-white p-4 shadow-sm" : ""}>
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h3 className="font-semibold text-gray-800">
            {service.name}{" "}
            <span className={`text-xs font-normal ${service.required.startsWith("Required") ? "text-red-600" : "text-gray-500"}`}>
              {service.required}
            </span>
          </h3>
          <span className="text-xs text-gray-500">{keys[service.id] ? "Saved" : "Not set"}</span>
        </div>
        {framed && <p className="text-sm text-gray-600">{service.purpose}</p>}

        <div className="mt-3 flex flex-wrap items-center gap-2">
          <input
            type={visible[service.id] ? "text" : "password"}
            autoComplete="off"
            spellCheck={false}
            aria-label={`${service.name} API key`}
            placeholder={`${service.name} API key`}
            value={draft[service.id]}
            onChange={e => update(service.id, e.target.value)}
            className="min-w-0 flex-1 rounded border border-gray-300 px-3 py-2 font-mono text-sm focus:border-blue-400 focus:outline-none"
          />
          <button
            type="button"
            onClick={() => setVisible(prev => ({ ...prev, [service.id]: !prev[service.id] }))}
            className="rounded border border-gray-300 px-3 py-2 text-xs text-gray-700 hover:bg-gray-50"
          >
            {visible[service.id] ? "Hide" : "Show"}
          </button>
          <button
            type="button"
            onClick={() => test(service.id)}
            disabled={state?.status === "testing" || !draft[service.id]}
            className="rounded border border-blue-300 bg-blue-50 px-3 py-2 text-xs font-medium text-blue-700 hover:bg-blue-100 disabled:cursor-not-allowed disabled:opacity-50"
          >
            Test
          </button>
        </div>

        {service.id === "pinecone" && (
          <div className="mt-2 flex flex-wrap items-center gap-2">
            <label htmlFor="pinecone-index" className="text-xs text-gray-600">Index name</label>
            <input
              id="pinecone-index"
              spellCheck={false}
              value={draft.pineconeIndex}
              placeholder={DEFAULT_INDEX_NAME}
              onChange={e => update("pineconeIndex", e.target.value.toLowerCase())}
              className="w-56 rounded border border-gray-300 px-2 py-1 font-mono text-xs focus:border-blue-400 focus:outline-none"
            />
            <span className="text-xs text-gray-500">Each session gets its own space inside this index.</span>
          </div>
        )}

        {statusLine(state)}
        {service.id === "pinecone" && (
          <div className="mt-3 flex items-start justify-between gap-4">
            <div>
              <label htmlFor="pinecone-rerank" className="text-sm font-medium">Re-rank search results</label>
              <p className="text-xs text-gray-600">
                Pinecone&apos;s re-ranking model reads the question with each of the best passages and puts the most relevant first.
                Often more precise with long documents. Adds about 0.2&ndash;0.5 s and one Pinecone request per answer (billed by Pinecone).
              </p>
            </div>
            <Switch id="pinecone-rerank" checked={draft.rerank === "1"} onCheckedChange={value => update("rerank", value ? "1" : "")} />
          </div>
        )}
        {service.id === "pinecone" && state?.missingIndex && (
          <button
            type="button"
            onClick={() => test("pinecone", true)}
            className="mt-2 rounded bg-blue-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-blue-700"
          >
            Create index &ldquo;{draft.pineconeIndex || DEFAULT_INDEX_NAME}&rdquo;
          </button>
        )}

        <p className="mt-2 text-xs text-gray-500">
          Get a key:{" "}
          <a href={service.url} target="_blank" rel="noopener noreferrer" className="text-blue-600 underline hover:text-blue-800">
            {service.url.replace("https://", "")}
          </a>
          . {service.hint}
        </p>
      </section>
    );
  };

  const [includeMic, setIncludeMic] = useState(false);
  useEffect(() => { setIncludeMic(localStorage.getItem(MIC_SETTING) === "true"); }, []);

  const provider = draft.captionProvider;

  return (
    <div className="mx-auto max-w-3xl space-y-6 p-4">
      <div>
        <h2 className="text-xl font-bold text-gray-800 font-poppins">Settings</h2>
        <p className="mt-1 text-sm text-gray-600">
          The app uses your own API keys, so usage is billed to your accounts.
          {isDesktopApp() ? "Create a separate key for each computer in your provider dashboard. The desktop app encrypts saved keys using your operating system account." : <>When the app runs on your computer, keys are saved there, in the app&apos;s <code>data</code> folder,
          so <strong>every Chrome profile on this computer</strong> uses the same keys. They are sent to the
          app&apos;s own server with each request and used only for that request. Anyone who can open files in
          your Windows account can read the <code>data</code> folder.</>}
        </p>
      </div>

      <WindowControls />
      <section className="rounded-lg border border-gray-200 bg-white p-4">
        <h3 className="mb-2 font-semibold text-gray-800">Audio</h3>
        <div className="flex items-center justify-between gap-4">
          <label htmlFor="caption-microphone" className="text-sm font-medium">Mark my microphone as &ldquo;Me&rdquo;</label>
          <Switch id="caption-microphone" checked={includeMic} onCheckedChange={value => {
            localStorage.setItem(MIC_SETTING, String(value));
            setIncludeMic(value);
          }} />
        </div>
        <p className="mt-1 text-xs text-gray-600">Include my microphone in the transcript from the next connection.</p>
      </section>

      <div className="space-y-4">
        {keyField(SERVICES.groq)}

        {/* Answer model: which Groq model writes the answers */}
        <section className="rounded-lg border border-gray-200 bg-white p-4 shadow-sm">
          <h3 className="font-semibold text-gray-800">Answer model</h3>
          <p className="text-sm text-gray-600">
            The Groq model that writes each answer (its first sentence and the rest), summaries, and what the model
            learns from your documents. If it reaches Groq&apos;s per-minute limit, the other model takes over for that request.
          </p>
          <div role="radiogroup" aria-label="Answer model" className="mt-3 grid gap-2 sm:grid-cols-2">
            {ANSWER_MODELS.map(option => (
              <label
                key={option.id}
                className={`cursor-pointer rounded border p-3 text-sm ${draft.groqModel === option.id ? "border-blue-500 bg-blue-50" : "border-gray-200 hover:border-gray-300"}`}
              >
                <span className="flex items-center gap-2 font-medium text-gray-800">
                  <input
                    type="radio"
                    name="answer-model"
                    value={option.id}
                    checked={draft.groqModel === option.id}
                    onChange={() => { setDraft(prev => ({ ...prev, groqModel: option.id as AnswerModel })); setSaved(false); }}
                  />
                  {option.name}
                  <span className="rounded bg-gray-100 px-1.5 text-[11px] font-normal text-gray-600">{option.tag}</span>
                </span>
                <span className="mt-1 block text-xs text-gray-600">{option.description}</span>
              </label>
            ))}
          </div>
        </section>

        {/* Live captions: choose the model, then set up the chosen one */}
        <section className="rounded-lg border border-gray-200 bg-white p-4 shadow-sm">
          <h3 className="font-semibold text-gray-800">
            Live captions <span className="text-xs font-normal text-red-600">Required</span>
          </h3>
          <p className="text-sm text-gray-600">Choose the model that turns the interviewer&apos;s voice into captions. You can also switch next to the Connect button.</p>
          <div role="radiogroup" aria-label="Live caption model" className="mt-3 grid gap-2 sm:grid-cols-3">
            {CAPTION_PROVIDERS.map(option => (
              <label
                key={option.id}
                className={`cursor-pointer rounded border p-3 text-sm ${provider === option.id ? "border-blue-500 bg-blue-50" : "border-gray-200 hover:border-gray-300"}`}
              >
                <span className="flex items-center gap-2 font-medium text-gray-800">
                  <input
                    type="radio"
                    name="caption-provider"
                    value={option.id}
                    checked={provider === option.id}
                    onChange={() => { setDraft(prev => ({ ...prev, captionProvider: option.id as CaptionProvider })); setSaved(false); }}
                  />
                  {option.name}
                </span>
                <span className="mt-1 block text-xs text-gray-600">{option.summary}</span>
              </label>
            ))}
          </div>

          <div className="mt-4 border-t pt-4">
            {provider === "deepgram" && keyField(SERVICES.deepgram, false)}
            {provider === "assemblyai" && keyField(SERVICES.assemblyai, false)}
            {provider === "sherpa" && (
              <div>
                <h3 className="font-semibold text-gray-800">Sherpa-ONNX server address</h3>
                <div className="mt-3 flex flex-wrap items-center gap-2">
                  <input
                    spellCheck={false}
                    aria-label="Sherpa-ONNX server address"
                    placeholder={DEFAULT_SHERPA_URL}
                    value={draft.sherpaUrl}
                    onChange={e => update("sherpaUrl", e.target.value)}
                    className="min-w-0 flex-1 rounded border border-gray-300 px-3 py-2 font-mono text-sm focus:border-blue-400 focus:outline-none"
                  />
                  <button
                    type="button"
                    onClick={testSherpa}
                    disabled={tests.sherpa?.status === "testing"}
                    className="rounded border border-blue-300 bg-blue-50 px-3 py-2 text-xs font-medium text-blue-700 hover:bg-blue-100 disabled:opacity-50"
                  >
                    Test connection
                  </button>
                </div>
                {statusLine(tests.sherpa)}
                <details className="mt-3 text-xs text-gray-600">
                  <summary className="cursor-pointer font-medium text-gray-700">How to run the Sherpa-ONNX server on this computer</summary>
                  <ol className="mt-2 list-decimal space-y-1 pl-5">
                    <li>Install Python 3, then run: <code className="rounded bg-gray-100 px-1">pip install sherpa-onnx websockets numpy</code></li>
                    <li>Download an English streaming model, for example <code className="rounded bg-gray-100 px-1">sherpa-onnx-streaming-zipformer-en-2023-06-26</code>, from github.com/k2-fsa/sherpa-onnx/releases (asr-models), and unpack it.</li>
                    <li>Download <code className="rounded bg-gray-100 px-1">streaming_server.py</code> and <code className="rounded bg-gray-100 px-1">http_server.py</code> from the sherpa-onnx repository&apos;s python-api-examples folder.</li>
                    <li>Start it with the model files (see GUIDE.md for the exact command). It listens on port 6006, so the address is <code className="rounded bg-gray-100 px-1">ws://localhost:6006</code>.</li>
                  </ol>
                  <p className="mt-2">Audio stays on your computer. Accuracy is lower than the cloud services, and captions have no punctuation of their own (the app adds sentence endings).</p>
                </details>
              </div>
            )}
          </div>
        </section>

        {/* Caption translation, by the LLM on Groq */}
        <section className="rounded-lg border border-gray-200 bg-white p-4 shadow-sm">
          <h3 className="font-semibold text-gray-800">
            Caption translation <span className="text-xs font-normal text-gray-500">Optional</span>
          </h3>
          <p className="text-sm text-gray-600">
            Shows a translation under each English caption and under each answer sentence, written by an LLM on Groq with
            your Groq key (a small amount of Groq usage, shown on the Usage page). Translations are only shown; answers still
            use the English captions. You can also switch it in the live caption panel.
          </p>
          <CaptionTranslationSelect className="mt-3" />
        </section>

        {keyField(SERVICES.pinecone)}
        {keyField(SERVICES.tavily)}
      </div>

      <div className="flex flex-wrap items-center gap-3">
        <button
          type="button"
          onClick={saveAndTest}
          className="rounded bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700"
        >
          Save and test
        </button>
        <button
          type="button"
          onClick={save}
          disabled={!changed}
          className="rounded border border-gray-300 px-4 py-2 text-sm text-gray-700 hover:bg-gray-50 disabled:cursor-not-allowed disabled:opacity-50"
        >
          Save
        </button>
        <span role="status" className="text-sm text-gray-600">
          {changed ? "Unsaved changes." : saved ? "✓ Saved." : ""}
        </span>
        <button
          type="button"
          onClick={clearAll}
          className="ml-auto text-sm text-red-600 underline hover:text-red-800"
        >
          Remove all keys
        </button>
      </div>

      <p className="text-xs text-gray-500">
        On a shared or public computer, click &ldquo;Remove all keys&rdquo; when you finish. Anyone who can use this browser profile can use your keys.
      </p>
    </div>
  );
}
