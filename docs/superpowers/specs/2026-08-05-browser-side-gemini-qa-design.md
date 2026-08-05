# Browser-Side Gemini Summarize + Q&A — Design Spec

**Date:** 2026-08-05
**Status:** Approved (design phase)
**Author:** brainstorming session

## Goal

Move Gemini API calls from the Node backend to the browser so the user's
own IP carries the load (avoiding server-wide IP-block outages), keep
custom prompts user-private, and add an interactive Q&A thread for
follow-up questions about a transcript.

## Non-Goals

- No backend fallback to Gemini — when the user's IP is blocked by
  Google, the user is on their own (different network, VPN, etc.).
- No timestamps in Q&A answers — only the main summary needs them.

> **Revision (2026-08-05):** Two earlier non-goals were relaxed during
> implementation. (a) The settings modal now includes a **custom-prompt
> textarea** so users can override the built-in prompt without leaving
> the app; `summarize()` uses it when non-empty, falling back to the
> selected built-in prompt. (b) Q&A history **is persisted** to the
> server via `PATCH /api/jobs/:id` with `qaHistory`, so it survives page
> reloads. See "Open questions" below for the rationale.

## Architecture

```
┌────────── Browser ──────────┐                  ┌─────────── Backend ──────────┐
│                              │                  │                              │
│  localStorage.geminiKey      │                  │   GET /api/prompts           │
│  localStorage.cfg {          │                  │     → [{name, content,       │
│    model, defaultPrompt}     │                  │        description}]         │
│  }                           │                  │                              │
│                              │                  │   GET/PATCH /api/jobs/:id    │
│  qnaThreads: Map<jobId,[]>   │  ◄────────────►  │     (summary,                │
│  (in-memory)                 │  SSE /api/events │      suggestedQuestions,     │
│                              │                  │      summaryModel, …)        │
│  callGemini()  ──────────────┼───── HTTPS ─────►│                              │
│  (POST to                     │  generativelang │   No Gemini calls.           │
│   generativelanguage          │  uage.googleapis │   No apiKey storage.         │
│   .googleapis.com)            │  .com            │                              │
└──────────────────────────────┘                  └──────────────────────────────┘
```

### Why split now

If the server's IP gets blocked by Google's anti-abuse layer, the server
stops working for **all** users at once. Putting the call in the browser
fans out the load: each user uses their own IP, so a single blocked IP
stops affecting only that user.

## Components

### 1. `public/js/summarize-client.js` (new)

Single module that owns everything Gemini-related on the client:

- `getKey()` — read `geminiKey` from `localStorage`; return `null` if
  missing.
- `getConfig()` — read `summarizeCfg` from `localStorage`; default
  `{ model: 'gemini-2.5-flash', defaultPrompt: 'great-books-summarizer' }`.
- `setConfig(patch)` — write merged config back to `localStorage`.
- `withTimestampRule(promptText)` — if `promptText` doesn't already
  mention `[mm:ss]` or `(t:`, append a footer rule instructing Gemini
  to emit those links on every claim/bullet. Returns the augmented text.
- `callGemini({ systemPrompt, userText, history })` — POST to
  `https://generativelanguage.googleapis.com/v1beta/models/<model>:generateContent`
  with `{contents: [...]}`. Returns the response text or throws with
  the API error message.
- `summarize(job)` — load prompt content from cached `/api/prompts`,
  pass through `withTimestampRule`, call Gemini with `userText =
  transcript`. Returns `{summary, model, promptName}`. **Does not
  persist** — caller is responsible.
