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