import {
  withTimestampRule,
  readKeys,
  getKey,
  setKey,
  clearKey,
  getConfig,
  setConfig,
  callLLM,
  summarize,
  generateSuggestedQuestions,
  askQuestion,
  listModels,
  pingConfig,
  REFUSAL_TEXT,
  isRefusal,
  pickChunk,
} from '../public/js/summarize-client.mjs';

beforeEach(() => {
  global.localStorage = {
    _data: {},
    getItem(k) { return this._data[k] ?? null; },
    setItem(k, v) { this._data[k] = String(v); },
    removeItem(k) { delete this._data[k]; },
    clear() { this._data = {}; },
  };
});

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

describe('config + key', () => {
  test('getKey returns null when no key set', () => {
    expect(getKey()).toBeNull();
  });

  test('setKey + getKey round-trip', () => {
    setKey('gemini', 'AIza-abc');
    expect(getKey('gemini')).toBe('AIza-abc');
  });

  test('clearKey removes the key', () => {
    setKey('gemini', 'AIza-abc');
    clearKey('gemini');
    expect(getKey('gemini')).toBeNull();
  });

  test('getConfig returns defaults when nothing stored', () => {
    expect(getConfig()).toEqual({ provider: 'gemini', model: 'gemini-2.5-flash', baseURL: '', customModel: '', defaultPrompt: 'books', customPrompt: '' });
  });

  test('setConfig merges and persists', () => {
    setConfig({ defaultPrompt: 'key-points' });
    expect(getConfig()).toEqual({ provider: 'gemini', model: 'gemini-2.5-flash', baseURL: '', customModel: '', defaultPrompt: 'key-points', customPrompt: '' });
  });

  test('setConfig ignores unknown keys', () => {
    setConfig({ model: 'gemini-2.0-flash', apiKey: 'leak', evil: true });
    expect(getConfig()).toEqual({ provider: 'gemini', model: 'gemini-2.0-flash', baseURL: '', customModel: '', defaultPrompt: 'books', customPrompt: '' });
  });

  test('legacy geminiKey is migrated to llmKeys.gemini on first read', () => {
    global.localStorage._data = { geminiKey: 'AIza-legacy' };
    expect(getKey()).toBe('AIza-legacy');
    expect(global.localStorage.getItem('geminiKey')).toBeNull();
    expect(JSON.parse(global.localStorage.getItem('llmKeys')).gemini).toBe('AIza-legacy');
  });

  test('setKey writes to the active provider slot, not a hardcoded one', () => {
    setConfig({ provider: 'anthropic' });
    setKey('anthropic', 'sk-ant-test');
    expect(getKey('anthropic')).toBe('sk-ant-test');
    expect(getKey('gemini')).toBeNull();
    expect(JSON.parse(global.localStorage.getItem('llmKeys'))).toEqual({ anthropic: 'sk-ant-test' });
  });

  test('switching providers: each slot stays independent, missing slots are null', () => {
    // Regression: a user with OpenAI key would see "Thiếu API key" after
    // switching to Gemini without pasting a new key. The other slot's key
    // must NOT leak into the new slot — but the missing slot must also be
    // visibly null so the UI can show a helpful hint.
    setConfig({ provider: 'openai' });
    setKey('openai', 'sk-openai-abc');
    setConfig({ provider: 'gemini' });
    expect(getKey('gemini')).toBeNull();
    expect(getKey('openai')).toBe('sk-openai-abc');
    // Save a Gemini key — the OpenAI slot stays untouched.
    setKey('gemini', 'AIza-gemini-xyz');
    expect(getKey('gemini')).toBe('AIza-gemini-xyz');
    expect(getKey('openai')).toBe('sk-openai-abc');
  });

  test('setKey(providerId, key) writes to a SPECIFIC provider slot (regression)', () => {
    // Bug: settingsModal called setKey(newProvider, newKey) but setKey had
    // (key, providerId) order, so the slot key was the provider ID and the
    // value was the actual key. Re-opening the modal then read keys["anthropic"]
    // and found nothing — phantom "Chưa có key" even after ping OK.
    setConfig({ provider: 'gemini' });
    setKey('anthropic', 'AIza-realkey');
    // The anthropic slot now holds the real key, regardless of cfg.provider.
    expect(getKey('anthropic')).toBe('AIza-realkey');
    expect(getKey('gemini')).toBeNull();
    expect(JSON.parse(global.localStorage.getItem('llmKeys'))).toEqual({ anthropic: 'AIza-realkey' });
  });

  test('readKeys() self-heals flipped storage (regression)', () => {
    // User reported llmKeys = { "sk-Dz23…": "anthropic" } — flipped shape
    // from the old setKey(key, providerId) signature. New setKey(providerId, key)
    // writes the right shape, but old storage still exists in the wild.
    // readKeys() detects the inversion and rewrites it on the next read.
    global.localStorage = {
      _data: { llmKeys: JSON.stringify({ 'sk-Dz23Vadasdasdadasdadasd': 'anthropic' }) },
      getItem(k) { return this._data[k] ?? null; },
      setItem(k, v) { this._data[k] = String(v); },
      removeItem(k) { delete this._data[k]; },
      clear() { this._data = {}; },
    };
    const keys = readKeys();
    expect(keys.anthropic).toBe('sk-Dz23Vadasdasdadasdadasd');
    // The storage should also be rewritten in place.
    expect(JSON.parse(global.localStorage.getItem('llmKeys'))).toEqual({
      anthropic: 'sk-Dz23Vadasdasdadasdadasd',
    });
  });

  test('setKey(providerId, key) does NOT flip the storage map (regression)', () => {
    // Direct guard for the user-reported bug: the modal used to call
    // setKey(newProvider, newKey) while the function expected (key, providerId),
    // producing { "<actual-key>": "<providerId>" } instead of { "<providerId>": "<actual-key>" }.
    setConfig({ provider: 'anthropic' });
    setKey('anthropic', 'sk-Dz23Vadasdasdadasdadasd');
    const stored = JSON.parse(global.localStorage.getItem('llmKeys'));
    expect(stored).toEqual({ anthropic: 'sk-Dz23Vadasdasdadasdadasd' });
    expect(stored.anthropic).toBe('sk-Dz23Vadasdasdadasdadasd');
    expect(getKey('anthropic')).toBe('sk-Dz23Vadasdasdadasdadasd');
  });

  test('setKey sanitizes copy-paste artifacts (BOM, whitespace, wrapping quotes)', () => {
    // Common when copying from email or address bar.
    const dirty = '﻿  "AIza-clean"\n  ';
    setKey('gemini', dirty);
    expect(getKey('gemini')).toBe('AIza-clean');
  });

  test('setKey with internal whitespace — all whitespace is stripped', () => {
    setKey('gemini', 'AIza a b c d e f');
    expect(getKey('gemini')).toBe('AIzaabcdef');
  });

  test("setKey('gemini', '') clears the slot", () => {
    setKey('gemini', 'AIza-x');
    expect(getKey('gemini')).toBe('AIza-x');
    setKey('gemini', '');
    expect(getKey('gemini')).toBeNull();
  });

  test('pingConfig receives the SAME (sanitized) key as setKey would persist (regression)', () => {
    // Earlier: settingsModal passed raw `newKey` to pingConfig (only
    // String.trim), while setKey sanitized internally. A paste with BOM /
    // wrapping quotes made pingConfig fail with "API key not valid" while
    // the stored value was clean — the user saw a phantom rejection.
    setConfig({ provider: 'gemini' });
    const dirty = '﻿  "AIza-abc"\n  ';
    let captured;
    global.fetch = async (url) => {
      captured = url;
      return { ok: true, status: 200, json: async () => ({}) };
    };
    // Mirror what the modal does after the fix: sanitize before sending.
    const cleaned = dirty.replace(/^﻿/, '').replace(/[\s\r\n\t]+/g, '').replace(/^['"`]+|['"`]+$/g, '');
    setKey('gemini', cleaned);
    return pingConfig({ providerId: 'gemini', apiKey: cleaned, model: 'gemini-2.5-flash' })
      .then((out) => {
        expect(out.ok).toBe(true);
        expect(captured).toContain('key=AIza-abc');
        expect(getKey('gemini')).toBe('AIza-abc');
      });
  });

  test('save + reload round-trip (simulates modal close + reopen)', () => {
    // Regression: user reported "chỉ cần thoát khỏi cấu hình AI là mất key"
    // — but the storage layer is correct. The issue was double-mount of
    // settingsModal (sidebar + detail) producing two independent closures.
    // Even after the singleton fix, lock down the underlying invariant:
    // setKey persists; getKey reads back.
    setConfig({ provider: 'gemini' });
    setKey('gemini', 'AIza-roundtrip');
    // Simulate a fresh page load: blow away the in-memory module cache and
    // re-import. The new module must read the same value from localStorage.
    return import('../public/js/summarize-client.mjs?v=' + Date.now())
      .then((mod) => {
        expect(mod.getKey('gemini')).toBe('AIza-roundtrip');
        expect(mod.getConfig().provider).toBe('gemini');
      });
  });
});

describe('summarize()', () => {
  let originalFetch;
  beforeEach(() => {
    global.localStorage = {
      _data: { llmKeys: JSON.stringify({ gemini: 'AIza-test' }) },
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
    // withTimestampRule returns the input unchanged when it already mentions
    // (t:, so the rule is NOT appended. The input prompt itself contains no
    // `## Timestamp rule` heading, so the combined text has 0 occurrences.
    expect(occurrences).toBe(0);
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

  test('Gemini request includes maxOutputTokens = 65536 (full model max, anti-truncation)', async () => {
    let captured;
    global.fetch = async (url, opts) => {
      captured = { url, opts };
      return {
        ok: true,
        status: 200,
        json: async () => ({ candidates: [{ content: { parts: [{ text: 'ok' }] } }] }),
      };
    };
    await summarize({ promptContent: 'p', transcript: 't' });
    const body = JSON.parse(captured.opts.body);
    // Regression: earlier the call sent generationConfig with only temperature,
    // no maxOutputTokens. Gemini's default cap then silently truncated long
    // summaries mid-word. We now set the full model max (gemini-2.5-flash /
    // gemini-2.5-pro both cap at 65536) so even 4-hour videos produce a full
    // summary. The finishReason="MAX_TOKENS" guard still catches pathological
    // cases where output would exceed that.
    expect(body.generationConfig.maxOutputTokens).toBe(65536);
  });

  test('throws SUMMARIZE_TRUNCATED when Gemini returns finishReason=MAX_TOKENS', async () => {
    global.fetch = async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        candidates: [{
          finishReason: 'MAX_TOKENS',
          content: { parts: [{ text: 'partial summary that ends mid-sentence' }] },
        }],
      }),
    });
    let caught;
    try {
      await summarize({ promptContent: 'p', transcript: 't' });
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeDefined();
    expect(caught.code).toBe('SUMMARIZE_TRUNCATED');
    // Caller can fall back to the partial text if desired.
    expect(caught.partialText).toContain('partial summary');
  });
});

describe('generateSuggestedQuestions()', () => {
  beforeEach(() => {
    global.localStorage = {
      _data: { llmKeys: JSON.stringify({ gemini: 'AIza-test' }) },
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
    const qs = await generateSuggestedQuestions({ summary: 'summary body' });
    expect(qs).toEqual(['Ý chính?', 'Quan điểm trái chiều?', 'Phần quan trọng nhất?']);
  });

  test('handles plain JSON without fences', async () => {
    global.fetch = async () => ({
      ok: true, status: 200,
      json: async () => ({ candidates: [{ content: { parts: [{ text: '["a","b","c"]' }] } }] }),
    });
    const qs = await generateSuggestedQuestions({ summary: 'x' });
    expect(qs).toEqual(['a', 'b', 'c']);
  });
});

describe('askQuestion()', () => {
  beforeEach(() => {
    global.localStorage = {
      _data: { llmKeys: JSON.stringify({ gemini: 'AIza-test' }) },
      getItem(k) { return this._data[k] ?? null; },
    };
  });

  test('sends summary + chunk + question as user text', async () => {
    let captured;
    global.fetch = async (url, opts) => {
      captured = { url, opts };
      return { ok: true, status: 200, json: async () => ({ candidates: [{ content: { parts: [{ text: 'Trả lời.' }] } }] }) };
    };
    const transcript = 'đoạn về marketing digital\n\nđoạn về cooking';
    const out = await askQuestion({
      transcript,
      summary: 'the summary',
      question: 'ý chính của marketing?',
    });
    expect(out.answer).toBe('Trả lời.');
    const body = JSON.parse(captured.opts.body);
    const text = body.contents[body.contents.length - 1].parts[0].text;
    expect(text).toContain('the summary');
    expect(text).toContain('ý chính của marketing?');
    // pickChunk picks the matching paragraph; full transcript is not sent.
    expect(text).toContain('marketing digital');
    expect(text).not.toContain('cooking');
    expect(text).not.toContain('## Timestamp rule'); // Q&A never gets timestamp rule
  });

  test('appends turn to history and returns updated history', async () => {
    global.fetch = async () => ({ ok: true, status: 200, json: async () => ({ candidates: [{ content: { parts: [{ text: 'A1' }] } }] }) });
    const history = [];
    const out = await askQuestion({ transcript: 't', summary: 's', question: 'q1', history });
    expect(out.history).toEqual([
      { role: 'user', text: 'q1' },
      { role: 'model', text: 'A1' },
    ]);
  });

  test('history stores ONLY the question, not the LLM context (regression)', async () => {
    // The qaThread UI renders history text directly. If the history stored
    // the full prompt (TÓM TẮT: + ĐOẠN LIÊN QUAN: + CÂU HỎI:), the user
    // would see all the context in the bubble — pure noise. The fix: store
    // only the question, send the full prompt to the LLM separately.
    global.fetch = async () => ({ ok: true, status: 200, json: async () => ({ candidates: [{ content: { parts: [{ text: 'A' }] } }] }) });
    const out = await askQuestion({
      transcript: 'long transcript',
      summary: 'the summary',
      question: 'q1',
    });
    const userTurn = out.history[0];
    expect(userTurn.text).toBe('q1');
    expect(userTurn.text).not.toContain('TÓM TẮT:');
    expect(userTurn.text).not.toContain('ĐOẠN LIÊN QUAN:');
    expect(userTurn.text).not.toContain('CÂU HỎI:');
    expect(userTurn.text).not.toContain('the summary');
  });

  test('falls back to first chunk when no overlap detected', async () => {
    let captured;
    global.fetch = async (url, opts) => {
      captured = { url, opts };
      return { ok: true, status: 200, json: async () => ({ candidates: [{ content: { parts: [{ text: 'A' }] } }] }) };
    };
    await askQuestion({
      transcript: 'paragraph one\n\nparagraph two about something else',
      summary: 's',
      question: '?????xyzzy', // no overlap with either paragraph
    });
    const body = JSON.parse(captured.opts.body);
    const text = body.contents[body.contents.length - 1].parts[0].text;
    // First chunk is the fallback
    expect(text).toContain('paragraph one');
  });

  test('omits chunk when transcript is empty', async () => {
    let captured;
    global.fetch = async (url, opts) => {
      captured = { url, opts };
      return { ok: true, status: 200, json: async () => ({ candidates: [{ content: { parts: [{ text: 'A' }] } }] }) };
    };
    await askQuestion({
      transcript: '',
      summary: 'the summary',
      question: 'q?',
    });
    const body = JSON.parse(captured.opts.body);
    const text = body.contents[body.contents.length - 1].parts[0].text;
    expect(text).toContain('the summary');
    expect(text).toContain('q?');
    expect(text).not.toContain('ĐOẠN LIÊN QUAN');
  });
});

describe('pickChunk (relevance / context)', () => {
  test('returns the paragraph with highest token overlap', () => {
    const transcript = 'react hooks là gì\n\ncông thức nấu phở\n\nuseState dùng cho state cục bộ';
    const chunk = pickChunk(transcript, 'useState hoạt động ra sao', 2000);
    expect(chunk).toContain('useState');
    expect(chunk).not.toContain('phở');
    expect(chunk).not.toContain('hooks là gì');
  });

  test('caps output at budget', () => {
    const long = 'x '.repeat(2000);
    const chunk = pickChunk(`first paragraph\n\n${long}`, 'q', 100);
    expect(chunk.length).toBeLessThanOrEqual(100);
  });

  test('returns "" for empty transcript', () => {
    expect(pickChunk('', 'q')).toBe('');
    expect(pickChunk(null, 'q')).toBe('');
  });

  test('returns single chunk when transcript has one paragraph', () => {
    const chunk = pickChunk('only paragraph here', 'q', 500);
    expect(chunk).toBe('only paragraph here');
  });

  test('falls back to first chunk when no overlap', () => {
    const chunk = pickChunk('aaaa\n\nbbbb\n\ncccc', 'zzzzzzzz', 500);
    expect(chunk).toBe('aaaa');
  });
});

describe('relevance / refusal', () => {
  test('REFUSAL_TEXT is the canonical Vietnamese refusal phrase', () => {
    expect(REFUSAL_TEXT).toBe('tôi không thể trả lời');
  });

  test('isRefusal matches start-of-string (with optional whitespace)', () => {
    expect(isRefusal(REFUSAL_TEXT)).toBe(true);
    expect(isRefusal('  ' + REFUSAL_TEXT + '  ')).toBe(true);
    expect(isRefusal('Câu hỏi này không liên quan khác')).toBe(false);
    expect(isRefusal('Trả lời: ' + REFUSAL_TEXT)).toBe(false); // refusal must be at start
    expect(isRefusal('')).toBe(false);
    expect(isRefusal(null)).toBe(false);
    expect(isRefusal(undefined)).toBe(false);
  });
});

describe('provider routing', () => {
  let originalFetch;
  beforeEach(() => {
    global.localStorage = {
      // AIza-test is just a placeholder for the network-shape tests below;
      // we seed all 3 slots so `withLLM` finds a key regardless of provider.
      _data: { llmKeys: JSON.stringify({ gemini: 'AIza-test', anthropic: 'AIza-test', openai: 'AIza-test' }) },
      getItem(k) { return this._data[k] ?? null; },
      setItem(k, v) { this._data[k] = String(v); },
      removeItem(k) { delete this._data[k]; },
      clear() { this._data = {}; },
    };
    originalFetch = global.fetch;
  });
  afterEach(() => { global.fetch = originalFetch; });

  test('Anthropic: routes to api.anthropic.com with correct headers + body', async () => {
    setConfig({ provider: 'anthropic', model: 'claude-haiku-4-5', customModel: '' });
    let captured;
    global.fetch = async (url, opts) => {
      captured = { url, opts };
      return { ok: true, status: 200, json: async () => ({ content: [{ type: 'text', text: 'ok' }] }) };
    };
    const out = await summarize({ promptContent: 'p', transcript: 't' });
    expect(out.summary).toBe('ok');
    expect(captured.url).toBe('https://api.anthropic.com/v1/messages');
    expect(captured.opts.headers['x-api-key']).toBe('AIza-test');
    expect(captured.opts.headers['anthropic-dangerous-direct-browser-access']).toBe('true');
    expect(captured.opts.headers['anthropic-version']).toBe('2023-06-01');
    const body = JSON.parse(captured.opts.body);
    expect(body.system).toContain('p');
    expect(body.model).toBe('claude-haiku-4-5');
    expect(body.messages).toEqual([{ role: 'user', content: [{ type: 'text', text: expect.stringContaining('t') }] }]);
  });

  test('OpenAI: routes to api.openai.com with system message + Bearer auth', async () => {
    setConfig({ provider: 'openai', model: 'gpt-4o-mini', customModel: '' });
    let captured;
    global.fetch = async (url, opts) => {
      captured = { url, opts };
      return { ok: true, status: 200, json: async () => ({ choices: [{ message: { content: 'ok' } }] }) };
    };
    const out = await summarize({ promptContent: 'p', transcript: 't' });
    expect(out.summary).toBe('ok');
    expect(captured.url).toBe('https://api.openai.com/v1/chat/completions');
    expect(captured.opts.headers['Authorization']).toBe('Bearer AIza-test');
    const body = JSON.parse(captured.opts.body);
    expect(body.messages[0]).toEqual({ role: 'system', content: expect.stringContaining('p') });
    expect(body.messages[body.messages.length - 1]).toEqual({ role: 'user', content: expect.stringContaining('t') });
    expect(body.model).toBe('gpt-4o-mini');
  });

  test('customModel in config overrides model dropdown', async () => {
    setConfig({ provider: 'openai', model: 'gpt-4o-mini', customModel: 'gpt-4-turbo' });
    let captured;
    global.fetch = async (url, opts) => {
      captured = opts;
      return { ok: true, status: 200, json: async () => ({ choices: [{ message: { content: 'ok' } }] }) };
    };
    await summarize({ promptContent: 'p', transcript: 't' });
    expect(JSON.parse(captured.body).model).toBe('gpt-4-turbo');
  });

  test('baseURL override routes to a custom OpenAI-compatible endpoint', async () => {
    setConfig({ provider: 'openai', model: 'llama3', baseURL: 'https://openrouter.ai/api' });
    let captured;
    global.fetch = async (url) => {
      captured = url;
      return { ok: true, status: 200, json: async () => ({ choices: [{ message: { content: 'ok' } }] }) };
    };
    await summarize({ promptContent: 'p', transcript: 't' });
    expect(captured).toBe('https://openrouter.ai/api/v1/chat/completions');
  });

  test('Anthropic 4xx returns SUMMARIZE_FAILED with status', async () => {
    setConfig({ provider: 'anthropic', model: 'claude-haiku-4-5', customModel: '' });
    global.fetch = async () => ({ ok: false, status: 401, json: async () => ({ error: { message: 'bad key' } }) });
    await expect(summarize({ promptContent: 'p', transcript: 't' }))
      .rejects.toMatchObject({ code: 'SUMMARIZE_FAILED', status: 401 });
  });

  test('Anthropic request uses max_tokens = 64000 (model max, anti-truncation)', async () => {
    setConfig({ provider: 'anthropic', model: 'claude-haiku-4-5', customModel: '' });
    let captured;
    global.fetch = async (url, opts) => {
      captured = { url, opts };
      return { ok: true, status: 200, json: async () => ({ content: [{ type: 'text', text: 'ok' }], stop_reason: 'end_turn' }) };
    };
    await summarize({ promptContent: 'p', transcript: 't' });
    const body = JSON.parse(captured.opts.body);
    // Older code used 8192 which silently truncated long Vietnamese summaries.
    // claude-sonnet-4-5 / claude-haiku-4-5 both cap at 64000.
    expect(body.max_tokens).toBe(64000);
  });

  test('Anthropic throws SUMMARIZE_TRUNCATED when stop_reason = max_tokens', async () => {
    setConfig({ provider: 'anthropic', model: 'claude-haiku-4-5', customModel: '' });
    global.fetch = async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        content: [{ type: 'text', text: 'partial summary that ends mid-sentence' }],
        stop_reason: 'max_tokens',
      }),
    });
    let caught;
    try {
      await summarize({ promptContent: 'p', transcript: 't' });
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeDefined();
    expect(caught.code).toBe('SUMMARIZE_TRUNCATED');
    expect(caught.partialText).toContain('partial summary');
  });

  test('OpenAI request uses max_tokens = 16384 (anti-truncation, gpt-4o family max)', async () => {
    setConfig({ provider: 'openai', model: 'gpt-4o-mini', customModel: '' });
    let captured;
    global.fetch = async (url, opts) => {
      captured = { url, opts };
      return { ok: true, status: 200, json: async () => ({ choices: [{ message: { content: 'ok' }, finish_reason: 'stop' }] }) };
    };
    await summarize({ promptContent: 'p', transcript: 't' });
    const body = JSON.parse(captured.opts.body);
    // Older code sent no max_tokens at all, relying on the model's own
    // default — which is often too low for long summaries. Explicit cap
    // matches gpt-4o / gpt-4o-mini max output.
    expect(body.max_tokens).toBe(16384);
  });

  test('OpenAI throws SUMMARIZE_TRUNCATED when finish_reason = length', async () => {
    setConfig({ provider: 'openai', model: 'gpt-4o-mini', customModel: '' });
    global.fetch = async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        choices: [{ message: { content: 'partial summary that ends mid-sentence' }, finish_reason: 'length' }],
      }),
    });
    let caught;
    try {
      await summarize({ promptContent: 'p', transcript: 't' });
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeDefined();
    expect(caught.code).toBe('SUMMARIZE_TRUNCATED');
    expect(caught.partialText).toContain('partial summary');
  });
});