- `generateSuggestedQuestions(job)` — call Gemini with the transcript
  and a fixed prompt: *"Đọc transcript và đề xuất 3 câu hỏi ngắn
  (< 12 từ/câu) về các điểm quan trọng nhất. Trả về JSON array."*.
  Parse JSON array from response (strip ```json fences if present).
  Returns string[]. Caller persists on the job.
- `askQuestion(job, question)` — call Gemini with
  `userText = transcript + existing summary + question`. No timestamp
  rule injection. Returns answer string.

All Gemini calls in this module go directly to `generativelanguage.googleapis.com`.

### 2. `public/js/components/qaThread.js` (new)

Renders three things in the summary tab:

- **Suggested-questions row** — up to 3 buttons from
  `job.suggestedQuestions`. Hidden until `generateSuggestedQuestions` has
  run. Click → calls `askQuestion`, appends to in-memory thread.
- **Chat thread** — `qnaThreads[jobId]` rendered as alternating
  user/assistant bubbles. No timestamps, plain markdown rendering
  via the existing `renderMarkdown`.
- **"Hỏi thêm" textarea** + submit button. Submitting calls
  `askQuestion` and appends to the thread.

Thread is **purely in-memory** — `qnaThreads` lives in module scope,
not localStorage. Page reload clears it.

### 3. `public/js/components/detail.js` (modified)

`renderSummary()` rewritten:

- If no `job.summary`: action row = `[prompt dropdown] [✨ Tóm tắt]`.
  Button disabled if `charCount < 500` (existing guard).
- If `job.summary` exists: action row = `[prompt dropdown (locked to
  job.summaryPrompt)] [↻ Tóm tắt lại] [Preview] [⬇ .md]`.
- After summary is rendered, append `<qaThread>` component if
  `fullJob.summary` exists.

`doSummarize()`:
1. Read key + config from `summarize-client`.
2. If no key → open Settings modal with banner.
3. Run `summarize(job)` → get `{summary, model, promptName}`.
4. `PATCH /api/jobs/:id` with
   `{ summary, summaryModel: model, summaryPrompt: promptName,
      summarizedAt: Date.now() }`.
5. Trigger `generateSuggestedQuestions(job)` in the background →
   `PATCH` again with `suggestedQuestions: [...]` when done.

Visibility-change handling (existing) and over-summarize guard (existing)
are preserved.

### 4. `src/api/routes.js` (modified)

- `GET /api/prompts` — change response shape from
  `[{name, description}]` to `[{name, content, description}]`. The
  browser now needs the full prompt body.
- **Drop** `POST /api/jobs/:id/summarize` entirely.
- **Drop** `GET /api/summarize/config` and `PUT /api/summarize/config`.
- `PATCH /api/jobs/:id` — extend accepted fields with `suggestedQuestions`
  and the summary fields (`summary`, `summaryModel`, `summaryPrompt`,
  `summarizedAt`). Current route only accepts `selected` — needs
  widening.

### 5. `src/summarize/config.js` (deleted)

The `SummarizeConfig` class is no longer needed. `data/config.json`
should not exist after migration; if it does, leave it on disk (harmless).

### 6. `src/summarize/gemini.js` (deleted)

Not imported by anything anymore.

### 7. `public/js/components/settingsModal.js` (modified)

- Remove the "API key" field from the persisted config flow (it never
  left the browser anyway).
- Add an "API key" field that writes only to `localStorage.geminiKey`
  (masked input with show/hide).
- Keep model + default prompt fields, but write to `localStorage`
  via `summarize-client.setConfig()`.

### 8. `public/js/api.js` (modified)

- Remove `summarize()`, `getConfig()`, `saveConfig()`.
- Add `patchJob(id, patch)` (already exists, just expose it).

### 9. `server.js` (modified)

Drop the `summarizeConfig` wiring from `attachRoutes`.

### 10. Prompt files

- `prompts/quick-tldr.md` — append timestamp footer rule.
- `prompts/great-books-summarizer.md` — append timestamp footer rule.
- `prompts/key-points.md`, `prompts/section-outline.md`,
  `prompts/topic-deep-dive.md` — already mandate timestamps; no change.

**Footer rule text** (added to prompts that don't have it):

```
## Timestamp rule
Every claim, bullet, or evidence quote MUST include a timestamp link
`[mm:ss](t:N)` (where N is seconds elapsed in the video) so the web
view can seek the player and the downloaded .md stays portable.
```

## Data model

### Job fields (server-side, persisted)

- `summary` — markdown with `](t:N)` links (string, optional)
- `summaryModel` — string (optional)
- `summaryPrompt` — string (optional)
- `summarizedAt` — number (optional)
- **`suggestedQuestions`** — string[] (optional, new)

### Browser-only (localStorage)

- `geminiKey` — string (set in Settings)
- `summarizeCfg` — `{ model: string, defaultPrompt: string }`

### Browser-only (in-memory module state)

- `qnaThreads: Map<jobId, Array<{role: 'user'|'assistant', text: string}>>`

## Error handling

| Scenario | UX |
|----------|----|
| No API key | Settings modal opens with banner; user pastes key, retry. |
| Gemini 429 ("quota") or 403 ("unavailable") | Alert: *"Gemini đang chặn IP này. Đổi mạng hoặc dùng VPN."* No backend fallback. |
| Gemini 5xx | Alert with error message; button re-enables. |
| Transcript < 500 chars | Button disabled, warning banner shown (existing). |
| `generateSuggestedQuestions` fails | Buttons don't render; user can still use "Hỏi thêm". |
| `/api/prompts` fetch fails | Show "Không tải được prompts. Tải lại?" banner. |

## Testing

### Unit tests (new)

- `public/js/summarize-client.test.js`:
  - `withTimestampRule` injects footer only when prompt lacks it.
  - `withTimestampRule` is idempotent (re-running on already-augmented
    text doesn't double-append).
- `test/api.integration.test.js`:
  - `GET /api/prompts` returns `content` field with full body.
  - Drop the 3 summarize-related tests (`NO_API_KEY`,
    `TRANSCRIPT_TOO_SHORT`, `NOT_READY`).
  - Add `PATCH /api/jobs/:id` accepts `suggestedQuestions`.

### Manual smoke

1. Submit a YouTube job, wait for done.
2. Switch to Bản tóm tắt tab → click ✨ Tóm tắt.
3. Verify summary appears with clickable timestamps.
4. Verify 3 suggested-question buttons appear below summary within
   ~3 seconds.
5. Click a suggested question → chat bubble appears.
6. Type into "Hỏi thêm" + submit → another bubble appears.
7. Reload page → summary persists, Q&A thread is empty.

## Migration / data

- Existing jobs with `summary` continue to work (frontend reads them
  unchanged).
- `data/config.json` is not deleted automatically. On next server start,
  nothing reads it; can be removed manually if desired.
- No DB migration script needed.

## Open questions

None at design-approval time.

### Resolution log

- **2026-08-05 — Q: Should we allow a custom-prompt textarea?** Initially
  excluded as a non-goal ("replaced by a fixed menu of actions"). During
  implementation the user found the menu too restrictive; reinstated as a
  settings field. `summarize()` honors `cfg.customPrompt` when non-empty,
  otherwise falls back to the selected built-in prompt. Decision: keep.
- **2026-08-05 — Q: Should Q&A history persist across reloads?**
  Initially excluded as a non-goal ("ephemeral, lost on reload"). The
  qaThread component now persists via `PATCH /api/jobs/:id { qaHistory }`;
  backend whitelist updated to accept this field. Decision: keep.
