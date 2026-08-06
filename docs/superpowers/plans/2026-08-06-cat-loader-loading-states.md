# Cat Loader Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Thay thế loading UI không nhất quán bằng GIF con mèo (`Xuw0.gif`) inline tại button + overlay toàn trang, cho tất cả async actions.

**Architecture:** Tạo 1 helper module `loading.js` với 2 function (`withButtonLoading`, `showOverlay/hideOverlay`) — caller wrap thủ công. Mỗi call-site tự gọi wrapper; helper quản lý lifecycle của button/overlay qua `dataset.origLabel` + finally-restore và counter cho overlay.

**Tech Stack:** Vanilla JS (ES modules), CSS (append vào `style.css`), jest với jsdom, EventTarget fake cho IDB.

## Global Constraints

- Frontend vanilla JS — không framework, không build step. Mỗi component là 1 file ES module trong `public/js/components/`.
- CSS ở 1 file `public/css/style.css` (~1445 dòng), append các rule mới ở cuối.
- Server `express.static('public')` đã serve `/public/*` qua root — đặt asset ở `public/loading/cat-loader.gif` để URL là `/loading/cat-loader.gif`.
- Tất cả nhãn tiếng Việt có dấu — giữ nguyên như text hiện tại.
- Spinner hiện tại (`.spinner`) trong `style.css` KHÔNG đụng vào — settings modal ping panel vẫn dùng nó.
- Không đổi logic timeout/abort/visibility hiện tại.

---

## File Structure

| File | Change |
|---|---|
| `public/loading/cat-loader.gif` | CREATE (move từ root `Xuw0.gif`) |
| `public/css/style.css` | APPEND 3 rule mới (cuối file) |
| `public/index.html` | APPEND `<link rel="preload" as="image" href="/loading/cat-loader.gif">` trong `<head>` |
| `public/js/components/loading.js` | CREATE |
| `test/loading.test.mjs` | CREATE |
| `public/js/components/sidebar.js` | MODIFY (4 call-site) |
| `public/js/components/playlistGroup.js` | MODIFY (1 call-site + propagate qua `helpers`) |
| `public/js/components/jobItem.js` | MODIFY (0 — pass button qua helpers) |
| `public/js/components/detail.js` | MODIFY (3 call-site) |
| `public/js/components/qaThread.js` | MODIFY (2 call-site) |
| `public/js/components/settingsModal.js` | MODIFY (1 call-site cho refresh models) |
| `public/js/components/promptSettingsModal.js` | KHÔNG đổi (sync) |
| `public/js/components/transcript.js` | KHÔNG đổi (instant) |
| `public/js/components/previewModal.js` | KHÔNG đổi (sync) |

---

### Task 1: Move asset + preload

**Files:**
- Create: `public/loading/cat-loader.gif` (move từ `Xuw0.gif`)
- Modify: `public/index.html` — thêm `<link rel="preload">` trong `<head>`
- Delete: `Xuw0.gif` (root)

- [ ] **Step 1: Tạo thư mục `public/loading/`**

```bash
mkdir -p /home/hungpp/projects/get_transcript/public/loading
```

- [ ] **Step 2: Move GIF vào**

```bash
mv /home/hungpp/projects/get_transcript/Xuw0.gif /home/hungpp/projects/get_transcript/public/loading/cat-loader.gif
```

Verify: file tồn tại tại `public/loading/cat-loader.gif`, và root `Xuw0.gif` không còn.

```bash
ls -la /home/hungpp/projects/get_transcript/public/loading/ /home/hungpp/projects/get_transcript/Xuw0.gif 2>&1
```

Expected: `cat-loader.gif` hiện trong `public/loading/`, `Xuw0.gif` không tồn tại (error).

- [ ] **Step 3: Thêm preload link vào `public/index.html`**

Read file `public/index.html`. Tìm dòng `<link rel="stylesheet" href="/css/style.css?v=14">` (line 7).

Sau dòng đó, thêm:

```html
<link rel="preload" as="image" href="/loading/cat-loader.gif">
```

Kết quả đoạn `<head>`:

```html
  <link rel="stylesheet" href="/css/style.css?v=14">
  <link rel="preload" as="image" href="/loading/cat-loader.gif">
```

- [ ] **Step 4: Verify asset fetchable**

```bash
cd /home/hungpp/projects/get_transcript
node server.js &
SERVER_PID=$!
sleep 1
curl -sI http://localhost:3367/loading/cat-loader.gif | head -5
kill $SERVER_PID
```

