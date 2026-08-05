# Browser-Side Gemini Summarize + Q&A Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Move all Gemini API calls from the Node backend to the browser, drop backend LLM endpoints, and add an interactive Q&A thread under each video's summary.

**Architecture:** Browser fetches prompts from a slimmed-down `GET /api/prompts` (now returns full content), keeps API key + model + default prompt in `localStorage`, and calls `generativelanguage.googleapis.com` directly. Backend stores summary fields + suggested questions via `PATCH /api/jobs/:id`. Q&A thread is in-memory only.

**Tech Stack:** Node.js + Express, vanilla ESM JS frontend, Jest + supertest, native `fetch`.

**Spec:** [docs/superpowers/specs/2026-08-05-browser-side-gemini-qa-design.md](../specs/2026-08-05-browser-side-gemini-qa-design.md)

## Global Constraints

- No backend code calls Gemini after Task 5.
- API key is **never** written to disk on the server, never sent in any HTTP request, never logged.
- All summary prompts (built-in or generated) must produce output with `[mm:ss](t:N)` links so the click-seek feature works.
- Q&A thread is in-memory (`Map` in `qaThread.js`); no `localStorage`, no `PATCH` round-trip per turn.
- 1 commit per task. Commit message format: `feat|fix|test|docs|chore: <short summary>`.
- All existing 72 Jest tests must still pass after every task.
- Footer rule text (verbatim) when injecting timestamp rule:

```
## Timestamp rule
Every claim, bullet, or evidence quote MUST include a timestamp link
`[mm:ss](t:N)` (where N is seconds elapsed in the video) so the web
view can seek the player and the downloaded .md stays portable.
```

- Suggested-questions prompt (verbatim): *"Đọc transcript và đề xuất 3 câu hỏi ngắn (< 12 từ/câu) về các điểm quan trọng nhất. Trả về JSON array."*

---

## File map