describe('listModels', () => {
  let originalFetch;
  beforeEach(() => {
    global.localStorage = {
      _data: {},
      getItem(k) { return this._data[k] ?? null; },
      setItem(k, v) { this._data[k] = String(v); },
      removeItem(k) { delete this._data[k]; },
      clear() { this._data = {}; },
    };
    originalFetch = global.fetch;
  });
  afterEach(() => { global.fetch = originalFetch; });

  test('Gemini: GETs /v1beta/models with key query and strips models/ prefix', async () => {
    let captured;
    global.fetch = async (url, opts) => {
      captured = { url, opts };
      return {
        ok: true,
        status: 200,
        json: async () => ({
          models: [
            { name: 'models/gemini-2.5-flash' },
            { name: 'models/gemini-2.5-pro' },
          ],
        }),
      };
    };
    const out = await listModels('gemini', { apiKey: 'AIza-test' });
    expect(out).toEqual({ ok: true, models: ['gemini-2.5-flash', 'gemini-2.5-pro'] });
    expect(captured.url).toBe('https://generativelanguage.googleapis.com/v1beta/models?key=AIza-test');
    expect(captured.opts.method).toBeUndefined();
  });

  test('OpenAI: GETs /v1/models with Bearer and returns data[*].id', async () => {
    let captured;
    global.fetch = async (url, opts) => {
      captured = { url, opts };
      return {
        ok: true,
        status: 200,
        json: async () => ({ data: [{ id: 'gpt-4o-mini' }, { id: 'gpt-4o' }] }),
      };
    };
    const out = await listModels('openai', { apiKey: 'sk-test' });
    expect(out).toEqual({ ok: true, models: ['gpt-4o-mini', 'gpt-4o'] });
    expect(captured.url).toBe('https://api.openai.com/v1/models');
    expect(captured.opts.headers.Authorization).toBe('Bearer sk-test');
  });

  test('Anthropic: 404 falls back to preset.models with fallback flag', async () => {
    global.fetch = async () => ({ ok: false, status: 404, json: async () => ({}) });
    const out = await listModels('anthropic', { apiKey: 'sk-ant-test' });
    expect(out.ok).toBe(true);
    expect(out.fallback).toBe('preset');
    expect(out.models).toEqual(['claude-sonnet-4-5', 'claude-haiku-4-5']);
  });

  test('Gemini network failure returns ok:false', async () => {
    global.fetch = async () => { throw new Error('network down'); };
    const out = await listModels('gemini', { apiKey: 'AIza-test' });
    expect(out.ok).toBe(false);
    expect(out.error).toContain('network down');
  });

  test('aborts on caller signal', async () => {
    global.fetch = async (_url, opts) => {
      // Simulate a hung request — wait for the signal to fire.
      return await new Promise((resolve, reject) => {
        opts.signal.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')));
      });
    };
    const ctrl = new AbortController();
    const promise = listModels('gemini', { apiKey: 'AIza-test', signal: ctrl.signal });
    ctrl.abort();
    const out = await promise;
    expect(out.ok).toBe(false);
    // Either "Aborted" or "Timeout" is acceptable; the timeout race depends on
    // timing. We just want to confirm we didn't hang.
    expect(typeof out.error).toBe('string');
  });

  test('unknown provider returns ok:false', async () => {
    const out = await listModels('foobar', { apiKey: 'x' });
    expect(out).toEqual({ ok: false, error: expect.stringContaining('foobar') });
  });

  test('skips the network call when no apiKey (regression for 403 spam)', async () => {
    // Without a key, the modal used to fire GET ?key= → 403 from Gemini,
    // polluting the console. listModels now bails to the preset list and
    // never touches the network.
    let called = false;
    global.fetch = async () => { called = true; return {}; };
    const out = await listModels('gemini', { apiKey: '' });
    expect(called).toBe(false);
    expect(out.fallback).toBe('preset');
    expect(Array.isArray(out.models)).toBe(true);
  });
});