Expected: `HTTP/1.1 200 OK`, `Content-Type: image/gif`, `Content-Length: ~471000`.

- [ ] **Step 5: Commit**

```bash
cd /home/hungpp/projects/get_transcript
git add public/loading/cat-loader.gif public/index.html
git status  # confirm no Xuw0.gif in git staging
git commit -m "feat(loading): move cat-loader GIF to public/loading + preload"
```

---

### Task 2: CSS cho btn-loader + overlay

**Files:**
- Modify: `public/css/style.css` (append 3 rule cuối file)

- [ ] **Step 1: Read tail của file CSS**

```bash
tail -10 /home/hungpp/projects/get_transcript/public/css/style.css
```

- [ ] **Step 2: Append CSS mới**

Append vào cuối `public/css/style.css`:

```css
/* Loading indicators — see public/js/components/loading.js */
.btn-loader {
  width: 1em;
  height: 1em;
  vertical-align: -0.15em;
  margin-right: 4px;
}

#app-loader-overlay {
  position: fixed;
  inset: 0;
  background: rgba(0, 0, 0, 0.4);
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 12px;
  z-index: 9999;
  color: white;
  font-size: 14px;
}

#app-loader-overlay img {
  width: 96px;
  height: 96px;
}
```

- [ ] **Step 3: Verify syntax**

```bash
grep -c "btn-loader\|app-loader-overlay" /home/hungpp/projects/get_transcript/public/css/style.css
```

Expected: `4` (1 cho `.btn-loader`, 3 cho `#app-loader-overlay` × 3 rule).

- [ ] **Step 4: Commit**

```bash
cd /home/hungpp/projects/get_transcript
git add public/css/style.css
git commit -m "feat(css): btn-loader inline + #app-loader-overlay styles"
```

---

### Task 3: Loading module — showOverlay/hideOverlay (counter-based)

**Files:**
- Create: `public/js/components/loading.js`
- Test: `test/loading.test.mjs`

**Interfaces:**
- Produces:
  - `export function showOverlay(label: string = 'Đang xử lý...'): void`
  - `export function hideOverlay(): void`
- Internal: module-scope `counter: number`, `dom: HTMLElement | null`.

- [ ] **Step 1: Tạo file test rỗng**

Tạo `test/loading.test.mjs`:

```js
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
  const body = { children: [] };
  return {
    body,
    createElement(tag) {
      const el = {
        tag,
        id: '',
        className: '',
        children: [],
        attrs: {},
        text: '',
        appendChild(child) {
          this.children.push(child);
        },
        setAttribute(k, v) { this.attrs[k] = v; },
        addEventListener() {},
        style: {},
      };
      return el;
    },
  };
}
```

- [ ] **Step 2: Run test — phải FAIL**

```bash
cd /home/hungpp/projects/get_transcript
npm test -- test/loading.test.mjs
```

Expected: FAIL vì `loading.js` không tồn tại.

- [ ] **Step 3: Implement overlay module**

Tạo `public/js/components/loading.js`:

```js
// Loading indicators — cat-loader GIF inline at buttons + page overlay.
//
// Two patterns:
//   1. withButtonLoading(btn, asyncFn, opts) — wrap a button click handler
//      so the button shows a tiny GIF + disabled state while asyncFn runs.
//   2. showOverlay/hideOverlay — full-page backdrop with big GIF + label.
//      Counter-based so concurrent overlays stack and only the LAST
//      hideOverlay removes the DOM.
//
// All paths must restore state in `finally` so a throw / abort doesn't
// leave the UI stuck. The original button label is stored in
// `btn.dataset.origLabel`.

const GIF_URL = '/loading/cat-loader.gif';

let overlayCount = 0;
let overlayEl = null;
let overlayLabelEl = null;

function ensureOverlay() {
  if (overlayEl) return;
  const doc = globalThis.document;
  overlayEl = doc.createElement('div');
  overlayEl.id = 'app-loader-overlay';
  overlayEl.setAttribute('aria-live', 'polite');

  const img = doc.createElement('img');
  img.src = GIF_URL;
  img.alt = '';
  overlayEl.appendChild(img);

  overlayLabelEl = doc.createElement('div');
  overlayEl.appendChild(overlayLabelEl);

  doc.body.appendChild(overlayEl);
}

export function showOverlay(label) {
  overlayCount += 1;
  ensureOverlay();
  overlayLabelEl.textContent = label || 'Đang xử lý...';
}

export function hideOverlay() {
  overlayCount = Math.max(0, overlayCount - 1);
  if (overlayCount === 0 && overlayEl) {
    const doc = globalThis.document;
    doc.body.removeChild(overlayEl);
    overlayEl = null;
    overlayLabelEl = null;
  }
}
```

