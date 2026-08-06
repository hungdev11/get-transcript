// Tests for public/js/components/loading.js — overlay counter + DOM lifecycle.
//
// We inject a fake `document` via the module's behavior: the module reads
// `globalThis.document` lazily inside showOverlay, so we can swap it before
// each test and restore after.

import { jest } from '@jest/globals';

describe('loading overlay', () => {
  let originalDocument;

  beforeEach(() => {
    originalDocument = globalThis.document;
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

  beforeEach(() => {
    originalDocument = globalThis.document;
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
  return {
    body,
    addEventListener() {},
    removeEventListener() {},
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