**New files:**
- `public/js/summarize-client.js` — owns all Gemini calls on the client.
- `public/js/components/qaThread.js` — Q&A thread + suggested-questions row + "Hỏi thêm" textarea.
- `test/summarize-client.test.js` — unit tests for `withTimestampRule` and config helpers (uses Jest's CommonJS env — see Task 1).

**Modified files:**
- `src/api/routes.js` — `GET /api/prompts` returns content; drop `/api/summarize/config` and `/api/jobs/:id/summarize`; widen `PATCH /api/jobs/:id`.
- `public/js/api.js` — drop `summarize/getConfig/saveConfig`; expose `patchJob`.
- `public/js/components/detail.js` — rewrite `renderSummary` and `doSummarize`.
- `public/js/components/settingsModal.js` — model + default prompt + key (key writes only to `localStorage`).
- `server.js` — drop `summarizeConfig` wiring.
- `prompts/quick-tldr.md` — append timestamp footer.
- `prompts/great-books-summarizer.md` — append timestamp footer.
- `test/api.integration.test.js` — drop 3 summarize tests, add prompts-content + PATCH tests.

**Deleted files (after their replacements land):**
- `src/summarize/config.js`
- `src/summarize/gemini.js`

---

### Task 1: Test scaffold + first failing test for `withTimestampRule`

**Files:**
- Create: `test/summarize-client.test.js`
- Create: `public/js/summarize-client.js`

**Interfaces:**
- Produces: `withTimestampRule(promptText: string): string` — appends footer rule if `promptText` does not already mention `[mm:ss]` or `(t:`, otherwise returns input unchanged.

- [ ] **Step 1: Write the failing test**

Create `test/summarize-client.test.js`:

```js
const { withTimestampRule } = require('../public/js/summarize-client');

describe('withTimestampRule', () => {
  test('appends footer when prompt has no timestamp mention', () => {
    const out = withTimestampRule('Summarize the following transcript in 3 bullets.');
    expect(out).toContain('## Timestamp rule');
    expect(out).toContain('[mm:ss](t:N)');
    expect(out.startsWith('Summarize the following transcript')).toBe(true);
  });

  test('returns input unchanged when prompt already mentions [mm:ss]', () => {
    const input = 'Use [mm:ss](t:N) timestamps on every claim.';
    expect(withTimestampRule(input)).toBe(input);
  });

  test('returns input unchanged when prompt already mentions (t:', () => {
    const input = 'Every bullet must end with (t:123).';
    expect(withTimestampRule(input)).toBe(input);
  });

  test('is idempotent — appending twice still yields a single rule section', () => {
    const once = withTimestampRule('plain');
    const twice = withTimestampRule(once);
    const matches = twice.match(/## Timestamp rule/g) || [];
    expect(matches.length).toBe(1);
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

```bash
export PATH="$HOME/.nvm/versions/node/v22.23.0/bin:$PATH"
npx jest test/summarize-client.test.js
```

Expected: FAIL — `Cannot find module '../public/js/summarize-client'`.

- [ ] **Step 3: Write minimal implementation**

Create `public/js/summarize-client.js` with the helper (the file uses CommonJS so the test can `require` it; the actual frontend will use the same module via a separate ESM import bridge — see Task 7):

```js
const TIMESTAMP_FOOTER = `## Timestamp rule
Every claim, bullet, or evidence quote MUST include a timestamp link
\`[mm:ss](t:N)\` (where N is seconds elapsed in the video) so the web
view can seek the player and the downloaded .md stays portable.`;

function withTimestampRule(promptText) {
  if (!promptText) return promptText;
  const hasMmSs = promptText.includes('[mm:ss]');
  const hasTColon = promptText.includes('(t:');
  if (hasMmSs || hasTColon) return promptText;
  return `${promptText.trim()}\n\n${TIMESTAMP_FOOTER}\n`;
}

module.exports = { withTimestampRule };
```

- [ ] **Step 4: Run test to verify it passes**

```bash
npx jest test/summarize-client.test.js
```

Expected: PASS (4/4).

- [ ] **Step 5: Commit**

```bash
git add test/summarize-client.test.js public/js/summarize-client.js
git commit -m "feat(summarize-client): add withTimestampRule helper"
```

---

### Task 2: Config helpers in `summarize-client.js`

**Files:**
- Modify: `public/js/summarize-client.js`
- Modify: `test/summarize-client.test.js`

**Interfaces:**
- Produces: `getKey(): string|null`, `setKey(key: string): void`, `clearKey(): void`, `getConfig(): {model, defaultPrompt}`, `setConfig(patch): {model, defaultPrompt}` — all backed by `localStorage` keys `geminiKey` and `summarizeCfg`.

- [ ] **Step 1: Write failing tests**

Append to `test/summarize-client.test.js`:

```js
const { getKey, setKey, clearKey, getConfig, setConfig } = require('../public/js/summarize-client');

beforeEach(() => {
  global.localStorage = {
    _data: {},
    getItem(k) { return this._data[k] ?? null; },
    setItem(k, v) { this._data[k] = String(v); },
    removeItem(k) { delete this._data[k]; },
    clear() { this._data = {}; },
  };
});

describe('config + key', () => {
  test('getKey returns null when no key set', () => {
    expect(getKey()).toBeNull();
  });

  test('setKey + getKey round-trip', () => {
    setKey('AIza-abc');
    expect(getKey()).toBe('AIza-abc');
  });

  test('clearKey removes the key', () => {
    setKey('AIza-abc');
    clearKey();
    expect(getKey()).toBeNull();
  });

  test('getConfig returns defaults when nothing stored', () => {
    expect(getConfig()).toEqual({ model: 'gemini-2.5-flash', defaultPrompt: 'great-books-summarizer' });
  });

  test('setConfig merges and persists', () => {
    setConfig({ defaultPrompt: 'key-points' });
    expect(getConfig()).toEqual({ model: 'gemini-2.5-flash', defaultPrompt: 'key-points' });
  });

  test('setConfig ignores unknown keys', () => {
    setConfig({ model: 'gemini-2.0-flash', apiKey: 'leak', evil: true });
    expect(getConfig()).toEqual({ model: 'gemini-2.0-flash', defaultPrompt: 'great-books-summarizer' });
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

```bash
npx jest test/summarize-client.test.js
```

Expected: FAIL — `getKey is not a function` etc.

- [ ] **Step 3: Implement the helpers**

Add to `public/js/summarize-client.js`:

```js
const KEY_STORAGE = 'geminiKey';
const CFG_STORAGE = 'summarizeCfg';
const DEFAULT_CFG = { model: 'gemini-2.5-flash', defaultPrompt: 'great-books-summarizer' };

function ls() {
  if (typeof globalThis.localStorage === 'undefined') return null;
  return globalThis.localStorage;
}

function getKey() {
  return ls() ? ls().getItem(KEY_STORAGE) : null;
}
function setKey(key) {
  if (!ls()) return;
  if (key) ls().setItem(KEY_STORAGE, key);
  else ls().removeItem(KEY_STORAGE);
}
function clearKey() { setKey(null); }

function getConfig() {
  const raw = ls() ? ls().getItem(CFG_STORAGE) : null;
  if (!raw) return { ...DEFAULT_CFG };
  try { return { ...DEFAULT_CFG, ...JSON.parse(raw) }; }
  catch { return { ...DEFAULT_CFG }; }
}
function setConfig(patch) {
  const next = { ...getConfig() };
  if (typeof patch.model === 'string') next.model = patch.model.trim();
  if (typeof patch.defaultPrompt === 'string') next.defaultPrompt = patch.defaultPrompt.trim();
  if (ls()) ls().setItem(CFG_STORAGE, JSON.stringify(next));
  return next;
}
```

- [ ] **Step 4: Run test to verify it passes**

```bash
npx jest test/summarize-client.test.js
```

Expected: PASS (4+6 = 10 tests).

- [ ] **Step 5: Commit**

```bash
git add public/js/summarize-client.js test/summarize-client.test.js
git commit -m "feat(summarize-client): add localStorage-backed key + config helpers"
```

---

### Task 3: `callGemini` and `summarize` in `summarize-client.js`

**Files:**
- Modify: `public/js/summarize-client.js`

**Interfaces:**
- Produces:
  - `callGemini({ apiKey, model, systemPrompt, userText, history = [] }): Promise<string>` — POST to `https://generativelanguage.googleapis.com/v1beta/models/<model>:generateContent?key=<apiKey>`. Body: `{contents: [{role:'user',parts:[{text: systemPrompt + '\n\n---\n\n' + userText}]}]}` plus optional `history` (each `{role, parts:[{text}]}`). Throws with `code` and `body` on 4xx like `api.js` does.
  - `summarize({ promptContent, transcript }): Promise<{summary, model, promptName}>` — wraps `callGemini`, applying `withTimestampRule` to `promptContent`, reading key + model from `localStorage`.

- [ ] **Step 1: Write failing tests for `summarize` (mocking fetch)**

Append to `test/summarize-client.test.js`:

```js
const { summarize } = require('../public/js/summarize-client');

describe('summarize()', () => {
  let originalFetch;
  beforeEach(() => {
    global.localStorage = {
      _data: { geminiKey: 'AIza-test' },
      getItem(k) { return this._data[k] ?? null; },
      setItem(k, v) { this._data[k] = String(v); },
      removeItem(k) { delete this._data[k]; },
      clear() { this._data = {}; },
    };
    originalFetch = global.fetch;
  });
  afterEach(() => { global.fetch = originalFetch; });

  test('throws NO_API_KEY when no key set', async () => {
    global.localStorage._data = {};
    await expect(summarize({ promptContent: 'p', transcript: 't' }))
      .rejects.toMatchObject({ code: 'NO_API_KEY' });
  });

  test('POSTs to Gemini and returns parsed text', async () => {
    let captured;
    global.fetch = async (url, opts) => {
      captured = { url, opts };
      return {
        ok: true,
        status: 200,
        json: async () => ({
          candidates: [{ content: { parts: [{ text: 'Đây là tóm tắt.' }] } }],
        }),
      };
    };
    const out = await summarize({ promptContent: 'Summarize this.', transcript: 'abc def ghi' });
    expect(out.summary).toBe('Đây là tóm tắt.');
    expect(captured.url).toContain('key=AIza-test');
    expect(captured.url).toContain('gemini-2.5-flash');
    const body = JSON.parse(captured.opts.body);
    // Timestamp rule must be auto-appended to plain prompt
    expect(body.contents[0].parts[0].text).toContain('## Timestamp rule');
    expect(body.contents[0].parts[0].text).toContain('abc def ghi');
  });

  test('does NOT append timestamp rule if prompt already mentions t:', async () => {
    let captured;
    global.fetch = async (url, opts) => {
      captured = { url, opts };
      return { ok: true, status: 200, json: async () => ({ candidates: [{ content: { parts: [{ text: 'ok' }] } }] }) };
    };
    await summarize({
      promptContent: 'Use [mm:ss](t:N) everywhere.',
      transcript: 'x',
    });
    const body = JSON.parse(captured.opts.body);
    const occurrences = (body.contents[0].parts[0].text.match(/## Timestamp rule/g) || []).length;
    expect(occurrences).toBe(1); // only the one in the input prompt
  });

  test('throws with code on 4xx', async () => {
    global.fetch = async () => ({
      ok: false,
      status: 429,
      json: async () => ({ error: { message: 'quota exceeded' } }),
    });
    await expect(summarize({ promptContent: 'p', transcript: 't' }))
      .rejects.toMatchObject({ code: 'SUMMARIZE_FAILED', status: 429 });
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

```bash
npx jest test/summarize-client.test.js
```

Expected: FAIL — `summarize is not a function`.

- [ ] **Step 3: Implement `callGemini` + `summarize`**

Add to `public/js/summarize-client.js`:

```js
async function callGemini({ apiKey, model, systemPrompt, userText, history = [] }) {
  if (!apiKey) {
    const err = new Error('Chưa có Gemini API key');
    err.code = 'NO_API_KEY';
    throw err;
  }
  if (!model) model = 'gemini-2.5-flash';

  const contents = [];
  if (history.length) {
    for (const h of history) {
      contents.push({ role: h.role, parts: [{ text: h.text }] });
    }
  }
  const composed = `${systemPrompt}\n\n---\n\n${userText}`;
  contents.push({ role: 'user', parts: [{ text: composed }] });

  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      contents,
      generationConfig: { temperature: 0.4 },
    }),
  });

  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    const err = new Error(body?.error?.message || `HTTP ${res.status}`);
    err.code = 'SUMMARIZE_FAILED';
    err.status = res.status;
    err.body = body;
    throw err;
  }

  const data = await res.json();
  const text = data?.candidates?.[0]?.content?.parts?.map(p => p.text || '').join('') || '';
  if (!text) {
    const err = new Error('Gemini trả về response rỗng');
    err.code = 'SUMMARIZE_EMPTY';
    throw err;
  }
  return text;
}