- [ ] **Step 4: Run test — phải PASS**

```bash
cd /home/hungpp/projects/get_transcript
npm test -- test/loading.test.mjs
```

Expected: PASS (4 tests).

- [ ] **Step 5: Commit**

```bash
cd /home/hungpp/projects/get_transcript
git add public/js/components/loading.js test/loading.test.mjs
git commit -m "feat(loading): showOverlay/hideOverlay with counter"
```

---

### Task 4: Loading module — withButtonLoading

**Files:**
- Modify: `public/js/components/loading.js` (append)
- Modify: `test/loading.test.mjs` (append tests)

**Interfaces:**
- Produces:
  - `export async function withButtonLoading(btn, asyncFn, opts = {}): Promise<T>`
  - opts: `{ label?: string = 'Đang xử lý...', keepText?: boolean = false }`
  - Behavior:
    - Save `btn.textContent` to `btn.dataset.origLabel` nếu chưa có
    - Set `btn.disabled = true`
    - Nếu `!keepText`: `btn.innerHTML = '<img src="..." class="btn-loader">' + opts.label`
    - Nếu `keepText`: prepend GIF vào `btn.textContent`
    - Tab visibility change handler: nếu !keepText và visibility hidden → set label = `'Đang xử lý (tab ẩn)...'`; nếu visible và wasHidden → restore
    - `try { return await asyncFn() } finally { restore }`

- [ ] **Step 1: Append tests mới vào `test/loading.test.mjs`**

```js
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
    get textContent() { return this._text || ''; },
    set textContent(v) { this._text = v; this._html = ''; },
    get innerHTML() { return this._html || (this._text || ''); },
    set innerHTML(v) { this._html = v; },
    setDisabled(v) { this.disabled = v; },
    addEventListener() {},
  };
}
```

- [ ] **Step 2: Run test mới — phải FAIL**

```bash
cd /home/hungpp/projects/get_transcript
npm test -- test/loading.test.mjs
```

Expected: FAIL vì `withButtonLoading` chưa export.

- [ ] **Step 3: Implement withButtonLoading**

Append vào `public/js/components/loading.js`:

```js
export async function withButtonLoading(btn, asyncFn, opts = {}) {
  if (!btn.dataset.origLabel) btn.dataset.origLabel = btn.textContent;
  const origLabel = btn.dataset.origLabel;
  const label = opts.label || 'Đang xử lý...';
  const keepText = Boolean(opts.keepText);

  btn.disabled = true;
  if (keepText) {
    btn.innerHTML = `<img src="${GIF_URL}" class="btn-loader" alt="">${origLabel}`;
  } else {
    btn.innerHTML = `<img src="${GIF_URL}" class="btn-loader" alt="">${label}`;
  }

  let wasHidden = false;
  const onVis = () => {
    if (keepText) return;
    if (document.visibilityState === 'hidden') {
      wasHidden = true;
      btn.innerHTML = `<img src="${GIF_URL}" class="btn-loader" alt="">Đang xử lý (tab ẩn)...`;
    } else if (wasHidden) {
      btn.innerHTML = `<img src="${GIF_URL}" class="btn-loader" alt="">${label}`;
    }
  };
  document.addEventListener('visibilitychange', onVis);

  try {
    return await asyncFn();
  } finally {
    document.removeEventListener('visibilitychange', onVis);
    btn.disabled = false;
    if ('textContent' in btn) {
      btn.textContent = origLabel;
      delete btn.dataset.origLabel;
    }
  }
}
```

- [ ] **Step 4: Run test — phải PASS**

```bash
cd /home/hungpp/projects/get_transcript
npm test -- test/loading.test.mjs
```

Expected: PASS (tất cả 7 tests).

- [ ] **Step 5: Commit**

```bash
cd /home/hungpp/projects/get_transcript
git add public/js/components/loading.js test/loading.test.mjs
git commit -m "feat(loading): withButtonLoading inline helper"
```

---

