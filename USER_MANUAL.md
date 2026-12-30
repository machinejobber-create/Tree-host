# AI Interview Assistant: User Manual

AI Interview Assistant listens to the interviewer, shows live captions, and suggests what you can say next, based on your own resume and notes. Each interview is kept as a session you can review later. Read the section on using it carefully before your first interview.

## Before you start

You need:

- a Windows 10 or 11 computer with the **Interview Assistant** desktop app installed (or started with `npm run desktop`, see GUIDE.md),
- a stable internet connection,
- headphones, if you also want your own voice captioned,
- your own API keys. The app uses your own accounts with these services, so usage is billed to you, and most have a free tier:

| Service | Needed for | Required? | Where to get a key |
| --- | --- | --- | --- |
| Groq | Writing the answers | Yes | console.groq.com → API Keys |
| **One** live caption model: Deepgram, AssemblyAI, or Sherpa-ONNX | Live captions | Yes | See "Choose a live caption model" below |
| Pinecone | Using your documents (resume, notes) | Recommended | app.pinecone.io → API Keys |
| Tavily | Web search for general questions | Optional | app.tavily.com |

### First-time setup

1. Start **Interview Assistant**. There is no sign-in: the app runs only on this computer.
2. The app opens **Settings** because no keys are set yet. Paste your Groq key.
3. Under **Live captions**, choose a model and set it up (see the next section).
4. Paste your Pinecone (and, if you have one, Tavily) key.
5. Click **Save and test**. Each item should show **✅ Working**.
    - Pinecone: if it says the index does not exist yet, click **Create index**. This takes up to a minute and is needed only once.
6. Click **Interview** in the left sidebar. The bottom-right status should show **Ready** with your caption model's name.
7. Do a practice run before your first real interview (see below).

### Choose the answer model

In Settings → **Answer model**, choose which Groq model writes your answers (the first sentence and the rest, which always use the same model), summaries, and what the model learns from your documents:

| Model | Good for | Speed | Price on Groq's paid plan (per million tokens) |
| --- | --- | --- | --- |
| **gpt-oss-120b** (default, recommended) | The most accurate answers: sticks closely to your documents and instructions and invents fewer details | Fast, about 500 tokens per second | $0.15 input, $0.60 output (about $0.001 per answer) |
| **gpt-oss-20b** | Practice, or staying within the free plan's limits | About twice as fast | About half the price |

When the chosen model reaches Groq's per-minute limit, the other one answers that question instead.

### Choose a live caption model

| Model | Good for | What you need | Cost |
| --- | --- | --- | --- |
| **AssemblyAI** | Accurate captions with clean punctuation; the default | An AssemblyAI API key (assemblyai.com → Dashboard → API Keys) | Free credit, then pay for the time captions are connected |
| **Deepgram** | Fast, accurate captions | A Deepgram API key (console.deepgram.com → API Keys) | Free credit, then pay per minute of audio |
| **Sherpa-ONNX** | Privacy and no cost: audio never leaves your computer | The Sherpa-ONNX server running on your computer (see GUIDE.md) | Free |

Sherpa-ONNX is less accurate than the cloud models, especially with accents and technical words, and needs a reasonably fast computer. Its captions have no punctuation of their own; the app adds sentence endings.

Choose the caption model in Settings before connecting.

The app saves keys, sessions and usage in its **data folder**, `%APPDATA%\Interview Assistant\data`. Nothing is reachable from other devices.

The keys in the data folder are not encrypted: anyone who can open files in your Windows account can read them. Keep the folder out of shared or synced drives.

## The screen

The **left sidebar** has:

- **＋ New interview**: starts a fresh, empty session.
- **Interview**: the live interview screen.
- **Dashboard**: all your saved sessions.
- **Settings**: your API keys. A **!** means a required key is missing.
- **Recent sessions**: click one to reopen it.
- **« Collapse**: shrinks the sidebar to icons.