async function summarize({ promptContent, transcript }) {
  const key = getKey();
  if (!key) {
    const err = new Error('Chưa có Gemini API key');
    err.code = 'NO_API_KEY';
    throw err;
  }
  const cfg = getConfig();
  const augmented = withTimestampRule(promptContent);
  const summary = await callGemini({
    apiKey: key,
    model: cfg.model,
    systemPrompt: augmented,
    userText: transcript,
  });
  return { summary, model: cfg.model, promptName: cfg.defaultPrompt };
}

module.exports = { withTimestampRule, getKey, setKey, clearKey, getConfig, setConfig, callGemini, summarize };
```

- [ ] **Step 4: Run test to verify it passes**

```bash
npx jest test/summarize-client.test.js
```

Expected: PASS (10+4 = 14 tests).

- [ ] **Step 5: Commit**

```bash
git add public/js/summarize-client.js test/summarize-client.test.js
git commit -m "feat(summarize-client): add callGemini and summarize wrappers"
```

---

### Task 4: `generateSuggestedQuestions` + `askQuestion` in `summarize-client.js`

**Files:**
- Modify: `public/js/summarize-client.js`
- Modify: `test/summarize-client.test.js`

**Interfaces:**
- Produces:
  - `generateSuggestedQuestions(transcript): Promise<string[]>` — calls Gemini with the suggested-questions prompt + transcript; parses JSON array (strips ```json fences).
  - `askQuestion({ transcript, summary, question, history }): Promise<{answer, history}>` — calls Gemini with `{systemPrompt: 'Bạn là trợ lý trả lời câu hỏi về transcript sau. Trả lời ngắn gọn, tiếng Việt.', userText: transcript + '\n\n---\n\nTÓM TẮT:\n' + summary + '\n\n---\n\nCÂU HỎI:\n' + question, history}`. Returns the new turn.

- [ ] **Step 1: Write failing tests**

Append to `test/summarize-client.test.js`:

```js
const { generateSuggestedQuestions, askQuestion } = require('../public/js/summarize-client');

describe('generateSuggestedQuestions()', () => {
  beforeEach(() => {
    global.localStorage = {
      _data: { geminiKey: 'AIza-test' },
      getItem(k) { return this._data[k] ?? null; },
      setItem(k, v) { this._data[k] = String(v); },
    };
    global.fetch = async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        candidates: [{ content: { parts: [{ text: '```json\n["Ý chính?", "Quan điểm trái chiều?", "Phần quan trọng nhất?"]\n```' }] } }],
      }),
    });
  });

  test('returns parsed array of 3 strings', async () => {
    const qs = await generateSuggestedQuestions('transcript body');
    expect(qs).toEqual(['Ý chính?', 'Quan điểm trái chiều?', 'Phần quan trọng nhất?']);
  });

  test('handles plain JSON without fences', async () => {
    global.fetch = async () => ({
      ok: true, status: 200,
      json: async () => ({ candidates: [{ content: { parts: [{ text: '["a","b","c"]' }] } }] }),
    });
    const qs = await generateSuggestedQuestions('x');
    expect(qs).toEqual(['a', 'b', 'c']);
  });
});

describe('askQuestion()', () => {
  beforeEach(() => {
    global.localStorage = {
      _data: { geminiKey: 'AIza-test' },
      getItem(k) { return this._data[k] ?? null; },
    };
  });

  test('sends transcript + summary + question as user text', async () => {
    let captured;
    global.fetch = async (url, opts) => {
      captured = { url, opts };
      return { ok: true, status: 200, json: async () => ({ candidates: [{ content: { parts: [{ text: 'Trả lời.' }] } }] }) };
    };
    const out = await askQuestion({
      transcript: 'the transcript',
      summary: 'the summary',
      question: 'ý chính?',
    });
    expect(out.answer).toBe('Trả lời.');
    const body = JSON.parse(captured.opts.body);
    const text = body.contents[body.contents.length - 1].parts[0].text;
    expect(text).toContain('the transcript');
    expect(text).toContain('the summary');
    expect(text).toContain('ý chính?');
    expect(text).not.toContain('## Timestamp rule'); // Q&A never gets timestamp rule
  });

  test('appends turn to history and returns updated history', async () => {
    global.fetch = async () => ({ ok: true, status: 200, json: async () => ({ candidates: [{ content: { parts: [{ text: 'A1' }] } }] }) });
    const history = [];
    const out = await askQuestion({ transcript: 't', summary: 's', question: 'q1', history });
    expect(out.history).toEqual([
      { role: 'user', text: expect.stringContaining('q1') },
      { role: 'model', text: 'A1' },
    ]);
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

```bash
npx jest test/summarize-client.test.js
```

Expected: FAIL — `generateSuggestedQuestions is not a function`.

- [ ] **Step 3: Implement the two functions**

Add to `public/js/summarize-client.js`:

```js
const SUGGEST_PROMPT = `Đọc transcript và đề xuất 3 câu hỏi ngắn (< 12 từ/câu) về các điểm quan trọng nhất. Trả về JSON array.`;