### Task 5: Sidebar — submit/resume/clear overlay, per-job buttons inline

**Files:**
- Modify: `public/js/components/sidebar.js`

**Specific changes:**

1. **Import**: thêm 2 import đầu file sau `import { store } from '../store.js';`:
   ```js
   import { store } from '../store.js';
   import { api } from '../api.js';
   import { withButtonLoading, showOverlay, hideOverlay } from './loading.js';
   import { createJobItem } from './jobItem.js';
   ```

   (Giữ nguyên import order hiện tại — chèn `loading.js` ngay sau `api.js`.)

2. **Submit form handler** (khoảng line 37-47 hiện tại):

Thay:
```js
form.addEventListener('submit', async (e) => {
  e.preventDefault();
  const url = input.value.trim();
  if (!url) return;
  try {
    await api.submitJob(url);
    input.value = '';
  } catch (err) {
    alert(err.message);
  }
});
```

Bằng:
```js
form.addEventListener('submit', async (e) => {
  e.preventDefault();
  const url = input.value.trim();
  if (!url) return;
  showOverlay('Đang thêm video...');
  try {
    await api.submitJob(url);
    input.value = '';
  } catch (err) {
    alert(err.message);
  } finally {
    hideOverlay();
  }
});
```

3. **Sample button handler** (khoảng line 53-62) — KHÔNG đổi; vẫn trigger form submit.

4. **Resume button handler** (khoảng line 64-66):

Thay:
```js
resumeBtn.addEventListener('click', async () => {
  try { await api.resumeAll(); } catch (err) { alert(err.message); }
});
```

Bằng:
```js
resumeBtn.addEventListener('click', async () => {
  showOverlay('Đang resume queue...');
  try { await api.resumeAll(); } catch (err) { alert(err.message); }
  finally { hideOverlay(); }
});
```

5. **Clear all button handler** (khoảng line 68-79):

Thay:
```js
clearAllBtn.addEventListener('click', async () => {
  const total = store.state.stats?.total ?? 0;
  if (total === 0) return;
  if (!confirm(`Xóa tất cả ${total} job trong hàng đợi?\n(Các file transcript đã hoàn thành cũng sẽ bị xóa)`)) return;
  try {
    await api.clearAll();
  } catch (err) {
    alert(err.message);
  }
});
```

Bằng:
```js
clearAllBtn.addEventListener('click', async () => {
  const total = store.state.stats?.total ?? 0;
  if (total === 0) return;
  if (!confirm(`Xóa tất cả ${total} job trong hàng đợi?\n(Các file transcript đã hoàn thành cũng sẽ bị xóa)`)) return;
  showOverlay(`Đang xóa ${total} job...`);
  try {
    await api.clearAll();
  } catch (err) {
    alert(err.message);
  } finally {
    hideOverlay();
  }
});
```

6. **Per-job helpers** trong `store.subscribe` callback (khoảng line 119-130 hiện tại):

Thay:
```js
const helpers = {
  api,
  onClick: (id) => store.setSelectedId(id),
  onDelete: async (id) => {
    try { await api.deleteJob(id); } catch (err) { alert(err.message); }
  },
  onRetry: async (id) => {
    try { await api.retryJob(id); } catch (err) { alert(err.message); }
  },
  onReload: async (id) => {
    try { await api.retryJob(id); } catch (err) { alert(err.message); }
  },
};
```

Bằng:
```js
const helpers = {
  api,
  onClick: (id) => store.setSelectedId(id),
  onDelete: async (id, btn) => {
    await withButtonLoading(btn, async () => {
      try { await api.deleteJob(id); } catch (err) { alert(err.message); }
    });
  },
  onRetry: async (id, btn) => {
    await withButtonLoading(btn, async () => {
      try { await api.retryJob(id); } catch (err) { alert(err.message); }
    }, { label: 'Đang retry...' });
  },
  onReload: async (id, btn) => {
    await withButtonLoading(btn, async () => {
      try { await api.retryJob(id); } catch (err) { alert(err.message); }
    }, { label: 'Đang tải lại...' });
  },
};
```

- [ ] **Step 1: Apply edits above**

Edit các 4 đoạn theo hướng dẫn.

- [ ] **Step 2: Verify imports có đúng**

```bash
grep -n "from './loading.js'" /home/hungpp/projects/get_transcript/public/js/components/sidebar.js
```

Expected: 1 line.

- [ ] **Step 3: Verify không còn call-site nào gọi `api.deleteJob` etc. without wrapping**

