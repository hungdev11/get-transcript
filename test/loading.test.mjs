// Tests for public/js/components/loading.js — overlay counter + DOM lifecycle.
//
// We inject a fake `document` via the module's behavior: the module reads
// `globalThis.document` lazily inside showOverlay, so we can swap it before
// each test and restore after.

import { jest } from '@jest/globals';

async function loadI18n() {
  // Minimal fake DOM for i18n init (loading.js calls t() which needs the
  // i18n module + a loaded locale to resolve Vietnamese strings).
  globalThis.document = globalThis.document || {
    documentElement: { setAttribute() {}, getAttribute: () => null, removeAttribute() {}, hasAttribute: () => false, lang: '' },
    body: { innerHTML: '' },
    addEventListener() {},
    dispatchEvent() {},
    querySelectorAll: () => [],
    createElement: () => ({ appendChild() {}, setAttribute() {} }),
  };
  globalThis.localStorage = globalThis.localStorage || {
    _data: {},
    getItem(k) { return this._data[k] ?? null; },
    setItem(k, v) { this._data[k] = String(v); },
    removeItem(k) { delete this._data[k]; },
    clear() { this._data = {}; },
  };
  globalThis.CustomEvent = globalThis.CustomEvent || class CustomEvent {};
  globalThis.fetch = async (url) => {
    if (typeof url === 'string' && url.includes('/js/locales/vi.json')) {
      const fs = await import('fs');
      const path = await import('path');
      const file = path.join(process.cwd(), 'public/js/locales/vi.json');
      const json = JSON.parse(fs.readFileSync(file, 'utf8'));
      return { ok: true, status: 200, json: async () => json };
    }
    return { ok: false, status: 404, json: async () => ({}) };
  };
  const { initI18n } = await import('../public/js/i18n.mjs');
  try { await initI18n(); } catch {}
}

describe('loading overlay', () => {
  let originalDocument;

  beforeEach(async () => {
    originalDocument = globalThis.document;
    await loadI18n();
  });

  afterEach(() => {
    globalThis.document = originalDocument;
    jest.resetModules();
  });

  it('showOverlay creates overlay DOM with label', async () => {
    const fakeDoc = makeFakeDocument();
    globalThis.document = fakeDoc;
    const { showOverlay, hideOverlay } = await import('../public/js/components/loading.js');

    showOverlay('Đang xử lý...');

    expect(fakeDoc.body.children).toHaveLength(1);
    const overlay = fakeDoc.body.children[0];
    expect(overlay.id).toBe('app-loader-overlay');
    expect(overlay.text).toContain('Đang xử lý...');
    expect(overlay.imgSrc).toBe('/loading/cat-loader.gif');

    hideOverlay();
  });

  it('hideOverlay decrements counter; DOM stays until 0', async () => {
    const fakeDoc = makeFakeDocument();
    globalThis.document = fakeDoc;
    const { showOverlay, hideOverlay } = await import('../public/js/components/loading.js');

    showOverlay('A');
    showOverlay('B');
    expect(fakeDoc.body.children).toHaveLength(1);

    hideOverlay();
    expect(fakeDoc.body.children).toHaveLength(1);
    hideOverlay();
    expect(fakeDoc.body.children).toHaveLength(0);
  });

  it('showOverlay updates label when DOM already present', async () => {
    const fakeDoc = makeFakeDocument();
    globalThis.document = fakeDoc;
    const { showOverlay, hideOverlay } = await import('../public/js/components/loading.js');

    showOverlay('A');
    showOverlay('B');
    const overlay = fakeDoc.body.children[0];
    expect(overlay.text).toBe('B');

    hideOverlay();
    hideOverlay();
  });

  it('hideOverlay is safe to call when no overlay shown', async () => {
    const fakeDoc = makeFakeDocument();
    globalThis.document = fakeDoc;
    const { hideOverlay } = await import('../public/js/components/loading.js');

    hideOverlay();
    expect(fakeDoc.body.children).toHaveLength(0);
  });
});