const QA_SYSTEM_PROMPT = `Bạn là trợ lý trả lời câu hỏi về transcript sau. Trả lời ngắn gọn, tiếng Việt.`;

async function generateSuggestedQuestions(transcript) {
  const key = getKey();
  if (!key) {
    const err = new Error('Chưa có Gemini API key');
    err.code = 'NO_API_KEY';
    throw err;
  }
  const cfg = getConfig();
  const text = await callGemini({
    apiKey: key,
    model: cfg.model,
    systemPrompt: SUGGEST_PROMPT,
    userText: transcript,
  });
  // Strip ```json fences
  const cleaned = text.replace(/```json\s*/g, '').replace(/```\s*/g, '').trim();
  const match = cleaned.match(/\[[\s\S]*\]/);
  const json = match ? match[0] : cleaned;
  const arr = JSON.parse(json);
  if (!Array.isArray(arr)) throw new Error('Gemini không trả JSON array');
  return arr.slice(0, 3).map(s => String(s).trim()).filter(Boolean);
}

async function askQuestion({ transcript, summary, question, history = [] }) {
  const key = getKey();
  if (!key) {
    const err = new Error('Chưa có Gemini API key');
    err.code = 'NO_API_KEY';
    throw err;
  }
  const cfg = getConfig();
  const userText = `${transcript}\n\n---\n\nTÓM TẮT:\n${summary}\n\n---\n\nCÂU HỎI:\n${question}`;
  const newHistory = [...history, { role: 'user', text: userText }];
  const answer = await callGemini({
    apiKey: key,
    model: cfg.model,
    systemPrompt: QA_SYSTEM_PROMPT,
    userText,
    history: history, // do NOT include the just-pushed user turn — callGemini appends it
  });
  newHistory.push({ role: 'model', text: answer });
  return { answer, history: newHistory };
}

module.exports = {
  withTimestampRule,
  getKey, setKey, clearKey,
  getConfig, setConfig,
  callGemini, summarize,
  generateSuggestedQuestions, askQuestion,
};
```

- [ ] **Step 4: Run test to verify it passes**

```bash
npx jest test/summarize-client.test.js
```

Expected: PASS (14+5 = 19 tests).

- [ ] **Step 5: Commit**

```bash
git add public/js/summarize-client.js test/summarize-client.test.js
git commit -m "feat(summarize-client): add suggested-questions + askQuestion"
```

---

### Task 5: Backend — drop LLM endpoints, widen PATCH, return full prompt content

**Files:**
- Modify: `src/api/routes.js`
- Modify: `test/api.integration.test.js`

**Interfaces:**
- `GET /api/prompts` — returns `[{name, content, description}]`.
- `PATCH /api/jobs/:id` — body accepts `selected`, `summary`, `summaryModel`, `summaryPrompt`, `summarizedAt`, `suggestedQuestions`. Updates the job.
- Delete `POST /api/jobs/:id/summarize`.
- Delete `GET/PUT /api/summarize/config`.

- [ ] **Step 1: Update existing integration tests for new shape**

In `test/api.integration.test.js`, find the test block that hits `GET /api/prompts` (if any) and remove it (the spec says drop summarize-related tests; the prompts test is replaced by a new content test below). Find the three summarize-related tests (`NO_API_KEY`, `TRANSCRIPT_TOO_SHORT`, `NOT_READY`) added previously and delete them.

- [ ] **Step 2: Write failing tests for new backend contract**

Append to `test/api.integration.test.js`:

```js
test('GET /api/prompts returns name + content + description', async () => {
  const res = await request(app).get('/api/prompts');
  expect(res.status).toBe(200);
  expect(Array.isArray(res.body)).toBe(true);
  expect(res.body.length).toBeGreaterThan(0);
  const p = res.body[0];
  expect(p).toHaveProperty('name');
  expect(p).toHaveProperty('content');
  expect(p).toHaveProperty('description');
  expect(p.content.length).toBeGreaterThan(20);
});

test('PATCH /api/jobs/:id accepts summary fields', async () => {
  const created = await request(app).post('/api/jobs').send({ url: 'https://youtu.be/abc' });
  const res = await request(app).patch(`/api/jobs/${created.body.id}`).send({
    summary: '## Heading\nbody',
    summaryModel: 'gemini-2.5-flash',
    summaryPrompt: 'key-points',
    summarizedAt: 1234567890,
  });
  expect(res.status).toBe(200);
  expect(res.body.summary).toContain('Heading');
  expect(res.body.summaryModel).toBe('gemini-2.5-flash');
  expect(res.body.summarizedAt).toBe(1234567890);
});

test('PATCH /api/jobs/:id accepts suggestedQuestions', async () => {
  const created = await request(app).post('/api/jobs').send({ url: 'https://youtu.be/abc' });
  const res = await request(app).patch(`/api/jobs/${created.body.id}`).send({
    suggestedQuestions: ['q1', 'q2', 'q3'],
  });
  expect(res.status).toBe(200);
  expect(res.body.suggestedQuestions).toEqual(['q1', 'q2', 'q3']);
});