```bash
grep -n "await api\.\(deleteJob\|retryJob\|submitJob\|resumeAll\|clearAll\)" /home/hungpp/projects/get_transcript/public/js/components/sidebar.js
```

Expected: chỉ thấy call-site trong `withButtonLoading` wrapper (delete, retry, reload), form submit (submitJob), resume (resumeAll), clear (clearAll) — tất cả có `showOverlay/hideOverlay` hoặc `withButtonLoading` bao quanh.

- [ ] **Step 4: Commit**

```bash
cd /home/hungpp/projects/get_transcript
git add public/js/components/sidebar.js
git commit -m "feat(sidebar): cat-loader for submit/resume/clear + per-job buttons"
```

---

### Task 6: JobItem — propagate button to onDelete/onReload/onRetry

**Files:**
- Modify: `public/js/components/jobItem.js`

- [ ] **Step 1: Update các handler để truyền `event.currentTarget`**

Trong `public/js/components/jobItem.js`, tìm 3 handler trong `createJobItem`:

- `reload.addEventListener` (khoảng line 53-56 hiện tại)
- `retry.addEventListener` (khoảng line 64-68)
- `del.addEventListener` (khoảng line 76-80)

Đổi `onReload(job.id)`, `onRetry(job.id)`, `onDelete(job.id)` thành `onReload(job.id, reload)`, `onRetry(job.id, retry)`, `onDelete(job.id, del)`.

Thay từng callback:

```js
reload.addEventListener('click', (e) => {
  e.stopPropagation();
  onReload(job.id, reload);
});
```

```js
retry.addEventListener('click', (e) => {
  e.stopPropagation();
  onRetry(job.id, retry);
});
```

```js
del.addEventListener('click', (e) => {
  e.stopPropagation();
  onDelete(job.id, del);
});
```

- [ ] **Step 2: Verify**

```bash
grep -n "onReload(job\|onRetry(job\|onDelete(job" /home/hungpp/projects/get_transcript/public/js/components/jobItem.js
```

Expected: 3 line, mỗi line có cả id + button ref.

- [ ] **Step 3: Commit**

```bash
cd /home/hungpp/projects/get_transcript
git add public/js/components/jobItem.js
git commit -m "feat(jobItem): pass button ref to onDelete/onRetry/onReload"
```

---

### Task 7: PlaylistGroup — wrap delete playlist

**Files:**
- Modify: `public/js/components/playlistGroup.js`

- [ ] **Step 1: Import loading helper**

Thêm vào đầu file sau `import { createJobItem }`:

```js
import { withButtonLoading } from './loading.js';
```

- [ ] **Step 2: Wrap delete handler**

Trong `delBtn.addEventListener('click', ...)` (khoảng line 49-60 hiện tại):

Thay:
```js
delBtn.addEventListener('click', async (e) => {
  e.stopPropagation();
  if (!confirm(`Xóa playlist "${root.playlistName || root.title || root.url}"?\n(Tất cả ${children.length} video và file transcript sẽ bị xóa)`)) return;
  try {
    await helpers.api.deleteJob(root.id);
    for (const child of children) {
      try { await helpers.api.deleteJob(child.id); } catch {}
    }
  } catch (err) {
    alert(err.message);
  }
});
```

Bằng:
```js
delBtn.addEventListener('click', async (e) => {
  e.stopPropagation();
  if (!confirm(`Xóa playlist "${root.playlistName || root.title || root.url}"?\n(Tất cả ${children.length} video và file transcript sẽ bị xóa)`)) return;
  await withButtonLoading(delBtn, async () => {
    try {
      await helpers.api.deleteJob(root.id);
      for (const child of children) {
        try { await helpers.api.deleteJob(child.id); } catch {}
      }
    } catch (err) {
      alert(err.message);
    }
  }, { label: `Đang xóa ${children.length} video...` });
});
```

- [ ] **Step 3: Commit**

```bash
cd /home/hungpp/projects/get_transcript
git add public/js/components/playlistGroup.js
git commit -m "feat(playlistGroup): cat-loader on delete playlist"
```

---

### Task 8: Detail — summarize + retry blocked

**Files:**
- Modify: `public/js/components/detail.js`

- [ ] **Step 1: Import loading helper**

Sau `import { formatEta }` thêm:

```js
import { withButtonLoading } from './loading.js';
```

