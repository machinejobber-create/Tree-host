# AI Interview Assistant

AI Interview Assistant is a Windows desktop app for interview candidates. It captions the interviewer through your computer's audio and suggests answers you can adapt in your own words. Each interview has its own transcript, answer history, documents, and instructions, so you can prepare for different roles and revisit a session from the dashboard.

## Run the desktop app

To run from source on Windows 10 or 11, use Git and Node.js 24.15 or a later 24.x release with npm. From PowerShell, run the following commands.

```powershell
git clone https://github.com/frostbyte-git/AI-Assistant.git
cd AI-Assistant
npm install
npm run desktop
```

Electron opens the app and starts its Next.js server on `127.0.0.1`. Open **Settings**, enter your own keys for the features you want, and select **Save and test**. The default configuration works without a `.env` file.

| Feature | What to configure |
| --- | --- |
| Suggested answers and document study | Enter a Groq API key and select an answer model. |
| Live captions | Choose AssemblyAI or Deepgram and enter its API key, or connect to a running local Sherpa-ONNX streaming server. |
| Session documents | Enter a Pinecone API key and index name. Select **Create index** if prompted. |
| Web search | Add a Tavily API key to enable web lookup for general questions. |

## Try an interview

1. Select **New interview**. Add instructions such as "Keep answers short and use examples from my resume."
2. To ground answers in your experience, upload a resume, job description, or project notes as PDF, DOCX, or TXT files. The assistant can study these documents and retrieve relevant passages when answering questions in this session.
3. Select **Connect** and play the interview audio. Windows loopback captures all sound playing on the computer. Enable **Settings > Audio > Mark my microphone as "Me"** before connecting if you want your own speech labeled separately.
4. Select **Process** or press **Ctrl + Enter** to generate an answer from the transcript. You can also type a practice question into the transcript and process it. During a call, **Auto answer** responds to detected interviewer questions after a pause.
5. Select **Disconnect** when finished. Open **Dashboard** to revisit the session or **Usage** to review service usage.

## Where the data goes

By default the desktop app keeps sessions, extracted document text, study notes, and usage records in `%APPDATA%\Interview Assistant\data`. It saves API keys using Electron's OS-backed encryption. Set `DATA_DIR` to choose another data directory.

The desktop server runs on your computer. Features that use cloud providers send them the input they need. For example, AssemblyAI or Deepgram receives audio when selected, Groq receives question and answer context, and Pinecone indexes documents in a namespace for each session. Choosing Sherpa-ONNX keeps caption processing on your computer.

## Answer budgets and timing

The main answer has a 122,368-token input budget with the default output reserve. Candidate instructions can use 15%, documents 10%, earlier answers 10%, the answer being extended 10%, the current question and transcript 20%, the studied profile 10%, and assistant instructions 6%. The remaining 19% provides headroom. Short questions use only the context they need.

The interview screen streams opening words as they arrive and appends the continuation to the same answer. With **Auto answer** enabled, the app can start a first-sentence request as a captioned question settles. That request uses Groq tokens even if the interviewer changes the question. The app checks the session, question, and prompt before reusing it. The one-second target runs from **Process** or automatic submission to the first complete sentence on screen. In the browser performance timeline, `interview.first-word` measures the first visible text, `interview.first-sentence` measures the next display frame after the sentence is rendered, and `interview.continuation-gap` measures the wait for more text.

## Development and packaging

| Command | Purpose |
| --- | --- |
| `npm run desktop` | Launch the Electron app with desktop audio capture. |
| `npm run dev` | Start the Next.js development server for browser UI work. |
| `npm test` | Run the Vitest unit and system tests. |
| `npm run test:e2e` | Run Playwright against installed Google Chrome with audio capture and provider responses mocked. |
| `npm run dist` | Build the Next.js app and package it as a Windows ZIP in `dist-desktop/v<version>/`, using the version in `package.json`. |

To use a packaged build, extract the entire ZIP and launch `Interview Assistant.exe` from the extracted folder. The packaged app includes its runtime.

The Electron entry point is in `electron/`, the UI is in `components/`, and the Next.js routes are in `app/api/`. The transcription, document retrieval, and session logic live in `lib/`. For optional model, retrieval, and token-budget settings, see [.env.example](.env.example).

## Further reading

- [User manual](USER_MANUAL.md) for caption controls, session workflows, and document study.
- [Setup guide](GUIDE.md) for provider configuration and the local Sherpa-ONNX server.
- [Testing guide](TESTING.md) for test suites and fixtures.

This project builds on the original AI Interview Copilot prototype by Vijay Singh.