test('POST /api/jobs/:id/summarize no longer exists (returns 404)', async () => {
  const created = await request(app).post('/api/jobs').send({ url: 'https://youtu.be/abc' });
  const res = await request(app).post(`/api/jobs/${created.body.id}/summarize`).send({});
  expect(res.status).toBe(404);
});
```

- [ ] **Step 3: Run test to verify it fails**

```bash
npx jest test/api.integration.test.js
```

Expected: FAIL — `GET /api/prompts` returns without `content`; `PATCH` rejects `summary`; `POST .../summarize` still returns 400 (not 404).

- [ ] **Step 4: Implement changes**

In `src/api/routes.js`:

(a) Change `GET /api/prompts` to return full content:

```js
app.get('/api/prompts', async (req, res) => {
  try {
    const all = await listPrompts(promptsDir);
    res.json(all.map(({ name, content, description }) => ({ name, content, description })));
  } catch (err) {
    res.status(500).json({ error: err.message, code: 'PROMPTS_ERROR' });
  }
});
```

(b) Delete `GET /api/summarize/config` and `PUT /api/summarize/config` blocks.

(c) Delete the entire `POST /api/jobs/:id/summarize` block.

(d) Widen `PATCH /api/jobs/:id` whitelist:

```js
app.patch('/api/jobs/:id', async (req, res) => {
  const job = store.get(req.params.id);
  if (!job) return res.status(404).json({ error: 'Không tìm thấy job', code: 'NOT_FOUND' });
  const patch = {};
  const b = req.body || {};
  if (typeof b.selected === 'boolean') patch.selected = b.selected;
  if (typeof b.summary === 'string') patch.summary = b.summary;
  if (typeof b.summaryModel === 'string') patch.summaryModel = b.summaryModel.trim();
  if (typeof b.summaryPrompt === 'string') patch.summaryPrompt = b.summaryPrompt.trim();
  if (typeof b.summarizedAt === 'number') patch.summarizedAt = b.summarizedAt;
  if (Array.isArray(b.suggestedQuestions)) {
    patch.suggestedQuestions = b.suggestedQuestions
      .filter(s => typeof s === 'string')
      .map(s => s.trim())
      .filter(Boolean)
      .slice(0, 5);
  }
  if (Object.keys(patch).length === 0) {
    return res.status(400).json({ error: 'Không có trường hợp lệ', code: 'INVALID_PATCH' });
  }
  const updated = await store.update(job.id, patch);
  bus.emit('job.updated', updated);
  res.json(updated);
});
```

- [ ] **Step 5: Run test to verify it passes**

```bash
npx jest test/api.integration.test.js
```

Expected: PASS (26+4 = 30 tests).

- [ ] **Step 6: Commit**

```bash
git add src/api/routes.js test/api.integration.test.js
git commit -m "feat(api): drop summarize endpoints, return prompt content, widen PATCH"
```

---

### Task 6: Delete dead backend summarize modules + clean `server.js`

**Files:**
- Delete: `src/summarize/config.js`
- Delete: `src/summarize/gemini.js`
- Modify: `server.js`

- [ ] **Step 1: Run tests to confirm nothing depended on these**

```bash
npx jest
```

Expected: PASS (still 72+).

- [ ] **Step 2: Delete the files**

```bash
rm src/summarize/config.js src/summarize/gemini.js
rmdir src/summarize 2>/dev/null || true
```

- [ ] **Step 3: Remove summarize wiring from `server.js`**

In `server.js`:
- Delete `const { SummarizeConfig } = require('./src/summarize/config');`
- Delete the `summarizeConfig = new SummarizeConfig(...)` block + `await summarizeConfig.load();`
- Delete `summarizeConfig,` from the `attachRoutes(...)` call.

- [ ] **Step 4: Run full suite + boot smoke**

```bash
npx jest
PORT=3999 node server.js &
sleep 2
curl -s http://localhost:3999/api/prompts | head -c 200
curl -s http://localhost:3999/api/summarize/config  # should be 404
kill %1
```

Expected: prompts returns JSON array; `/api/summarize/config` returns 404; all tests pass.

- [ ] **Step 5: Commit**

```bash
git add -A
git commit -m "chore(summarize): drop backend Gemini modules + wiring"
```

---

### Task 7: ESM bridge for `summarize-client.js` in the browser

**Files:**
- Modify: `public/js/summarize-client.js` (add ESM exports at the bottom)

The frontend loads JS as ES modules. The test file uses CommonJS `require`. Both must coexist.

- [ ] **Step 1: Confirm Jest still passes (no change yet)**

```bash
npx jest test/summarize-client.test.js
```

Expected: PASS.

- [ ] **Step 2: Append ESM bridge to `public/js/summarize-client.js`**

```js
// ESM bridge for the browser. The CJS `module.exports` above is preserved
// for Jest. The browser side does `import * as sc from './summarize-client.js'`.
export {
  withTimestampRule,
  getKey, setKey, clearKey,
  getConfig, setConfig,
  callGemini, summarize,
  generateSuggestedQuestions, askQuestion,
};
```

- [ ] **Step 3: Run tests (CJS still works)**

```bash
npx jest test/summarize-client.test.js
```

Expected: PASS.

- [ ] **Step 4: Commit**

```bash
git add public/js/summarize-client.js
git commit -m "feat(summarize-client): expose ESM exports for browser"
```

---

### Task 8: Frontend `api.js` — drop LLM calls, expose `patchJob`

**Files:**
- Modify: `public/js/api.js`

- [ ] **Step 1: Remove obsolete methods and add `patchJob`**

In `public/js/api.js`:

(a) Replace `getConfig: () => jsonFetch('/api/summarize/config')` and `saveConfig` block with nothing.

(b) Replace `summarize: (id, body = {}) => jsonFetch(...)` block with nothing.

(c) Add `patchJob` to the `api` object (next to `deleteJob`):

```js
patchJob: (id, patch) => jsonFetch(`/api/jobs/${id}`, {
  method: 'PATCH',
  body: JSON.stringify(patch),
}),
```

- [ ] **Step 2: Search the codebase for callers of removed methods**

```bash
grep -rn "api\.summarize\|api\.getConfig\|api\.saveConfig" public/
```

Expected: only `detail.js` and `settingsModal.js` — both will be updated in Tasks 9 and 10.

- [ ] **Step 3: Commit**

```bash
git add public/js/api.js
git commit -m "refactor(api): drop summarize/config calls; add patchJob"
```

---

### Task 9: Settings modal — key + model + default prompt

**Files:**
- Modify: `public/js/components/settingsModal.js`

**Interfaces:**
- 3 fields: API key (masked, writes only to `localStorage.geminiKey` via `setKey`), model (text, writes to `summarizeCfg.model`), default prompt (dropdown built from `GET /api/prompts`, writes to `summarizeCfg.defaultPrompt`).

- [ ] **Step 1: Read the current file to understand structure**

Open `public/js/components/settingsModal.js`. Identify the form-rendering function.

- [ ] **Step 2: Replace its form-render block**

Replace the existing form rendering with:

```js
import { setKey, getKey, setConfig, getConfig } from '../summarize-client.mjs';
import { api } from '../api.js';