The **Interview** screen has the session name at the top (click it to rename), then **What to say** on the left (60%) and the **live captions** on the right (40%). Below them are the audio connection and the session's **Knowledge base**.

## Prepare for an interview

Answers are only as good as what you give the assistant, so spend 10 minutes on this before each interview.

1. Click **＋ New interview** and give the session a name, for example "Acme – Frontend – round 1". Every session starts empty: no captions, no prompt, no documents.
2. **Upload your documents** in **Knowledge base (this session)** (PDF, DOCX or TXT, up to 10 MB each). Good choices:
    - your resume,
    - notes on each project: what you built, the technologies, your role, and real results,
    - the job description,
    - answers you prepared for common questions.

    Documents belong to this session only, so upload your resume again in each new session. Uploading a file with the same name replaces the old version. Scanned PDFs (photos of pages) contain no text; upload a Word or text version instead.
3. **Write your prompt** in **Your prompt (instructions & notes)**, then click **Apply prompt**. The status must change to "Applied". Example:

    > I'm applying for a Junior Frontend Developer role at Acme. I'm a final-year Computer Science student, graduating 2026. Keep answers simple and under 150 words. Mention my internship at XYZ when relevant.

    Facts you write here count as true about you, and instructions here (length, tone, what to emphasize) take priority over the default answer style. The prompt is saved with this session.
4. **Check what the model learned.** Below the documents, **What the model learned (this session)** appears a few seconds after each upload, delete, or Apply prompt:
    - a **study log** of what actually happened: how much of each document was read, how much of your prompt, which model studied it, how long it took, and when;
    - **Current knowledge**: the profile the model wrote: about you, your experience and projects, skills, education, the target role, the instructions it will follow, and topics your material does not cover.

    Read it. If something is missing or wrong, fix your documents or prompt; the model studies them again automatically. The model is not retrained: it reads your material and writes this profile, and the profile is sent with every answer in the session, together with the most relevant document passages. Each session has its own profile.

    **All of every document is read.** Short material is read in one go. Long documents are read part by part: the model takes notes on each part (about 4 pages), then writes the profile from all the notes. The log shows it, for example "read all 48,210 characters in 5 parts, with notes on each", and a progress bar shows the study as it runs. With Groq's free plan, a long document takes a few minutes, because Groq allows only so much text per minute; the study waits and continues on its own. Notes are kept, so changing your prompt or adding another document does not re-read the documents already studied.
5. **Practice.** Play an interview video (YouTube in any browser works), click **Connect** as described below, and check that captions and answers appear.

## During the interview

1. **Connect the audio.** Choose the caption model in Settings, then click **Connect**. The app captions **everything your computer plays**, whichever app the call runs in (Zoom, Teams, Meet in any browser), so there is nothing to choose. The **This computer** meter moves when there is sound, and the bottom-right status changes to **Interviewer Connected**. Close music and other sounds during the interview: they are captioned too.
    - **Your own voice (optional):** enable **Settings > Audio > Mark my microphone as "Me"** before Connect. Your words appear marked as **Me** and never trigger an answer. Use headphones, so the microphone does not hear the interviewer too. This uses a second caption connection, so it costs twice the caption minutes.
    - **See a window (optional):** click **Show a window…** and pick any open window or screen (a browser tab shows as its browser window). It is shown under the captions; **Hide preview** or **Stop showing** at any time. It does not change what is captioned.
2. **Get answers** in one of two ways:
    - **Auto answer** (button beside Process): when the interviewer pauses after a question, an answer appears by itself.
    - **Process** (Ctrl + Enter): answers on demand, based on the conversation so far.

    The **first sentence** of each answer appears as soon as possible, usually within about a second: a one-sentence outline of the answer, so you can start speaking. The rest of the answer continues from it and covers what it promised. Answers cover everything the interviewer asked in roughly the last 30 seconds, not only the last sentence.

    Each new answer also knows the earlier answers in this session (it assumes you said them). It stays consistent with them, refers back to them instead of repeating them, and picks a different example when a similar question comes up again. If you did not use an earlier answer, keep in mind that later answers may refer to it.
