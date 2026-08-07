// Tests for public/js/theme.mjs — 3-mode theme toggle persistence +
// applyTheme translation from preference to effective data-theme.
//
// The default jest environment is "node", so we build a minimal fake DOM
// (document.documentElement with setAttribute/getAttribute/removeAttribute,
// localStorage, window.matchMedia) per-test. We mirror the style used in
// summarize-client.test.mjs for the localStorage fake.

import { jest, describe, test, expect, beforeEach } from '@jest/globals';

// Install a minimal fake DOM/global before importing the module under test.
function installFakeDom({ prefersDark = false } = {}) {
  // documentElement — the only DOM node the module touches.
  const attrs = {};
  const documentElement = {
    setAttribute(name, value) { attrs[name] = String(value); },
    getAttribute(name) { return Object.prototype.hasOwnProperty.call(attrs, name) ? attrs[name] : null; },
    removeAttribute(name) { delete attrs[name]; },
  };

  // document — only addEventListener / dispatchEvent / createElement are used.
  const documentListeners = {};
  const document = {
    documentElement,
    addEventListener(type, fn) {
      (documentListeners[type] || (documentListeners[type] = [])).push(fn);
    },
    dispatchEvent(evt) {
      const list = documentListeners[evt.type] || [];
      for (const fn of list) fn(evt);
    },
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

  // localStorage — simple in-memory fake matching WebStorage API.
  const storage = {
    _data: {},
    getItem(k) { return Object.prototype.hasOwnProperty.call(this._data, k) ? this._data[k] : null; },
    setItem(k, v) { this._data[k] = String(v); },
    removeItem(k) { delete this._data[k]; },
    clear() { this._data = {}; },
  };

  // window.matchMedia — fake that returns the configured preference.
  const matchMedia = (q) => ({
    matches: !!prefersDark,
    media: q,
    addEventListener: () => {},
    removeEventListener: () => {},
    addListener: () => {},
    removeListener: () => {},
  });

  globalThis.window = { matchMedia };
  globalThis.document = document;
  globalThis.localStorage = storage;
  globalThis.CustomEvent = class CustomEvent {
    constructor(type, init = {}) {
      this.type = type;
      this.detail = init.detail;
    }
  };

  return { documentElement, storage, matchMedia };
}

describe('theme.mjs', () => {
  beforeEach(async () => {
    installFakeDom();
    // Clear module cache so each test gets a fresh import of theme.mjs.
    jest.resetModules();
  });

  test('getPreference defaults to "system" when localStorage is empty', async () => {
    const { getPreference } = await import('../public/js/theme.mjs');
    expect(getPreference()).toBe('system');
  });

  test('getPreference reads "app.theme" from localStorage', async () => {
    localStorage.setItem('app.theme', 'dark');
    const { getPreference } = await import('../public/js/theme.mjs');
    expect(getPreference()).toBe('dark');
  });

  test('getPreference ignores invalid stored values', async () => {
    localStorage.setItem('app.theme', 'garbage');
    const { getPreference } = await import('../public/js/theme.mjs');
    expect(getPreference()).toBe('system');
  });

  test('setPreference writes to localStorage and fires themechange event', async () => {
    const { setPreference } = await import('../public/js/theme.mjs');
    const listener = jest.fn();
    document.addEventListener('themechange', listener);
    setPreference('dark');
    expect(localStorage.getItem('app.theme')).toBe('dark');
    expect(listener).toHaveBeenCalled();
  });

  test('cyclePreference goes system → light → dark → system', async () => {
    const { cyclePreference } = await import('../public/js/theme.mjs');
    expect(cyclePreference()).toBe('light');   // from system
    expect(cyclePreference()).toBe('dark');    // from light
    expect(cyclePreference()).toBe('system');  // from dark
  });

  test('applyTheme("light") sets data-theme="light" on <html>', async () => {
    const { applyTheme } = await import('../public/js/theme.mjs');
    applyTheme('light');
    expect(document.documentElement.getAttribute('data-theme')).toBe('light');
  });

  test('applyTheme("dark") sets data-theme="dark" on <html>', async () => {
    const { applyTheme } = await import('../public/js/theme.mjs');
    applyTheme('dark');
    expect(document.documentElement.getAttribute('data-theme')).toBe('dark');
  });

  test('applyTheme("system") with prefers-color-scheme:light → data-theme="light"', async () => {
    installFakeDom({ prefersDark: false });
    const { applyTheme } = await import('../public/js/theme.mjs');
    applyTheme('system');
    expect(document.documentElement.getAttribute('data-theme')).toBe('light');
  });

  test('applyTheme("system") with prefers-color-scheme:dark → data-theme="dark"', async () => {
    installFakeDom({ prefersDark: true });
    const { applyTheme } = await import('../public/js/theme.mjs');
    applyTheme('system');
    expect(document.documentElement.getAttribute('data-theme')).toBe('dark');
  });
});