- [ ] **Step 2: Wrap summarize (preserve existing tab-visibility text logic)**

Trong `doSummarize(btn)`, tìm khối code sau (khoảng line 499-501 hiện tại):

```js
btn.disabled = true;
const orig = btn.textContent;
btn.textContent = 'Đang tóm tắt...';
```

Thay bằng:

```js
let orig = btn.textContent;
let wasHidden = false;
const onVis = () => {
  if (document.visibilityState === 'hidden') {
    wasHidden = true;
    btn.textContent = 'Đang tóm tắt (tab ẩn)...';
  } else if (wasHidden) {
    btn.textContent = 'Đang tóm tắt...';
  }
};
btn.disabled = true;
btn.textContent = 'Đang tóm tắt...';
btn.innerHTML = `<img src="/loading/cat-loader.gif" class="btn-loader" alt="">${btn.textContent}`;
document.addEventListener('visibilitychange', onVis);
```

`wasHidden` đã khai báo ở trên (line 503) — xoá `let tabHidden = false` cũ và dùng `wasHidden` thay thế. Hoặc đơn giản hơn:

GIỮ NGUYÊN `let tabHidden = false; const onVis = ...` hiện tại, chỉ thêm 1 dòng `btn.innerHTML = ...` ngay sau `btn.textContent = 'Đang tóm tắt...'`.

Cách đơn giản nhất (giữ nguyên logic tabHidden cũ):

Thay 2 dòng:
```js
btn.disabled = true;
const orig = btn.textContent;
btn.textContent = 'Đang tóm tắt...';
```

Bằng:
```js
btn.disabled = true;
const orig = btn.textContent;
btn.textContent = 'Đang tóm tắt...';
btn.innerHTML = `<img src="/loading/cat-loader.gif" class="btn-loader" alt="">${btn.textContent}`;
```

(Không dùng `withButtonLoading` ở đây vì logic visibility change đã là inline — giữ tương thích với `btn.textContent = ...` trong handler.)

Cleanup trong `catch` (khoảng line 581-582):

```js
btn.disabled = false;
btn.textContent = orig;
```

Đổi thành:
```js
btn.disabled = false;
btn.innerHTML = '';
btn.textContent = orig;
```

- [ ] **Step 3: Wrap renderJobError retry**

Trong `renderJobError`, tìm:
```js
retry.addEventListener('click', async () => {
  retry.disabled = true;
  retry.textContent = 'Đang xếp lại...';
  try {
    await api.retryJob(fullJob.id);
  } catch (err) {
    retry.textContent = '⚠ ' + (err.message || 'lỗi');
    retry.disabled = false;
  }
});
```

Thay bằng:
```js
retry.addEventListener('click', async () => {
  await withButtonLoading(retry, async () => {
    try {
      await api.retryJob(fullJob.id);
    } catch (err) {
      retry.textContent = '⚠ ' + (err.message || 'lỗi');
      retry.disabled = false;
    }
  }, { label: 'Đang xếp lại...' });
});
```

- [ ] **Step 4: Wrap renderJobBlocked resume**

Trong `renderJobBlocked`, tìm:
```js
retry.addEventListener('click', async () => {
  retry.disabled = true;
  retry.textContent = 'Đang resume...';
  try {
    await api.resumeAll();
  } catch (err) {
    retry.textContent = '⚠ ' + (err.message || 'lỗi');
    retry.disabled = false;
  }
});
```

Thay bằng:
```js
retry.addEventListener('click', async () => {
  await withButtonLoading(retry, async () => {
    try {
      await api.resumeAll();
    } catch (err) {
      retry.textContent = '⚠ ' + (err.message || 'lỗi');
      retry.disabled = false;
    }
  }, { label: 'Đang resume...' });
});
```

- [ ] **Step 5: Verify**

```bash
grep -n "cat-loader" /home/hungpp/projects/get_transcript/public/js/components/detail.js
```

Expected: 2 lines (1 cho summarize, 1 cho restoration).

- [ ] **Step 6: Commit**

```bash
cd /home/hungpp/projects/get_transcript
git add public/js/components/detail.js
git commit -m "feat(detail): cat-loader for summarize/retry-blocked/retry-error"
```

---

### Task 9: QA thread — ask + regenerate suggestions

**Files:**
- Modify: `public/js/components/qaThread.js`

- [ ] **Step 1: Import loading helper**

Sau `import { store } from '../store.js';` thêm:

```js
import { withButtonLoading } from './loading.js';
```

- [ ] **Step 2: Wrap submit (giữ text 'Đang hỏi...')**

Tìm form submit handler. Trong `form.addEventListener('submit', async (e) => {...})` (khoảng line 188-227):

Thay:
```js
submitBtn.disabled = true;
submitBtn.textContent = 'Đang hỏi...';
```

Bằng:
```js
submitBtn.disabled = true;
submitBtn.innerHTML = `<img src="/loading/cat-loader.gif" class="btn-loader" alt="">Đang hỏi...`;
```

Trong `finally`:
Thay:
```js
submitBtn.disabled = false;
submitBtn.textContent = 'Hỏi';
```

Bằng:
```js
submitBtn.disabled = false;
submitBtn.innerHTML = '';
submitBtn.textContent = 'Hỏi';
```

- [ ] **Step 3: Wrap regenerate button (giữ text 'Đang tạo gợi ý...')**

Trong `renderRegenerateBtn` (khoảng line 63-85):

Thay:
```js
btn.addEventListener('click', async () => {
  btn.disabled = true;
  btn.textContent = 'Đang tạo gợi ý...';
  try {
    const qs = await sc.generateSuggestedQuestions({ summary });
    qnaSuggestions.set(job.id, qs);
    job.suggestedQuestions = qs;
    renderSuggestions(qs);
    if (onQuestionsUpdated) onQuestionsUpdated(qs);
    renderRegenerateBtn();
  } catch (err) {
    alert('Không tạo được gợi ý: ' + err.message);
    btn.disabled = false;
    btn.textContent = '↻ Gợi ý câu hỏi khác';
  }
});
```

Bằng:
```js
btn.addEventListener('click', async () => {
  await withButtonLoading(btn, async () => {
    try {
      const qs = await sc.generateSuggestedQuestions({ summary });
      qnaSuggestions.set(job.id, qs);
      job.suggestedQuestions = qs;
      renderSuggestions(qs);
      if (onQuestionsUpdated) onQuestionsUpdated(qs);
      // re-mount btn so it's a fresh element (text restored)
      renderRegenerateBtn();
    } catch (err) {
      alert('Không tạo được gợi ý: ' + err.message);
    }
  }, { label: 'Đang tạo gợi ý...', keepText: false });
});
```

Lưu ý: việc `renderRegenerateBtn()` được gọi từ bên trong task trước khi helper restore — nhưng `renderRegenerateBtn` tạo button MỚI rồi append vào `sugWrap`, button cũ vẫn còn trong DOM. Tuy nhiên vì `sugWrap.appendChild(btn)` append (không clear), cần verify đã có `sugWrap.innerHTML = ''` ở đầu `renderRegenerateBtn` hay chưa.

Verify: nếu `renderRegenerateBtn` không có `sugWrap.innerHTML = ''` ở đầu, button cũ vẫn nằm đó. Đọc hiện tại:

```bash
grep -A3 "function renderRegenerateBtn" /home/hungpp/projects/get_transcript/public/js/components/qaThread.js
```

Nếu không có `sugWrap.innerHTML = ''` thì thêm vào đầu hàm:

```js
function renderRegenerateBtn() {
  // Remove existing regenerate btn if any (so we don't stack duplicates)
  const old = sugWrap.querySelector('.qa__regen');
  if (old) old.remove();
  const btn = document.createElement('button');
  // ... rest unchanged
}
```

- [ ] **Step 4: Verify**

```bash
grep -n "cat-loader\|withButtonLoading" /home/hungpp/projects/get_transcript/public/js/components/qaThread.js
```

Expected: ≥ 3 lines (import + 2 innerHTML).

- [ ] **Step 5: Commit**

```bash
cd /home/hungpp/projects/get_transcript
git add public/js/components/qaThread.js
git commit -m "feat(qaThread): cat-loader for ask + regenerate"
```

---

### Task 10: Settings modal — refresh models

**Files:**
- Modify: `public/js/components/settingsModal.js`

- [ ] **Step 1: Import loading helper**

Sau `import { showToast } from './toast.js';` thêm:

```js
import { withButtonLoading } from './loading.js';
```

- [ ] **Step 2: Wrap refresh button (giữ không đổi label)**

Tìm `refreshBtn.addEventListener('click', async () => {...})` (khoảng line 235-239):