async function renderForm(form, onSaved) {
  const prompts = await api.listPrompts();
  const cfg = getConfig();
  const currentKey = getKey();

  form.innerHTML = `
    <label>
      <span>Gemini API key</span>
      <input type="password" name="geminiKey" autocomplete="off" placeholder="${currentKey ? '•••••• (đã lưu)' : 'AIza…'}" />
      <small>Key chỉ lưu trong trình duyệt (localStorage). Không gửi lên server.</small>
    </label>
    <label>
      <span>Model</span>
      <input type="text" name="model" value="${cfg.model}" />
    </label>
    <label>
      <span>Prompt mặc định</span>
      <select name="defaultPrompt">
        ${prompts.map(p => `<option value="${p.name}" ${cfg.defaultPrompt === p.name ? 'selected' : ''}>${p.name} — ${p.description.slice(0,60)}</option>`).join('')}
      </select>
    </label>
    <div class="settings-modal__actions">
      <button type="submit" class="btn btn--primary">Lưu</button>
    </div>
  `;
  form.onsubmit = (e) => {
    e.preventDefault();
    const data = new FormData(form);
    const newKey = data.get('geminiKey');
    if (typeof newKey === 'string' && newKey.trim()) setKey(newKey.trim());
    setConfig({
      model: String(data.get('model') || ''),
      defaultPrompt: String(data.get('defaultPrompt') || ''),
    });
    if (onSaved) onSaved();
  };
}
```

(Adjust to match the existing modal's outer structure — wire `renderForm` into whatever button click or open() lifecycle already exists.)

- [ ] **Step 3: Smoke-check in browser**

Open `http://localhost:3999`, click ⚙, verify the modal shows 3 fields. Paste a key, save, reload — key still masked on next open.

- [ ] **Step 4: Commit**

```bash
git add public/js/components/settingsModal.js
git commit -m "feat(settings): localStorage-backed key + model + default prompt"
```

---

### Task 10: `detail.js` — rewrite `renderSummary` and `doSummarize`

**Files:**
- Modify: `public/js/components/detail.js`

**Interfaces:**
- Summary tab action row:
  - If no summary: `[prompt dropdown] [✨ Tóm tắt]`.
  - If summary exists: `[prompt dropdown (locked)] [↻ Tóm tắt lại] [Preview] [⬇ .md]`.
- After summary renders, mount `<qaThread>` for the job.
- `doSummarize()` uses `summarize()` from `summarize-client.js`, then `patchJob()` to persist, then triggers `generateSuggestedQuestions` in the background.

- [ ] **Step 1: Replace imports**

At the top of `public/js/components/detail.js`, replace:
```js
import { mountSettingsModal } from './settingsModal.js';
```
with:
```js
import * as sc from '../summarize-client.mjs';
import { mountSettingsModal } from './settingsModal.js';
import { mountQaThread } from './qaThread.js';
```

- [ ] **Step 2: Rewrite the summary-tab action row + summary body**

Replace the entire `renderSummary` function with:

```js
async function renderSummary() {
  const transcript = fullJob.transcriptText || '';
  const charCount = transcript.length;
  const wordCount = transcript.split(/\s+/).filter(Boolean).length;
  const tooShort = charCount < 500;

  // Load prompt list once (cached by browser after first fetch)
  const prompts = await api.listPrompts();
  const cfg = sc.getConfig();
  const activePromptName = fullJob.summaryPrompt || cfg.defaultPrompt;

  const actions = document.createElement('div');
  actions.className = 'detail__actions';

  const promptSelect = document.createElement('select');
  promptSelect.className = 'detail__prompt-select';
  for (const p of prompts) {
    const opt = document.createElement('option');
    opt.value = p.name;
    opt.textContent = `${p.name} — ${p.description.slice(0, 60)}`;
    if (p.name === activePromptName) opt.selected = true;
    promptSelect.appendChild(opt);
  }
  if (fullJob.summary) promptSelect.disabled = true; // locked per spec
  actions.appendChild(promptSelect);

  const sumBtn = document.createElement('button');
  sumBtn.className = 'btn btn--primary';
  sumBtn.textContent = fullJob.summary ? '↻ Tóm tắt lại' : '✨ Tóm tắt';
  if (tooShort && !fullJob.summary) sumBtn.disabled = true;
  sumBtn.addEventListener('click', () => doSummarize(sumBtn, promptSelect));
  actions.appendChild(sumBtn);

  if (fullJob.summary) {
    const previewBtn = document.createElement('button');
    previewBtn.className = 'btn';
    previewBtn.textContent = 'Preview';
    previewBtn.addEventListener('click', () => previewCtl.open(fullJob.summary));
    actions.appendChild(previewBtn);

    const dlBtn = document.createElement('a');
    dlBtn.className = 'btn';
    dlBtn.textContent = '⬇ .md';
    dlBtn.href = api.downloadUrl(fullJob.id, 'md');
    dlBtn.download = '';
    actions.appendChild(dlBtn);
  }
  root.appendChild(actions);

  // Over-summarize guard
  if (tooShort && !fullJob.summary) {
    const warn = document.createElement('div');
    warn.className = 'detail__warn';
    warn.textContent = `⚠ Transcript quá ngắn (${charCount} ký tự, ~${wordCount} từ) — không cần tóm tắt.`;
    root.appendChild(warn);
  }

  // Video embed (existing)
  const playerId = `yt-player-${fullJob.id}`;
  const videoId = fullJob.videoId;
  if (videoId) {
    const playerWrap = document.createElement('div');
    playerWrap.className = 'detail__player';
    playerWrap.innerHTML = `<iframe id="${playerId}" class="detail__player-iframe"
      src="https://www.youtube-nocookie.com/embed/${encodeURIComponent(videoId)}?enablejsapi=1&rel=0"
      title="YouTube video player"
      frameborder="0"
      allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share"
      allowfullscreen></iframe>`;
    root.appendChild(playerWrap);
  }

  // Stale-timestamp warning (existing)
  const hasTimestamps = fullJob.summary && /\]\(t:\d+\)/.test(fullJob.summary);
  if (fullJob.summary && !hasTimestamps) {
    const warn = document.createElement('div');
    warn.className = 'detail__warn';
    warn.textContent = '⚠ Bản tóm tắt này chưa có timestamp. Bấm "↻ Tóm tắt lại" để tạo lại.';
    root.appendChild(warn);
  }

  // Status + body
  if (fullJob.summary) {
    const status = document.createElement('div');
    status.className = 'detail__meta';
    const when = new Date(fullJob.summarizedAt || Date.now()).toLocaleString('vi-VN');
    status.textContent = `Model: ${fullJob.summaryModel} · Prompt: ${fullJob.summaryPrompt} · ${when}`;
    root.appendChild(status);

    const wrap = document.createElement('div');
    wrap.className = 'detail__markdown';
    wrap.innerHTML = renderMarkdown(fullJob.summary);

    // Wire timestamp click-seek (existing)
    wrap.querySelectorAll('a.ts-link').forEach((a) => {
      a.addEventListener('click', (e) => {
        e.preventDefault();
        const sec = parseInt(a.dataset.ts || '0', 10);
        if (!Number.isFinite(sec) || sec < 0) return;
        const iframe = document.getElementById(playerId);
        if (!iframe || !iframe.contentWindow) return;
        iframe.contentWindow.postMessage(
          JSON.stringify({ event: 'command', func: 'seekTo', args: [sec, true] }), '*');
        iframe.contentWindow.postMessage(
          JSON.stringify({ event: 'command', func: 'playVideo', args: [] }), '*');
        iframe.scrollIntoView({ behavior: 'smooth', block: 'start' });
      });
    });
    root.appendChild(wrap);
  } else {
    const status = document.createElement('div');
    status.className = 'detail__meta';
    status.textContent = 'Chưa có bản tóm tắt. Bấm "✨ Tóm tắt" để tạo.';
    root.appendChild(status);
  }

  // Q&A thread (mounts under summary)
  if (fullJob.summary) {
    const qaMount = document.createElement('div');
    qaMount.className = 'detail__qa';
    root.appendChild(qaMount);
    mountQaThread(qaMount, {
      job: fullJob,
      onQuestionsUpdated: (qs) => {
        // Persist to server in background
        api.patchJob(fullJob.id, { suggestedQuestions: qs }).catch(() => {});
      },
    });
  }

  async function doSummarize(btn, selectEl) {
    if (!sc.getKey()) {
      if (confirm('Chưa có Gemini API key. Mở Settings để thêm ngay?')) {
        settingsCtl.open().catch(() => {});
      }
      return;
    }
    const chosenPromptName = selectEl.value;
    // Persist choice for next session
    sc.setConfig({ defaultPrompt: chosenPromptName });

    btn.disabled = true;
    const orig = btn.textContent;
    btn.textContent = 'Đang tóm tắt...';
    // tab visibility handler (existing) preserved
    let tabHidden = false;
    const onVis = () => {
      if (document.visibilityState === 'hidden') {
        tabHidden = true;
        btn.textContent = 'Đang tóm tắt (tab ẩn)...';
      } else if (tabHidden) {
        btn.textContent = 'Đang tóm tắt...';
        store.setState({});
      }
    };
    document.addEventListener('visibilitychange', onVis);
    try {
      const promptsList = await api.listPrompts();
      const promptEntry = promptsList.find(p => p.name === chosenPromptName);
      if (!promptEntry) throw new Error(`Không tìm thấy prompt: ${chosenPromptName}`);

      const { summary, model } = await sc.summarize({
        promptContent: promptEntry.content,
        transcript: transcript,
      });

      // Persist to server
      const updated = await api.patchJob(fullJob.id, {
        summary,
        summaryModel: model,
        summaryPrompt: chosenPromptName,
        summarizedAt: Date.now(),
      });
      Object.assign(fullJob, updated);
      ui.get(fullJob.id).activeTab = 'summary';
      store.setState({});

      // Generate suggested questions in the background
      try {
        const qs = await sc.generateSuggestedQuestions(transcript);
        const u2 = await api.patchJob(fullJob.id, { suggestedQuestions: qs });
        Object.assign(fullJob, u2);
        store.setState({});
      } catch (err) {
        console.warn('Suggested-questions generation failed:', err.message);
      }
    } catch (err) {
      const code = err.code || (err.body && err.body.code);
      if (code === 'NO_API_KEY') {
        if (confirm('Chưa có Gemini API key. Mở Settings để thêm ngay?')) {
          settingsCtl.open().catch(() => {});
        }
      } else if (err.status === 429 || err.status === 403) {
        alert('Gemini đang chặn IP này. Đổi mạng hoặc dùng VPN.');
      } else {
        alert('Lỗi tóm tắt: ' + err.message);
      }
      btn.disabled = false;
      btn.textContent = orig;
    } finally {
      document.removeEventListener('visibilitychange', onVis);
    }
  }
}
```

- [ ] **Step 3: Run all tests (backend + summarize-client)**

```bash
npx jest
```

Expected: PASS (full suite green).

- [ ] **Step 4: Boot server, manual smoke**

```bash
PORT=3999 node server.js &
sleep 2
# In browser: open http://localhost:3999, paste a real YouTube URL,
# wait for done, switch to Bản tóm tắt, paste API key in Settings,
# click ✨ Tóm tắt, verify summary + timestamps + suggested questions + Q&A thread.
kill %1
```

- [ ] **Step 5: Commit**

```bash
git add public/js/components/detail.js
git commit -m "feat(detail): client-side summarize + suggested questions + Q&A"
```

---

### Task 11: `qaThread.js` — Q&A thread component

**Files:**
- Create: `public/js/components/qaThread.js`

**Interfaces:**
- `mountQaThread(rootEl, { job, onQuestionsUpdated })` — renders suggested-questions row, chat thread, and "Hỏi thêm" textarea. Uses module-level `qnaThreads: Map<jobId, Array<{role, text}>>` for ephemeral state.

- [ ] **Step 1: Implement**

