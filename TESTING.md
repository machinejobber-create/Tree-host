# Automated tests

Three layers of tests. None of them call Groq, Deepgram, AssemblyAI, Pinecone, or Tavily: every outside service is mocked, so the tests need no API keys, cost nothing, and give the same result every time.

| Command | Layer | What it checks | Time |
|---|---|---|---|
| `npm run test:unit` | Unit (Vitest) | Pure logic: question detection, prompts, answer text cleanup, document chunking, request keys, captions dedupe, stream parsing, settings and keys shared through the computer, sessions (in the browser and in the data folder), splitting documents into parts, PCM conversion, and the three caption providers (against a fake WebSocket) | ~1 min |
| `npm run test:system` | System (Vitest) | The API routes called directly: answers (opener, fallback model, Go ahead, summarizer), documents per session, retrieval and its cache, key tests, AssemblyAI tokens, the study (every part read, notes reused, waiting for the rate limit), the data folder routes, password protection | ~10 s |
| `npm run test:e2e` | End-to-end (Playwright) | The real app in Chrome: Settings onboarding, caption model switching, a second Chrome profile getting the keys and sessions, live captions, auto answer, Process, Go ahead, star, shortcuts, sessions, dashboard, export, resume, delete | ~2 min |

`npm test` runs unit and system tests together; `npm run test:all` runs everything. `npm run typecheck:tests` type-checks the test code.

## End-to-end tests

- They use the Chrome installed on this computer (no browser download) and their own dev server on port 3100 with a new, empty data folder, so they can run while you use the desktop app. Playwright starts it if it is not running.
- Each test starts with a fresh browser profile, like a new customer.
- The desktop app's bridge and its capture of the computer's sound are replaced by a stand-in (a tone and a blank video), the Deepgram connection by a mock that sends captions on cue, and `/api/*` responses by mocks, including the data folder (in memory, shared between profiles in a test). The real `data` folder is never touched.
- Unit and system tests use a new temporary data folder per test file (`tests/setup.ts`).
- On a failure, Playwright keeps a trace in `test-results/`. Open it with `npm run test:trace -- <path to trace.zip>` to step through the test.

## Where the tests are

```
tests/
  unit/      *.test.ts   pure logic
  system/    *.test.ts   API routes with mocked services
  e2e/       *.spec.ts   browser tests; fixtures.ts holds the shared mocks
```

## What is not covered

- Real calls to the outside services (accuracy of captions and answers, real rate limits). Check these by hand with a practice interview.
- Sherpa-ONNX against a real Sherpa server, and AssemblyAI against the real service: their protocols are tested with mocks only.
