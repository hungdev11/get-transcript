import {
  withTimestampRule,
  getKey,
  setKey,
  clearKey,
  getConfig,
  setConfig,
  summarize,
  generateSuggestedQuestions,
  askQuestion,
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
    setKey('AIza-abc');
    expect(getKey()).toBe('AIza-abc');
  });

  test('clearKey removes the key', () => {
    setKey('AIza-abc');
    clearKey();
    expect(getKey()).toBeNull();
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
    setKey('sk-ant-test');
    expect(getKey('anthropic')).toBe('sk-ant-test');
    expect(getKey('gemini')).toBeNull();
    expect(JSON.parse(global.localStorage.getItem('llmKeys'))).toEqual({ anthropic: 'sk-ant-test' });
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
      _data: { llmKeys: JSON.stringify({ gemini: 'AIza-test' }) },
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
