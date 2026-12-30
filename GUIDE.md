# AI Interview Assistant: Setup Guide

This guide is for someone new to the project who wants to run the desktop app or build it for Windows. For how to use the app, see [USER_MANUAL.md](USER_MANUAL.md).

**What the app does:** it listens to everything your computer plays (the interviewer in Zoom, Teams, Meet or any other app), writes live captions, and shows what you could say next, built from the documents and prompt of the current interview session. It runs only on your computer: a desktop window with its own server on `127.0.0.1`, which no other device can reach. There is no sign-in.

**How keys work:** you enter your own API keys in the app's **Settings** page. They are saved in the app's data folder on this computer and sent to the app's own server with each request, which uses them for that request.

---

## 1. What you need

| Item | Why |
|---|---|
| Windows 10 or 11 | The app captures the computer's sound with Windows loopback |
| Node.js 20 or newer (https://nodejs.org, LTS) | Only to run from the source code or build the app |
| Groq API key (console.groq.com) | Writes the answers |
| One live caption model: a Deepgram key (console.deepgram.com), an AssemblyAI key (assemblyai.com), or a Sherpa-ONNX server (section 5) | Live captions |
| Pinecone API key (app.pinecone.io), recommended | Stores each session's documents |
| Tavily API key (tavily.com), optional | Web search for general questions |
| Headphones, recommended | So the microphone (if you caption it) does not also hear the interviewer |

All four services have a free tier or free credit.

---

## 2. Run the desktop app

### From the source code

1. **Get the code** and install it:
   ```bash
   git clone <repository-url>
   cd "AI interview Assistant"
   npm install
   ```
2. **Optional settings.** The app runs without a `.env` file. Copy `.env.example` to `.env` only to change the answer model or other tuning (see section 6). Never commit `.env`.
3. **Start the app:**
   ```bash
   npm run desktop
   ```
   A window opens. The first start takes a little longer while the app compiles.
4. **Enter your keys** on the Settings page that opens, click **Save and test**, and click **Create index** if Pinecone asks for it. Every key should show ✅ Working.

### Build the app for Windows

```bash
npm run dist
```

This builds the app and writes `dist-desktop/v<version>/Interview-Assistant-<version>-win-x64.zip`. To use it on any Windows computer, unzip it into a folder of your choice (for example `C:\Program Files\Interview Assistant` or your Documents), then start `Interview Assistant.exe` in that folder; pin it to the taskbar or Start menu if you like. It needs no Node.js and no installation. To update, close the app and replace the folder with the new one: your data stays in `%APPDATA%\Interview Assistant\data`.

### Where your data is kept

Sessions, keys, the full text of uploaded documents, study notes and usage are kept in `%APPDATA%\Interview Assistant\data`. The first time the app starts from the source code, it copies the project's old `data` folder there; the old folder is left as it was. Back up or delete that folder like any other personal files. To use another folder, set `DATA_DIR`.

### How the computer's sound is captured

When you click **Connect**, the app captures **everything the computer plays** (Windows loopback), so you never pick a tab or window and never tick "Share audio". This includes notification sounds and music, so close other audio during an interview.

- **Your microphone (optional):** enable **Settings > Audio > Mark my microphone as "Me"** before Connect. Your voice is captioned separately and marked `--- ME ---` in the transcript, so your own questions never trigger an answer. It uses a second caption connection (double the caption minutes). With speakers, the microphone also hears the interviewer: captions that repeat what the computer just played are dropped, but headphones work best.
- **Showing a window (optional):** **Show a window…** lists every open window and screen with a picture of each. The one you pick is shown next to the interview (video only; you can hide or stop it). A browser tab shows as its browser window. Captions hear all of the computer's sound whether or not a window is shown; the sound of one window alone cannot be captured.
- **Level meters** under Connect show the sound coming in. After 20 seconds without sound, the app asks whether the call's audio is playing.

---

## 3. Live caption models

Choose the caption model in Settings. All three receive the same audio: everything the computer plays (and, when turned on, the microphone), converted in the app to 16 kHz mono.

| Model | How it connects | Notes |
|---|---|---|
| Deepgram | App window → Deepgram, authenticated with your key | Billed per minute of audio. |
| AssemblyAI | The app's server exchanges your key for a 60-second token (`/api/captions/token`); the window then connects to AssemblyAI with the token | Default. Billed for the time the connection is open, so click **Disconnect** after the interview. |
| Sherpa-ONNX | App window → a Sherpa-ONNX streaming server on this computer (`ws://localhost:6006`) | Free and private; lower accuracy; needs the server running (section 5). |

The app connects to the Sherpa-ONNX server directly, so it normally runs on the same computer (`ws://localhost:6006`).

### Caption translation

Choose a language in the **Translate** menu of the live caption panel (or in Settings → **Caption translation**). Each finished English caption then shows its translation underneath. 20 languages are offered: Spanish, French, German, Portuguese, Italian, Russian, Chinese (Simplified and Traditional), Japanese, Korean, Hindi, Arabic, Turkish, Vietnamese, Indonesian, Thai, Dutch, Polish, Ukrainian, and Bengali.

- **Translated by an LLM** on Groq, with your Groq key: the captions and answer sentences are sent to Groq (model `openai/gpt-oss-20b`; set `GROQ_TRANSLATE_MODEL` to change it), several at a time, the newest first. It counts toward your Groq usage, a small amount, shown on the Usage page. The caption panel shows "via LLM". Without a Groq key there is no translation.
- Answers in **What to say** are translated too: every sentence (and heading) shows its translation right under it, as soon as it has finished streaming. Code blocks are not translated.
- Translations are only shown. Answers are built from the English captions, and the transcript, the session, copying and starring keep the English text.
- The choice is saved in the app.

---

## 4. Security checklist

- [ ] `.env` is not in git (`git status` must not list it).
- [ ] Any key that was ever written into the code, committed, or shared has been deleted in that service's console. (An old Deepgram key was hard-coded in early versions of `components/recorder.tsx`; delete it in the Deepgram console if it was yours.)
- [ ] On a shared Windows account, click **Remove all keys** in Settings when you are done: anyone using the same account can open the app and its data folder.

---

## 5. Run a Sherpa-ONNX caption server

For free, private captions. These steps run the server on the same computer as the app (Windows, macOS, or Linux, with Python 3.8 or newer).

1. Create a folder, open a terminal in it, and install the packages:
   ```bash
   python -m venv venv
   venv\Scripts\activate            # macOS/Linux: source venv/bin/activate
   pip install sherpa-onnx websockets numpy
   ```
2. Download an English streaming model and unpack it. The 20M model (128 MB) is fast; `sherpa-onnx-streaming-zipformer-en-2023-06-26` (310 MB) is more accurate.
   ```bash
   curl -LO https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/sherpa-onnx-streaming-zipformer-en-20M-2023-02-17.tar.bz2
   tar xjf sherpa-onnx-streaming-zipformer-en-20M-2023-02-17.tar.bz2
   ```
3. Download the server script and its helper from the sherpa-onnx repository:
   ```bash
   curl -LO https://raw.githubusercontent.com/k2-fsa/sherpa-onnx/master/python-api-examples/streaming_server.py
   curl -LO https://raw.githubusercontent.com/k2-fsa/sherpa-onnx/master/python-api-examples/http_server.py
   ```
4. Start the server (one command; on Windows put it on one line without the `\`):
   ```bash
   python streaming_server.py \
     --encoder sherpa-onnx-streaming-zipformer-en-20M-2023-02-17/encoder-epoch-99-avg-1.onnx \
     --decoder sherpa-onnx-streaming-zipformer-en-20M-2023-02-17/decoder-epoch-99-avg-1.onnx \
     --joiner sherpa-onnx-streaming-zipformer-en-20M-2023-02-17/joiner-epoch-99-avg-1.onnx \
     --tokens sherpa-onnx-streaming-zipformer-en-20M-2023-02-17/tokens.txt \
     --port 6006
   ```
   Leave this terminal open during the interview. The server listens on port 6006.
5. In the app: Settings → Live captions → **Sherpa-ONNX**, address `ws://localhost:6006`, **Test connection**, then **Save**.

---

## 6. Settings reference (`.env`, all optional)

`npm run desktop` reads `.env` from the project folder. The built app (the .zip) uses the defaults below.

| Setting | Default | What it does |
|---|---|---|
| `GROQ_MODEL` | `openai/gpt-oss-120b` | Answer model for requests that do not send one. Choose gpt-oss-120b or gpt-oss-20b in Settings → **Answer model**; when the chosen one hits its per-minute limit, the other is used for that request |
| `GROQ_OPENER_MODEL` | (on) | Each answer's first sentence (a one-sentence outline) is shown as soon as it is ready and the rest continues from it, always on the same model. Set to `""` to turn it off |
| `OUTLINE_WAIT_MS` | `1500` | Once the document search is done, how long the answer waits at most for its first sentence. Without it by then, the answer is written whole and that sentence is not shown |
| `GROQ_REASONING_EFFORT` | `low` | Higher is slower but more careful |
| `GROQ_MAX_TOKENS` | `1500` | Maximum answer length |
| `CONVERSATION_MAX_CHARS` | `4500` | How much of the conversation is sent with each answer |
| `EARLIER_ANSWERS_MAX_CHARS` | `2000` | How much of the session's earlier answers (newest first) is sent with each answer, so new answers stay consistent with them |
| `RAG_MIN_SCORE` | `0.25` | How closely a document must match to be used |
| `RAG_MAX_CONTEXT_CHARS` | `8000` | How much document text is sent with each answer |
| `RAG_FULL_DOCUMENT_CHUNKS` | `12` | Documents up to this many sections are sent in full |
| `STUDY_PART_CHARS` | `12000` | The study reads all of every document. Material up to this size is studied in one request; longer documents are read in parts of this size, with notes on each part |
| `STUDY_COMBINE_CHARS` | `14000` | The most notes the final study step reads at once; longer notes are combined first |
| `DATA_DIR` | `%APPDATA%\Interview Assistant\data` | Where the app keeps sessions, keys, document text, study notes and usage |

The API key variables in `.env.example` are used only by the developer scripts `npm run verify-setup` and `npm run setup-pinecone`; the app itself ignores them.

---

## 7. Troubleshooting

| Problem | Fix |
|---|---|
| A key test shows ❌ | The key is wrong or revoked; create a new one in that service's console. |
| Pinecone: "dimension …, but 768 is required" | That index was made for something else. Enter a new index name in Settings and click **Create index**. |
| No captions after Connect | Check that the **This computer** level meter moves while the call plays. If not, check Windows' output device (Sound settings) and that the call is not muted. |
| "This computer's sound could not be captured" | Enable an output device (speakers or headphones) in Windows Sound settings, then Connect again. |
| Microphone captions missing | Windows Settings → Privacy → Microphone: allow desktop apps. Check the **Microphone** meter. |
| The interviewer also appears as Me | The microphone hears your speakers: use headphones, or turn off microphone captions. |
| "Could not connect to Deepgram" | Check the Deepgram key and the account's remaining credit. |
| "Groq rate limit reached" | Groq's free tier allows about 8,000 tokens per minute per model, roughly two answers a minute. Wait, or upgrade to Groq's Developer tier. |
| Answers ignore documents | Documents belong to one session; check they are listed in the open session's Knowledge base. |
| "The app's server did not start in time" | Another copy may still be closing; wait a moment and start it again. From the source code, run `npm install` again. |