```js
import * as sc from '../summarize-client.mjs';
import { renderMarkdown } from './markdown.js';

const qnaThreads = new Map();

export function mountQaThread(rootEl, { job, onQuestionsUpdated }) {
  const id = job.id;
  const transcript = job.transcriptText || '';
  const summary = job.summary || '';

  if (!qnaThreads.has(id)) qnaThreads.set(id, []);
  const thread = qnaThreads.get(id);

  rootEl.innerHTML = '';

  // Suggested questions row
  if (Array.isArray(job.suggestedQuestions) && job.suggestedQuestions.length > 0) {
    const sugWrap = document.createElement('div');
    sugWrap.className = 'qa__suggested';
    const label = document.createElement('div');
    label.className = 'qa__label';
    label.textContent = 'Gợi ý câu hỏi:';
    sugWrap.appendChild(label);
    const row = document.createElement('div');
    row.className = 'qa__suggested-row';
    job.suggestedQuestions.slice(0, 3).forEach((q) => {
      const btn = document.createElement('button');
      btn.className = 'btn qa__suggested-btn';
      btn.textContent = q;
      btn.addEventListener('click', () => ask(q, btn));
      row.appendChild(btn);
    });
    sugWrap.appendChild(row);
    rootEl.appendChild(sugWrap);
  }

  // Thread container
  const threadEl = document.createElement('div');
  threadEl.className = 'qa__thread';
  for (const turn of thread) threadEl.appendChild(renderTurn(turn));
  rootEl.appendChild(threadEl);

  // Input row
  const inputRow = document.createElement('div');
  inputRow.className = 'qa__input-row';
  const ta = document.createElement('textarea');
  ta.className = 'qa__textarea';
  ta.rows = 2;
  ta.placeholder = 'Hỏi thêm về video này...';
  const askBtn = document.createElement('button');
  askBtn.className = 'btn btn--primary';
  askBtn.textContent = 'Hỏi';
  askBtn.addEventListener('click', () => {
    const q = ta.value.trim();
    if (!q) return;
    ta.value = '';
    ask(q, askBtn);
  });
  inputRow.appendChild(ta);
  inputRow.appendChild(askBtn);
  rootEl.appendChild(inputRow);

  async function ask(question, sourceBtn) {
    // Push user turn immediately
    thread.push({ role: 'user', text: question });
    threadEl.appendChild(renderTurn({ role: 'user', text: question }));

    sourceBtn.disabled = true;
    const origLabel = sourceBtn.textContent;
    sourceBtn.textContent = '...';
    try {
      const { answer } = await sc.askQuestion({
        transcript,
        summary,
        question,
        history: thread.slice(0, -1), // don't echo the just-pushed user turn
      });
      thread.push({ role: 'assistant', text: answer });
      threadEl.appendChild(renderTurn({ role: 'assistant', text: answer }));
    } catch (err) {
      thread.push({ role: 'assistant', text: `_(lỗi: ${err.message})_` });
      threadEl.appendChild(renderTurn({ role: 'assistant', text: `_(lỗi: ${err.message})_` }));
    } finally {
      sourceBtn.disabled = false;
      sourceBtn.textContent = origLabel;
    }
  }
}

function renderTurn(turn) {
  const div = document.createElement('div');
  div.className = `qa__turn qa__turn--${turn.role}`;
  if (turn.role === 'assistant') {
    div.innerHTML = renderMarkdown(turn.text);
  } else {
    div.textContent = turn.text;
  }
  return div;
}
```

- [ ] **Step 2: Run tests (must not break)**

```bash
npx jest
```

Expected: PASS.

- [ ] **Step 3: Smoke in browser**

Reuse the running server from Task 10 step 4. In the summary tab, type into "Hỏi thêm", click Hỏi, verify a chat bubble appears with the Gemini answer.

- [ ] **Step 4: Commit**

```bash
git add public/js/components/qaThread.js
git commit -m "feat(qa-thread): ephemeral Q&A + suggested-questions row"
```

---

### Task 12: Add timestamp footer to prompts that lack it

**Files:**
- Modify: `prompts/quick-tldr.md`
- Modify: `prompts/great-books-summarizer.md`

The footer rule text (verbatim):

```
## Timestamp rule
Every claim, bullet, or evidence quote MUST include a timestamp link
`[mm:ss](t:N)` (where N is seconds elapsed in the video) so the web
view can seek the player and the downloaded .md stays portable.
```

- [ ] **Step 1: Append to `prompts/quick-tldr.md`**

Open the file, append the footer text (with a blank line before it).

- [ ] **Step 2: Append to `prompts/great-books-summarizer.md`**

Same.

- [ ] **Step 3: Verify all prompts have it**

```bash
grep -L "## Timestamp rule\|\\[mm:ss\\]" prompts/*.md
```

Expected: empty output.

- [ ] **Step 4: Commit**

```bash
git add prompts/quick-tldr.md prompts/great-books-summarizer.md
git commit -m "feat(prompts): enforce timestamp rule in all summaries"
```

---

### Task 13: CSS for new UI elements

**Files:**
- Modify: `public/css/style.css`

- [ ] **Step 1: Add styles for `.detail__prompt-select`, `.qa__suggested`, `.qa__suggested-row`, `.qa__suggested-btn`, `.qa__thread`, `.qa__turn`, `.qa__turn--user`, `.qa__turn--assistant`, `.qa__input-row`, `.qa__textarea`**

Match the existing visual language (rounded buttons, subtle borders, accent color for primary actions). User-assistant bubble uses a soft tinted background.

- [ ] **Step 2: Smoke in browser** (server already running from Task 11)

- [ ] **Step 3: Commit**

```bash
git add public/css/style.css
git commit -m "feat(css): styles for prompt select + Q&A thread"
```

---

### Task 14: Final verification

- [ ] **Step 1: Run full test suite**

```bash
npx jest
```

Expected: all green.

- [ ] **Step 2: Manual end-to-end smoke**

1. Submit a real YouTube URL.
2. Wait for done.
3. Open Settings → paste API key → save → reload → key still masked.
4. Switch to summary tab → click ✨ Tóm tắt.
5. Verify summary has `[mm:ss](t:N)` links; clicking them seeks the video.
6. Verify 3 suggested-question buttons appear below.
7. Click a suggested question → chat bubble.
8. Type into "Hỏi thêm" → submit → another bubble.
9. Reload page → summary persists; chat thread is empty.
10. Download `.md` → timestamps show as `[mm:ss]` (no `t:` part).

- [ ] **Step 3: Confirm no Gemini calls in backend logs**

```bash
grep -i "gemini" /tmp/server.log 2>/dev/null | head
```

Expected: empty (backend never references Gemini anymore).

- [ ] **Step 4: Commit if any leftover changes**

```bash
git status
git diff --cached --quiet || git add -A && git commit -m "chore: final cleanup"
```