const {
  withTimestampRule,
  getKey,
  setKey,
  clearKey,
  getConfig,
  setConfig,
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