describe('withButtonLoading', () => {
  let originalDocument;

  beforeEach(async () => {
    originalDocument = globalThis.document;
    await loadI18n();
  });

  afterEach(() => {
    globalThis.document = originalDocument;
    jest.resetModules();
  });

  it('replaces text with GIF + label, disables button, restores on resolve', async () => {
    const fakeDoc = makeFakeDocument();
    globalThis.document = fakeDoc;
    const { withButtonLoading } = await import('../public/js/components/loading.js');

    const btn = makeButton('Click me');
    const task = withButtonLoading(btn, async () => 'ok', { label: 'Đang làm...' });

    expect(btn.disabled).toBe(true);
    expect(btn.innerHTML).toContain('btn-loader');
    expect(btn.innerHTML).toContain('Đang làm...');

    const result = await task;
    expect(result).toBe('ok');
    expect(btn.disabled).toBe(false);
    expect(btn.textContent).toBe('Click me');
  });

  it('restores on throw', async () => {
    const fakeDoc = makeFakeDocument();
    globalThis.document = fakeDoc;
    const { withButtonLoading } = await import('../public/js/components/loading.js');

    const btn = makeButton('Save');
    const task = withButtonLoading(btn, async () => { throw new Error('boom'); }, {});

    await expect(task).rejects.toThrow('boom');
    expect(btn.disabled).toBe(false);
    expect(btn.textContent).toBe('Save');
  });

  it('keepText: true prepends GIF without replacing label', async () => {
    const fakeDoc = makeFakeDocument();
    globalThis.document = fakeDoc;
    const { withButtonLoading } = await import('../public/js/components/loading.js');

    const btn = makeButton('Đang hỏi...');
    const task = withButtonLoading(btn, async () => {}, { keepText: true });

    expect(btn.innerHTML).toContain('btn-loader');
    expect(btn.textContent).toContain('Đang hỏi...');

    await task;
  });

  it('visibility hidden adds "tab ẩn" suffix to label', async () => {
    const fakeDoc = makeFakeDocument();
    globalThis.document = fakeDoc;
    const { withButtonLoading } = await import('../public/js/components/loading.js');

    let resolveDone;
    const blocker = new Promise((r) => { resolveDone = r; });

    const btn = makeButton('Click me');
    const task = withButtonLoading(btn, async () => {
      // Mid-flight: tab goes hidden
      fakeDoc.visibilityState = 'hidden';
      fakeDoc.fire('visibilitychange');
      return blocker;
    }, { label: 'Đang làm...' });

    // Yield so the handler inside asyncFn runs and fires visibilitychange
    await new Promise((r) => setTimeout(r, 5));

    expect(btn.innerHTML).toContain('Đang xử lý (tab ẩn)...');
    expect(btn.innerHTML).not.toContain('Đang làm...');

    // Listener should still be active (loading in flight)
    expect(fakeDoc.listeners.visibilitychange).toHaveLength(1);

    resolveDone('ok');
    await task;

    // After completion, listener removed
    expect(fakeDoc.listeners.visibilitychange || []).toHaveLength(0);

    // Post-completion fire should not change btn (no listener)
    fakeDoc.fire('visibilitychange');
    expect(btn.textContent).toBe('Click me');
  });

  it('visibility visible-after-hidden restores the loading label', async () => {
    const fakeDoc = makeFakeDocument();
    globalThis.document = fakeDoc;
    const { withButtonLoading } = await import('../public/js/components/loading.js');

    let resolveDone;
    const blocker = new Promise((r) => { resolveDone = r; });

    const btn = makeButton('Click me');
    const seen = [];
    const task = withButtonLoading(btn, async () => {
      // First: hidden → adds tab ẩn label
      fakeDoc.visibilityState = 'hidden';
      fakeDoc.fire('visibilitychange');
      await new Promise((r) => setTimeout(r, 0));
      seen.push(btn.innerHTML);
      // Then: visible-after-hidden → restores original label
      fakeDoc.visibilityState = 'visible';
      fakeDoc.fire('visibilitychange');
      return blocker;
    }, { label: 'Đang làm...' });

    // Yield so both events fire inside asyncFn
    await new Promise((r) => setTimeout(r, 10));

    // After the visible fire, the label must have transitioned:
    // it must have contained "tab ẩn" at some point AND must be restored now.
    expect(seen.some((h) => h.includes('tab ẩn'))).toBe(true);
    expect(btn.innerHTML).toContain('Đang làm...');
    expect(btn.innerHTML).not.toContain('tab ẩn');

    resolveDone('ok');
    const result = await task;
    expect(result).toBe('ok');
    expect(btn.textContent).toBe('Click me');
  });

  it('keepText: true ignores visibility-change events', async () => {
    const fakeDoc = makeFakeDocument();
    globalThis.document = fakeDoc;
    const { withButtonLoading } = await import('../public/js/components/loading.js');

    let resolveDone;
    const blocker = new Promise((r) => { resolveDone = r; });

    const btn = makeButton('Đang hỏi...');
    const task = withButtonLoading(btn, async () => {
      // Listener IS registered (handler short-circuits on keepText)
      expect(fakeDoc.listeners.visibilitychange).toHaveLength(1);
      // Fire hidden — should NOT replace kept label with "tab ẩn"
      fakeDoc.visibilityState = 'hidden';
      fakeDoc.fire('visibilitychange');
      return blocker;
    }, { keepText: true });

    await new Promise((r) => setTimeout(r, 5));

    expect(btn.innerHTML).toContain('btn-loader');
    expect(btn.textContent).toContain('Đang hỏi...');
    expect(btn.innerHTML).not.toContain('tab ẩn');

    resolveDone('ok');
    await task;
    expect(fakeDoc.listeners.visibilitychange || []).toHaveLength(0);
  });
});