Thay:
```js
refreshBtn.addEventListener('click', async () => {
  const pid = providerSelect.value;
  modelCache.delete(pid); // force-refresh
  await fetchModelsForForm(form, pid);
});
```

Bằng:
```js
refreshBtn.addEventListener('click', async () => {
  const pid = providerSelect.value;
  await withButtonLoading(refreshBtn, async () => {
    modelCache.delete(pid); // force-refresh
    await fetchModelsForForm(form, pid);
  }, { label: 'Đang tải model...' });
});
```

- [ ] **Step 3: Verify**

```bash
grep -n "withButtonLoading\|from './loading" /home/hungpp/projects/get_transcript/public/js/components/settingsModal.js
```

Expected: 2 lines.

- [ ] **Step 4: Commit**

```bash
cd /home/hungpp/projects/get_transcript
git add public/js/components/settingsModal.js
git commit -m "feat(settingsModal): cat-loader on refresh models button"
```

---

### Task 11: Manual smoke test + visual verify

**Files:**
- None (just verification)

- [ ] **Step 1: Start server**

```bash
cd /home/hungpp/projects/get_transcript
node server.js &
echo $! > /tmp/get_transcript.pid
sleep 1
```

- [ ] **Step 2: Open browser manually**

Navigate to `http://localhost:3367?direct=1`. Verify:
- [ ] GIF xuất hiện tại: submit form (sau khi paste link), resume button, clear-all button
- [ ] Per-job buttons: reload (↻), retry, delete (×) — GIF trong từng nút
- [ ] Settings modal → refresh models — GIF trong refresh button (không phải loading spinner của ping panel)
- [ ] Tóm tắt 1 video đã done — GIF inline tại nút "Đang tóm tắt..."
- [ ] Hỏi AI — GIF trong nút submit Q&A
- [ ] Regenerate suggestions — GIF trong nút
- [ ] Ẩn tab trong khi summarize → quay lại → label text đúng

- [ ] **Step 3: Verify overlay counter**

- Trigger 2 thao tác đồng thời (vd: resume queue + click 1 job để xem transcript). Overlay vẫn hiển thị cho đến khi CẢ HAI xong.

Practical: paste link → submit (overlay) + click job khác. Visual confirm overlay vẫn ở đó ngay cả khi click job khác.

- [ ] **Step 4: Kill server + cleanup**

```bash
kill $(cat /tmp/get_transcript.pid)
rm -f /tmp/get_transcript.pid
```

- [ ] **Step 5: Final commit (nếu có test/manual fix)**

```bash
cd /home/hungpp/projects/get_transcript
git status
# Nếu có thay đổi:
# git add -A && git commit -m "chore: post-test tweaks"
```

---

## Self-Review Notes

**Spec coverage:**

| Spec section | Task |
|---|---|
| Move asset + serve | Task 1 |
| CSS 3 rule | Task 2 |
| Overlay (counter-based, show/hide) | Task 3 |
| Inline button loading (keepText, visibility) | Task 4 |
| Sidebar 4 call-site | Task 5 |
| JobItem propagate btn ref | Task 6 |
| PlaylistGroup delete | Task 7 |
| Detail summarize/retry | Task 8 |
| QA thread ask/regen | Task 9 |
| Settings refresh models | Task 10 |
| Manual verify | Task 11 |
| Preload link | Task 1 Step 3 |
| Z-index collision risk | Task 2 sets z-index 9999; existing modals in `style.css` use `.modal.hidden { display: none }` — confirmed no z-index above 9999 (grep below) |

Z-index check:
```bash
grep -E "z-index" /home/hungpp/projects/get_transcript/public/css/style.css | sort -u
```
If any z-index ≥ 9999 exists, document in commit message.

**Placeholder scan:** Không có TBD/TODO. Mỗi step có code đầy đủ.

**Type/signature consistency:**
- `withButtonLoading(btn, asyncFn, opts)` — Task 4 defines, Task 5/7/8/9/10 consume
- `showOverlay/hideOverlay` — Task 3 defines, Task 5 consumes
- `onDelete/onRetry/onReload(job.id, btn)` — Task 6 redefines signature, Task 5 plumbs

**Edge cases covered:**
- Visibility change: Task 4 (keepText=false branch) + Task 8 (preserve existing inline logic)
- Abort/timeout: finally blocks in `withButtonLoading`
- Counter stacking: Task 3
- Pre-existing spinner: kept (Task 10 only touches refresh btn)