3. **Need more depth?** Click **Go ahead** (Ctrl + G). The answer is extended with more detail, without repeating what is already there. You can click it again.
4. **Copy** copies the answer; **Copy all** copies every caption with its time. Selecting text and pressing Ctrl + C also works.
5. **☆ Star** marks an important answer, so you can find it later in the Dashboard. Every answer is saved in the session automatically, starred or not.
6. The captions follow the newest line. If you scroll up to reread something, they stop following; click **Latest** to jump back.

You can open the Dashboard or Settings during an interview: the audio, captions and answers keep running in the background.

If your documents and prompt say nothing about the part of your background being asked about, answers to personal questions (for example "Tell me about a project") come as a template with blanks like **[project name]**. Fill them in with your real details as you speak.

## After the interview

- Switch to **Summarizer** and press **Process** for a summary of the questions asked, your answers, and any open points. The summary is saved in the session too.
- Click **Disconnect** to stop sharing audio. With AssemblyAI this also stops the billing, which runs while captions are connected.
- Open the **Dashboard** to review the session:
    - The top shows totals: sessions, interviews this week, answers, and starred answers.
    - Search finds sessions by name, captions, answers or document names.
    - Click a session to see all its answers next to its captions. Tick **Starred only** to see just the important answers.
    - **Resume** reopens the session; new captions and answers are added to it.
    - **Export (.md)** downloads the captions and answers as a text file.
    - **Delete** permanently removes the session, including its uploaded documents.
- Note which questions caught you out and add better prepared answers to your documents for next time.

## Use it carefully

The assistant is safest and most useful for practice and preparation. Read these points before using it in any interview.

1. **Check the interview's rules first.** Many employers and exams do not allow AI or other outside help during interviews. Using it where it is not allowed can get you disqualified, or an offer withdrawn if it comes out later. If you are unsure, ask the recruiter, or use the assistant only for mock interviews.
2. **Get consent before capturing the call.** The assistant captures the other person's voice and sends it to a transcription service. In many countries and states, recording or transcribing a conversation requires the consent of everyone in it. Only connect audio where you have that consent or the law clearly allows it.
3. **Never say anything untrue about yourself.** The assistant is instructed to use only facts from your documents and prompt, but AI can still get things wrong or add details that sound plausible, such as numbers, project names or tools. Read every answer before saying it, and drop anything that does not match your real experience. Interviewers often ask follow-up questions about exactly those details.
4. **Use it as notes, not a script.** Reading word for word sounds unnatural. Take the key points and say them in your own words, and keep looking at the interviewer.
5. **Protect other people's information.** Do not upload confidential material: a current or former employer's internal documents, code under an NDA, other people's personal data, or passwords. Uploaded documents are stored in your Pinecone account (see Your data).
6. **Keep your API keys private.** Anyone who has your keys can use your accounts at your cost. Do not share them or paste them into other websites. On a shared or public computer, click **Remove all keys** in Settings when you finish. If a key leaks, delete it in that service's console and create a new one.
7. **Be careful when you share your own screen.** If you share your screen in the call, the other participants can see everything on it, including this app and your notes.
8. **Check your setup before every interview.** Plug in your laptop, test captions with a video, and have a backup plan (your own notes) in case the internet or a service is slow.
9. **Expect short waits and limits.** Answers take a few seconds. On Groq's free tier, a "rate limit" message means you used this minute's allowance; wait a few seconds and press Process again.

## Your data

The assistant relies on outside services, using your own accounts. Each one receives only what it needs, and each service's own data policy applies.