function makeButton(text) {
  return {
    disabled: false,
    dataset: {},
    _html: '',
    _text: text,
    get textContent() { return this._text || ''; },
    set textContent(v) { this._text = v; this._html = ''; },
    get innerHTML() { return this._html || (this._text || ''); },
    set innerHTML(v) { this._html = v; },
    setDisabled(v) { this.disabled = v; },
    addEventListener() {},
  };
}

function makeFakeDocument() {
  const body = {
    children: [],
    appendChild(child) { this.children.push(child); },
    removeChild(child) {
      const i = this.children.indexOf(child);
      if (i >= 0) this.children.splice(i, 1);
    },
  };
  const listeners = {};
  return {
    body,
    visibilityState: 'visible',
    listeners,
    addEventListener(type, fn) {
      (listeners[type] = listeners[type] || []).push(fn);
    },
    removeEventListener(type, fn) {
      const arr = listeners[type];
      if (!arr) return;
      const i = arr.indexOf(fn);
      if (i !== -1) arr.splice(i, 1);
    },
    fire(type) {
      for (const fn of (listeners[type] || []).slice()) fn();
    },
    createElement(tag) {
      const el = {
        tag,
        id: '',
        className: '',
        children: [],
        attrs: {},
        imgSrc: undefined,
        appendChild(child) {
          this.children.push(child);
        },
        setAttribute(k, v) { this.attrs[k] = v; },
        addEventListener() {},
        style: {},
      };
      Object.defineProperty(el, 'text', {
        get() {
          if (typeof el._text === 'string') return el._text;
          return el.children
            .map((c) => (c.tag === 'img' ? '' : c.text))
            .join('');
        },
      });
      Object.defineProperty(el, 'textContent', {
        get() { return el.text; },
        set(v) { el._text = v; },
      });
      Object.defineProperty(el, 'imgSrc', {
        get() {
          const img = el.children.find((c) => c.tag === 'img');
          return img ? img.src : undefined;
        },
      });
      return el;
    },
  };
}