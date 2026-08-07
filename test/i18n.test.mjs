import { jest, describe, test, expect, beforeEach } from '@jest/globals';

// Minimal fake DOM per test (jest env is "node", not jsdom).
function installFakeDom() {
  const attrs = {};
  const documentElement = {
    setAttribute(name, value) { attrs[name] = String(value); },
    getAttribute(name) { return Object.prototype.hasOwnProperty.call(attrs, name) ? attrs[name] : null; },
    removeAttribute(name) { delete attrs[name]; },
    hasAttribute(name) { return Object.prototype.hasOwnProperty.call(attrs, name); },
    get lang() { return attrs.lang; },
    set lang(v) { attrs.lang = String(v); },
    querySelectorAll() { return []; },
    querySelector() { return null; },
  };
  const body = {
    innerHTML: '',
    querySelectorAll() { return []; },
  };
  const documentListeners = {};
  const document = {
    documentElement,
    body,
    addEventListener(type, fn) {
      (documentListeners[type] || (documentListeners[type] = [])).push(fn);
    },
    dispatchEvent(evt) {
      const list = documentListeners[evt.type] || [];
      for (const fn of list) fn(evt);
    },
    querySelectorAll() { return []; },
    createElement(tag) {
      return {
        tagName: String(tag).toUpperCase(),
        children: [],
        attrs: {},
        textContent: '',
        setAttribute(name, value) { this.attrs[name] = String(value); },
        getAttribute(name) { return Object.prototype.hasOwnProperty.call(this.attrs, name) ? this.attrs[name] : null; },
        appendChild(child) { this.children.push(child); return child; },
      };
    },
  };
  const storage = {
    _data: {},
    getItem(k) { return Object.prototype.hasOwnProperty.call(this._data, k) ? this._data[k] : null; },
    setItem(k, v) { this._data[k] = String(v); },
    removeItem(k) { delete this._data[k]; },
    clear() { this._data = {}; },
  };
  globalThis.document = document;
  globalThis.localStorage = storage;
  globalThis.CustomEvent = class CustomEvent {
    constructor(type, init = {}) {
      this.type = type;
      this.detail = init.detail;
    }
  };
}

const fakeMessages = {
  app: { title: 'YouTube Transcript', poweredBy: 'Powered By Claude' },
  common: {
    placeholder: 'Placeholder',
    help: 'Help tooltip',
  },
  detail: {
    error: { head: '❌ Lỗi: {msg}' },
    progress: { spinnerAlt: '�ang xử lý' },
  },
};