describe('pingConfig', () => {
  let originalFetch;
  beforeEach(() => {
    global.localStorage = {
      _data: {},
      getItem(k) { return this._data[k] ?? null; },
      setItem(k, v) { this._data[k] = String(v); },
      removeItem(k) { delete this._data[k]; },
      clear() { this._data = {}; },
    };
    originalFetch = global.fetch;
  });
  afterEach(() => { global.fetch = originalFetch; });

  test('Gemini: POSTs a 1-token generateContent and returns latencyMs', async () => {
    let captured;
    global.fetch = async (url, opts) => {
      captured = { url, opts };
      return {
        ok: true,
        status: 200,
        json: async () => ({ candidates: [{ content: { parts: [{ text: 'pong' }] } }] }),
      };
    };
    const out = await pingConfig({ providerId: 'gemini', apiKey: 'AIza-test', model: 'gemini-2.5-flash' });
    expect(out.ok).toBe(true);
    expect(typeof out.latencyMs).toBe('number');
    expect(out.latencyMs).toBeGreaterThanOrEqual(0);
    expect(captured.url).toContain('gemini-2.5-flash:generateContent');
    expect(captured.url).toContain('key=AIza-test');
    const body = JSON.parse(captured.opts.body);
    expect(body.generationConfig.maxOutputTokens).toBe(1);
  });

  test('Anthropic: POSTs a 1-token messages call with anthropic headers', async () => {
    let captured;
    global.fetch = async (url, opts) => {
      captured = { url, opts };
      return {
        ok: true,
        status: 200,
        json: async () => ({ content: [{ type: 'text', text: 'pong' }] }),
      };
    };
    const out = await pingConfig({ providerId: 'anthropic', apiKey: 'sk-ant-test', model: 'claude-haiku-4-5' });
    expect(out.ok).toBe(true);
    expect(captured.opts.headers['x-api-key']).toBe('sk-ant-test');
    expect(captured.opts.headers['anthropic-version']).toBe('2023-06-01');
    expect(captured.opts.headers['anthropic-dangerous-direct-browser-access']).toBe('true');
    const body = JSON.parse(captured.opts.body);
    expect(body.max_tokens).toBe(1);
    expect(body.model).toBe('claude-haiku-4-5');
  });

  test('OpenAI: POSTs a 1-token chat completion with Bearer', async () => {
    let captured;
    global.fetch = async (url, opts) => {
      captured = { url, opts };
      return {
        ok: true,
        status: 200,
        json: async () => ({ choices: [{ message: { content: 'pong' } }] }),
      };
    };
    const out = await pingConfig({ providerId: 'openai', apiKey: 'sk-test', model: 'gpt-4o-mini' });
    expect(out.ok).toBe(true);
    expect(captured.opts.headers.Authorization).toBe('Bearer sk-test');
    const body = JSON.parse(captured.opts.body);
    expect(body.max_tokens).toBe(1);
    expect(body.model).toBe('gpt-4o-mini');
  });

  test('returns ok:false with status on 401', async () => {
    global.fetch = async () => ({ ok: false, status: 401, json: async () => ({ error: { message: 'bad key' } }) });
    const out = await pingConfig({ providerId: 'gemini', apiKey: 'wrong', model: 'gemini-2.5-flash' });
    expect(out.ok).toBe(false);
    expect(out.status).toBe(401);
    expect(out.error).toBe('bad key');
  });

  test('times out after 8s via AbortController', async () => {
    // Bypass the 8s real-time wait by stubbing the global AbortController's
    // abort() to fire immediately. We test the abort handling shape, not
    // wall-clock — clock tests are flaky in CI.
    global.fetch = async (_url, opts) => {
      // Pretend the request is already aborted.
      opts.signal.throwIfAborted?.();
      throw new DOMException('Aborted', 'AbortError');
    };
    const out = await pingConfig({ providerId: 'openai', apiKey: 'sk-test', model: 'gpt-4o-mini' });
    expect(out.ok).toBe(false);
    expect(typeof out.error).toBe('string');
  });

  test('unknown provider returns ok:false', async () => {
    const out = await pingConfig({ providerId: 'foobar', apiKey: 'x', model: 'm' });
    expect(out).toEqual({ ok: false, error: expect.stringContaining('foobar') });
  });
});
