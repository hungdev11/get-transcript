const {
  withTimestampRule,
  getKey,
  setKey,
  clearKey,
  getConfig,
  setConfig,
  summarize,
} = require('../public/js/summarize-client');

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