| What | Sent to or stored in | Why |
| --- | --- | --- |
| Audio the computer plays (and your microphone, if turned on) | Deepgram or AssemblyAI (your account), or nowhere with Sherpa-ONNX (it stays on your computer) | Live captions |
| Captions, your prompt, and excerpts of your documents | Groq (your account) | Writing the answers |
| Text of uploaded documents | Pinecone (your account) | Storing and searching each session's documents |
| Short search phrases (general questions only, if you set a Tavily key) | Tavily (your account) | Web search when your documents do not cover a topic |
| Your API keys | The app's data folder on your computer; sent to the app's own server on this computer with each request | Using your accounts |
| Sessions: captions, answers, prompts, what the model learned | The app's data folder on your computer | The Dashboard |
| Full text of uploaded documents, and the model's notes on them | The app's data folder on your computer | Studying all of each document |

To keep a backup, copy the data folder (`%APPDATA%Interview Assistantdata`).

To remove your data:

- **A session and its documents:** Dashboard → open the session → **Delete**.
- **One document:** click **Delete** next to it in the session's Knowledge base.
- **Your keys:** Settings → **Remove all keys**.
- **Everything on this computer:** close the app and delete its data folder. Documents of sessions you did not delete stay in your Pinecone account; delete them in the Pinecone console.

## Keyboard shortcuts

| Keys | Action |
| --- | --- |
| Ctrl + Enter | Answer now (Process) |
| Ctrl + G | Go ahead: extend the current answer |
| Ctrl + C | Copy selected text |
| Ctrl + Shift + S | Toggle Stealth. On desktop this hides the window from capture and the taskbar. In a browser it hides or restores page content. |
| Ctrl + Shift + F | Toggle focus preservation. With your editor focused, turn this on to click the assistant while continuing to type in the editor. Turn it off to type in the assistant. |
| Ctrl + Shift + H | Hide or show the desktop window |
| Ctrl + Enter in the prompt box | Apply prompt |

The answer shortcuts work only on the Interview screen.

## Troubleshooting

| Problem | What to do |
| --- | --- |
| "Add your … API key in Settings" | Open Settings, paste the key, and click **Save and test**. |
| A key shows ❌ "rejected this key" | Copy the key again from the service's console (no spaces), or create a new one. |
| Pinecone: "index does not exist yet" | Click **Create index** under the Pinecone key. |
| "Could not connect to Deepgram" or "AssemblyAI" | Check that model's key in Settings (**Test**) and that the account has credit. |
| "Could not connect to Sherpa-ONNX" | The Sherpa-ONNX server is not running or the address is wrong. Start the server, then click **Test connection** in Settings. |
| Captions are poor with Sherpa-ONNX | Expected for difficult audio; switch to Deepgram or AssemblyAI for important interviews. |
| No captions after Connect | Check that the **This computer** meter moves while the call plays. If it stays empty, the call is muted or Windows plays it on another device: check Windows Sound settings. |
| "No sound from this computer for 20 s" | The call's audio is not playing. Unmute it, or check the output device in Windows Sound settings. |
| My own words show up as the interviewer's, or the interviewer as Me | Use headphones. With speakers, the microphone hears the call. |
| "Rate limit reached" | Groq's per-minute allowance is used up. Wait a few seconds and press Process again, or upgrade your Groq plan. |
| Answers ignore my documents | Documents belong to one session. Check that they are listed in **this** session's Knowledge base; upload them again if not. |
| Answers ignore my prompt | Click **Apply prompt**; the status must say "Applied". |
| Answers contain blanks like [project name] | No document or prompt describes that part of your background. Fill them in as you speak, or add the details to your documents or prompt. |
| Upload fails | Use PDF, DOCX or TXT under 10 MB. Scanned PDFs need a text version. Check the Pinecone key in Settings. |
| My sessions are gone | Sessions are kept in the data folder of your Windows account. Sign in to Windows with the same account. |
| Captions mishear names or technologies | Answers usually still understand. You can correct the text in **Text View** before pressing Process. |