describe('i18n.mjs', () => {
  beforeEach(async () => {
    jest.resetModules();
    installFakeDom();
    global.fetch = async (url) => {
      if (typeof url === 'string' && url.includes('/js/locales/vi.json')) {
        return { ok: true, status: 200, json: async () => fakeMessages };
      }
      return { ok: false, status: 404, json: async () => ({}) };
    };
    const { setLocale } = await import('../public/js/i18n.mjs');
    await setLocale('vi');
  });

  test('t returns the string for a known key', async () => {
    const { t } = await import('../public/js/i18n.mjs');
    expect(t('app.title')).toBeTruthy();
    expect(typeof t('app.title')).toBe('string');
  });

  test('t interpolates {vars}', async () => {
    const { t } = await import('../public/js/i18n.mjs');
    const out = t('detail.error.head', { msg: 'foo' });
    expect(out).toContain('foo');
  });

  test('t returns the key itself when missing (no crash)', async () => {
    const { t } = await import('../public/js/i18n.mjs');
    expect(t('nonexistent.key')).toBe('nonexistent.key');
  });

  test('applyTranslations walks [data-i18n] and sets textContent', async () => {
    const { applyTranslations, t } = await import('../public/js/i18n.mjs');
    const div = { textContent: '', setAttribute() {}, getAttribute: () => 'app.title', hasAttribute: () => true };
    const body = { querySelectorAll: () => [div] };
    applyTranslations(body);
    expect(div.textContent).toBe(t('app.title'));
  });

  test('applyTranslations walks [data-i18n-placeholder] and sets placeholder', async () => {
    const { applyTranslations, t } = await import('../public/js/i18n.mjs');
    const input = { setAttribute() {}, getAttribute: () => 'common.placeholder', hasAttribute: () => false };
    let capturedPlaceholder = null;
    input.setAttribute = (name, value) => { if (name === 'placeholder') capturedPlaceholder = value; };
    const body = { querySelectorAll: (sel) => sel === '[data-i18n-placeholder]' ? [input] : [] };
    applyTranslations(body);
    expect(capturedPlaceholder).toBe(t('common.placeholder'));
  });

  test('applyTranslations walks [data-i18n-title] and sets title', async () => {
    const { applyTranslations, t } = await import('../public/js/i18n.mjs');
    const btn = { setAttribute() {}, getAttribute: () => 'common.help', hasAttribute: () => false };
    let capturedTitle = null;
    btn.setAttribute = (name, value) => { if (name === 'title') capturedTitle = value; };
    const body = { querySelectorAll: (sel) => sel === '[data-i18n-title]' ? [btn] : [] };
    applyTranslations(body);
    expect(capturedTitle).toBe(t('common.help'));
  });

  test('setLocale fires localechange event', async () => {
    const { setLocale } = await import('../public/js/i18n.mjs');
    const listener = jest.fn();
    document.addEventListener('localechange', listener);
    await setLocale('vi');
    expect(listener).toHaveBeenCalledWith(expect.objectContaining({ detail: { locale: 'vi' } }));
  });

  test('getLocale returns current locale', async () => {
    const { getLocale } = await import('../public/js/i18n.mjs');
    expect(getLocale()).toBe('vi');
  });

  test('applyTranslations updates <html lang>', async () => {
    const { applyTranslations } = await import('../public/js/i18n.mjs');
    document.documentElement.lang = 'vi';
    applyTranslations(document.documentElement);
    expect(document.documentElement.lang).toBe('vi');
  });

  describe('English locale (Task 3)', () => {
    test('en.json has every key from vi.json', async () => {
      const { readFileSync } = await import('fs');
      const vi = JSON.parse(readFileSync('public/js/locales/vi.json', 'utf8'));
      const en = JSON.parse(readFileSync('public/js/locales/en.json', 'utf8'));
      const missing = [];
      function walk(a, b, path = '') {
        for (const k of Object.keys(a)) {
          const p = path ? `${path}.${k}` : k;
          if (!(k in b)) { missing.push(p); continue; }
          if (typeof a[k] === 'object' && a[k] !== null) {
            if (typeof b[k] !== 'object' || b[k] === null) { missing.push(p); continue; }
            walk(a[k], b[k], p);
          } else {
            // Leaf must be a string in en (matches vi structure).
            if (typeof b[k] !== 'string') missing.push(p);
          }
        }
      }
      walk(vi, en);
      expect(missing).toEqual([]);
    });

    test('en.json parses as valid JSON', async () => {
      const { readFileSync } = await import('fs');
      expect(() => JSON.parse(readFileSync('public/js/locales/en.json', 'utf8'))).not.toThrow();
    });

    test('setLocale("en") loads English and t() returns English text', async () => {
      // Override fetch to also serve en.json for this test.
      global.fetch = async (url) => {
        if (typeof url === 'string' && url.includes('/js/locales/en.json')) {
          const { readFileSync } = await import('fs');
          return {
            ok: true,
            status: 200,
            json: async () => JSON.parse(readFileSync('public/js/locales/en.json', 'utf8')),
          };
        }
        if (typeof url === 'string' && url.includes('/js/locales/vi.json')) {
          return { ok: true, status: 200, json: async () => fakeMessages };
        }
        return { ok: false, status: 404, json: async () => ({}) };
      };
      jest.resetModules();
      const { setLocale, getLocale, t, applyTranslations } = await import('../public/js/i18n.mjs');
      await setLocale('en');
      expect(getLocale()).toBe('en');
      expect(document.documentElement.lang).toBe('en');
      // Sidebar stats line in English uses "Total"
      const out = t('sidebar.statsLine', { total: 0, done: 0, error: 0, queued: 0 });
      expect(out).toContain('Total');
      // Verify English phrasing for a few more keys.
      expect(t('app.poweredBy')).toBe('Powered By Claude');
      expect(t('detail.tab.original')).toBeTruthy();
      expect(t('detail.tab.summary')).toBeTruthy();
      // Should NOT contain Vietnamese diacritics (smoke check)
      expect(t('errors.clearAllConfirm', { n: 5 })).not.toMatch(/[ăâđêôơưĂÂĐÊÔƠƯ]/);
    });
  });
});
