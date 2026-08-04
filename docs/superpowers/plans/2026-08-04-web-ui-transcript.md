# Web UI cho YouTube Transcript — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Xây dựng giao diện web thay thế CLI hiện tại để lấy transcript YouTube, có sidebar realtime queue + detail panel với copy/preview/download.

**Architecture:** Single-process Node.js với Express làm HTTP + SSE, in-memory job queue persist ra JSON, vanilla JS frontend không build step.

**Tech Stack:** Node.js, Express, yt-dlp-wrap, youtubei, SSE, vanilla JS, Jest

**Spec:** [docs/superpowers/specs/2026-08-04-web-ui-transcript-design.md](../specs/2026-08-04-web-ui-transcript-design.md)

## Global Constraints

- Node.js ≥ 18 (dùng built-in `fetch`, `node --version` phải ≥ v18)
- yt-dlp CLI phải cài sẵn trên máy (`yt-dlp --version` phải hoạt động)
- Ngôn ngữ mặc định: `["en"]`
- Sleep giữa job: random 1-2s (hardcode, không expose setting)
- Job queue chạy tuần tự, 1 job tại 1 thời điểm
- File `data/jobs.json` ghi atomic (ghi `.tmp` rồi rename)
- Tiếng Việt cho tất cả text trong UI (label, button, error message)
- Commit message tiếng Anh theo Conventional Commits (`feat:`, `test:`, `chore:`, `docs:`, `fix:`)
- Mỗi task kết thúc bằng commit — không tích lũy nhiều task rồi commit một lần

## File Structure

```
get_transcript/
├── package.json                          # NEW
├── server.js                             # NEW
├── .gitignore                            # NEW (data/, transcripts/, node_modules/)
├── src/
│   ├── api/
│   │   ├── routes.js                     # NEW
│   │   └── sse.js                        # NEW
│   ├── queue/
│   │   ├── store.js                      # NEW
│   │   ├── worker.js                     # NEW
│   │   └── sse-bus.js                    # NEW
│   ├── yt/
│   │   ├── expand.js                     # NEW
│   │   └── fetchTranscript.js            # NEW
│   ├── format/
│   │   └── srt.js                        # NEW
│   └── util/
│       ├── slugify.js                    # NEW
│       ├── sleep.js                      # NEW
│       └── parseUrl.js                   # NEW
├── public/                               # NEW (static files)
│   ├── index.html                        # NEW
│   ├── css/style.css                     # NEW
│   └── js/
│       ├── main.js                       # NEW
│       ├── store.js                      # NEW
│       ├── api.js                        # NEW
│       └── components/
│           ├── sidebar.js                # NEW
│           ├── jobItem.js                # NEW
│           ├── detail.js                 # NEW
│           ├── transcript.js             # NEW
│           ├── progressBar.js            # NEW
│           └── previewModal.js           # NEW
├── test/
│   ├── slugify.test.js                   # NEW
│   ├── parseUrl.test.js                  # NEW
│   ├── store.test.js                     # NEW
│   ├── worker.test.js                    # NEW
│   ├── srt.test.js                       # NEW
│   └── api.integration.test.js           # NEW
├── data/                                 # NEW (auto-generated, gitignored)
└── transcripts/                          # NEW (auto-generated, gitignored)
```

**Decomposition rationale:**
- `src/yt/` tách riêng để dễ thay thế thư viện nếu `youtubei` bị block
- `src/queue/` độc lập với `src/api/` — worker có thể chạy không cần HTTP
- `src/format/srt.js` tách riêng vì logic format thuần, dễ test
- `public/js/components/` mỗi file 1 component, file nhỏ dễ review

---

## Task 1: Project setup (package.json, .gitignore)

**Files:**
- Create: `package.json`
- Create: `.gitignore`

**Interfaces:** None (this is the first task)

- [ ] **Step 1: Verify Node.js version**

Run: `node --version`
Expected: `v18.x.x` hoặc cao hơn. Nếu thấp hơn, báo user cài Node 18+ trước khi tiếp tục.

- [ ] **Step 2: Verify yt-dlp installed**

Run: `yt-dlp --version`
Expected: in ra version (vd `2026.07.04`). Nếu không có, báo user cài `pip install yt-dlp` hoặc `brew install yt-dlp`.

- [ ] **Step 3: Create package.json**

Write to `package.json`:
```json
{
  "name": "get-transcript-web",
  "version": "0.1.0",
  "description": "Web UI for fetching YouTube video transcripts",
  "main": "server.js",
  "scripts": {
    "start": "node server.js",
    "dev": "node --watch server.js",
    "test": "jest",
    "test:watch": "jest --watch"
  },
  "dependencies": {
    "express": "^4.19.0",
    "nanoid": "^3.3.7",
    "yt-dlp-wrap": "^2.3.5",
    "youtubei": "^1.4.0"
  },
  "devDependencies": {
    "jest": "^29.7.0",
    "supertest": "^7.0.0"
  },
  "engines": {
    "node": ">=18"
  },
  "jest": {
    "testEnvironment": "node",
    "testMatch": ["**/test/**/*.test.js"]
  }
}
```

- [ ] **Step 4: Create .gitignore**

Write to `.gitignore`:
```
node_modules/
data/jobs.json
data/jobs.json.tmp
transcripts/
.DS_Store
*.log
```

- [ ] **Step 5: Install dependencies**

Run: `npm install`
Expected: tạo `node_modules/`, không có error. Có thể có warning về yt-dlp-wrap hoặc youtubei — OK.

- [ ] **Step 6: Commit**

```bash
git add package.json .gitignore
git commit -m "chore: add package.json and gitignore"
```

---

## Task 2: Util - slugify

**Files:**
- Create: `src/util/slugify.js`
- Test: `test/slugify.test.js`

**Interfaces:**
- Produces: `slugify(title: string): string` — chuẩn hóa title thành tên file an toàn

- [ ] **Step 1: Write failing test**

Write to `test/slugify.test.js`:
```javascript
const { slugify } = require('../src/util/slugify');

describe('slugify', () => {
  test('chuyển chữ thường và thay space bằng dash', () => {
    expect(slugify('Homer and the Invention')).toBe('homer-and-the-invention');
  });

  test('bỏ ký tự đặc biệt', () => {
    expect(slugify('Hello! World? @#$')).toBe('hello-world');
  });

  test('bỏ dấu tiếng Việt', () => {
    expect(slugify('Bài giảng số 1')).toBe('bai-giang-so-1');
  });

  test('gộp nhiều dash liên tiếp thành 1', () => {
    expect(slugify('foo   ---  bar')).toBe('foo-bar');
  });

  test('cắt dash ở đầu/cuối', () => {
    expect(slugify('---hello---')).toBe('hello');
  });

  test('trả về "untitled" khi input rỗng', () => {
    expect(slugify('')).toBe('untitled');
    expect(slugify('!!!')).toBe('untitled');
  });

  test('giới hạn độ dài 100 ký tự', () => {
    const long = 'a'.repeat(200);
    expect(slugify(long).length).toBeLessThanOrEqual(100);
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx jest test/slugify.test.js`
Expected: FAIL với "Cannot find module '../src/util/slugify'"

- [ ] **Step 3: Implement slugify**

Write to `src/util/slugify.js`:
```javascript
function slugify(title) {
  if (!title || typeof title !== 'string') return 'untitled';

  const slug = title
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '') // bỏ dấu
    .toLowerCase()
    .replace(/[^a-z0-9\s-]/g, '')    // bỏ ký tự đặc biệt
    .trim()
    .replace(/\s+/g, '-')             // space -> dash
    .replace(/-+/g, '-')              // gộp dash
    .replace(/^-+|-+$/g, '');         // cắt dash đầu/cuối

  const result = slug || 'untitled';
  return result.length > 100 ? result.slice(0, 100) : result;
}

module.exports = { slugify };
```

- [ ] **Step 4: Run test to verify it passes**

Run: `npx jest test/slugify.test.js`
Expected: PASS, 7 tests passed

- [ ] **Step 5: Commit**

```bash
git add src/util/slugify.js test/slugify.test.js
git commit -m "feat(util): add slugify with Vietnamese support"
```

---

## Task 3: Util - parseUrl

**Files:**
- Create: `src/util/parseUrl.js`
- Test: `test/parseUrl.test.js`

**Interfaces:**
- Produces: `parseUrl(input: string): { type: 'video'|'playlist', videoId: string, playlistId: string|null, isMix: boolean }`

- [ ] **Step 1: Write failing test**

Write to `test/parseUrl.test.js`:
```javascript
const { parseUrl } = require('../src/util/parseUrl');

describe('parseUrl', () => {
  test('link youtu.be đơn giản', () => {
    expect(parseUrl('https://youtu.be/jNQXAC9IVRw')).toEqual({
      type: 'video', videoId: 'jNQXAC9IVRw', playlistId: null, isMix: false
    });
  });

  test('link watch với videoId', () => {
    expect(parseUrl('https://www.youtube.com/watch?v=jNQXAC9IVRw')).toEqual({
      type: 'video', videoId: 'jNQXAC9IVRw', playlistId: null, isMix: false
    });
  });

  test('link watch kèm playlist', () => {
    expect(parseUrl('https://www.youtube.com/watch?v=ABC&list=PL123')).toEqual({
      type: 'playlist', videoId: 'ABC', playlistId: 'PL123', isMix: false
    });
  });

  test('link playlist độc lập', () => {
    expect(parseUrl('https://www.youtube.com/playlist?list=PL123')).toEqual({
      type: 'playlist', videoId: null, playlistId: 'PL123', isMix: false
    });
  });

  test('playlist tự sinh (RD/OL) bị đánh dấu isMix', () => {
    expect(parseUrl('https://www.youtube.com/watch?v=ABC&list=RDMM')).toMatchObject({
      isMix: true
    });
  });

  test('trả null khi không phải YouTube URL', () => {
    expect(parseUrl('https://example.com/video')).toBeNull();
    expect(parseUrl('not a url')).toBeNull();
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx jest test/parseUrl.test.js`
Expected: FAIL với "Cannot find module"

- [ ] **Step 3: Implement parseUrl**

Write to `src/util/parseUrl.js`:
```javascript
function parseUrl(input) {
  if (!input || typeof input !== 'string') return null;

  let url;
  try {
    url = new URL(input);
  } catch {
    return null;
  }

  const host = url.hostname.replace(/^www\./, '');
  if (host !== 'youtube.com' && host !== 'youtu.be' && host !== 'm.youtube.com') {
    return null;
  }

  let videoId = null;
  let playlistId = null;

  if (host === 'youtu.be') {
    videoId = url.pathname.slice(1).split('/')[0] || null;
  } else if (url.pathname === '/watch') {
    videoId = url.searchParams.get('v');
    playlistId = url.searchParams.get('list');
  } else if (url.pathname === '/playlist') {
    playlistId = url.searchParams.get('list');
  }

  if (!videoId && !playlistId) return null;

  const isMix = playlistId ? /^(RD|OL)[A-Z0-9]/.test(playlistId) : false;
  const type = playlistId ? 'playlist' : 'video';

  return { type, videoId, playlistId, isMix };
}

module.exports = { parseUrl };
```

- [ ] **Step 4: Run test to verify it passes**

Run: `npx jest test/parseUrl.test.js`
Expected: PASS, 6 tests passed

- [ ] **Step 5: Commit**

```bash
git add src/util/parseUrl.js test/parseUrl.test.js
git commit -m "feat(util): add parseUrl for YouTube video/playlist URLs"
```

---

## Task 4: Util - sleep

**Files:**
- Create: `src/util/sleep.js`

**Interfaces:**
- Produces: `sleep(ms: number): Promise<void>`

- [ ] **Step 1: Implement sleep**

Write to `src/util/sleep.js`:
```javascript
function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

module.exports = { sleep };
```

- [ ] **Step 2: Commit**

```bash
git add src/util/sleep.js
git commit -m "feat(util): add sleep helper"
```

---

## Task 5: Format - srt

**Files:**
- Create: `src/format/srt.js`
- Test: `test/srt.test.js`

**Interfaces:**
- Produces:
  - `formatSrtTime(seconds: number): string` — format thời gian SRT `HH:MM:SS,mmm`
  - `segmentsToSrt(segments: [{start, duration, text}]): string` — convert mảng segments thành chuỗi SRT

- [ ] **Step 1: Write failing test**

Write to `test/srt.test.js`:
```javascript
const { formatSrtTime, segmentsToSrt } = require('../src/format/srt');

describe('formatSrtTime', () => {
  test('0 giây', () => {
    expect(formatSrtTime(0)).toBe('00:00:00,000');
  });

  test('dưới 1 giây', () => {
    expect(formatSrtTime(0.5)).toBe('00:00:00,500');
  });

  test('phút và giây', () => {
    expect(formatSrtTime(125.25)).toBe('00:02:05,250');
  });

  test('giờ', () => {
    expect(formatSrtTime(3661.123)).toBe('01:01:01,123');
  });
});

describe('segmentsToSrt', () => {
  test('convert segments thành SRT string', () => {
    const segments = [
      { start: 0, duration: 2, text: 'Hello' },
      { start: 2, duration: 3, text: 'World' }
    ];
    const srt = segmentsToSrt(segments);
    expect(srt).toContain('1\n00:00:00,000 --> 00:00:02,000\nHello');
    expect(srt).toContain('2\n00:00:02,000 --> 00:00:05,000\nWorld');
  });

  test('escape ký tự đặc biệt', () => {
    const segments = [{ start: 0, duration: 1, text: 'a & b < c' }];
    const srt = segmentsToSrt(segments);
    expect(srt).toContain('a &amp; b &lt; c');
  });

  test('mảng rỗng trả về chuỗi rỗng', () => {
    expect(segmentsToSrt([])).toBe('');
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx jest test/srt.test.js`
Expected: FAIL với "Cannot find module"

- [ ] **Step 3: Implement srt**

Write to `src/format/srt.js`:
```javascript
function pad(num, size) {
  return String(num).padStart(size, '0');
}

function formatSrtTime(seconds) {
  const total = Math.max(0, seconds);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = Math.floor(total % 60);
  const ms = Math.round((total % 1) * 1000);
  return `${pad(h, 2)}:${pad(m, 2)}:${pad(s, 2)},${pad(ms, 3)}`;
}

function escapeText(text) {
  return String(text)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function segmentsToSrt(segments) {
  if (!segments || segments.length === 0) return '';
  return segments
    .map((seg, i) => {
      const start = formatSrtTime(seg.start);
      const end = formatSrtTime(seg.start + (seg.duration || 0));
      return `${i + 1}\n${start} --> ${end}\n${escapeText(seg.text || '')}`;
    })
    .join('\n\n') + '\n';
}

module.exports = { formatSrtTime, segmentsToSrt };
```

- [ ] **Step 4: Run test to verify it passes**

Run: `npx jest test/srt.test.js`
Expected: PASS, 7 tests passed

- [ ] **Step 5: Commit**

```bash
git add src/format/srt.js test/srt.test.js
git commit -m "feat(format): add SRT format conversion"
```

---

## Task 6: Queue - store (in-memory + persist)

**Files:**
- Create: `src/queue/store.js`
- Test: `test/store.test.js`

**Interfaces:**
- Produces: instance với methods:
  - `init()` — load từ file nếu có
  - `add(job)` — thêm job, tự gán id, persist
  - `update(id, patch)` — merge patch, persist
  - `get(id)` — lấy 1 job
  - `list()` — trả về mảng
  - `delete(id)` — xóa + persist
  - `setBlockedResume(jobIds)` — chuyển các job về `queued`
  - `_save()` — internal, ghi atomic xuống file

- [ ] **Step 1: Write failing test**

Write to `test/store.test.js`:
```javascript
const fs = require('fs');
const path = require('path');
const os = require('os');
const { JobStore } = require('../src/queue/store');

describe('JobStore', () => {
  let tmpDir, store;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jobstore-'));
    store = new JobStore(path.join(tmpDir, 'jobs.json'));
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  test('add gán id và status mặc định queued', async () => {
    const job = await store.add({ url: 'https://youtu.be/abc' });
    expect(job.id).toBeDefined();
    expect(job.status).toBe('queued');
    expect(job.createdAt).toBeDefined();
  });

  test('update thay đổi status', async () => {
    const job = await store.add({ url: 'https://youtu.be/abc' });
    await store.update(job.id, { status: 'fetching' });
    expect(store.get(job.id).status).toBe('fetching');
  });

  test('persist ra file', async () => {
    const job = await store.add({ url: 'https://youtu.be/abc' });
    const file = path.join(tmpDir, 'jobs.json');
    const content = JSON.parse(fs.readFileSync(file, 'utf8'));
    expect(content.find(j => j.id === job.id)).toBeDefined();
  });

  test('init load lại từ file', async () => {
    const job = await store.add({ url: 'https://youtu.be/abc' });
    const store2 = new JobStore(store.filePath);
    await store2.init();
    expect(store2.get(job.id).url).toBe('https://youtu.be/abc');
  });

  test('init chuyển job fetching/waiting về queued', async () => {
    const job = await store.add({ url: 'https://youtu.be/abc' });
    await store.update(job.id, { status: 'fetching' });
    const store2 = new JobStore(store.filePath);
    await store2.init();
    expect(store2.get(job.id).status).toBe('queued');
  });

  test('delete xóa job', async () => {
    const job = await store.add({ url: 'https://youtu.be/abc' });
    await store.delete(job.id);
    expect(store.get(job.id)).toBeUndefined();
  });

  test('list trả về mảng jobs', async () => {
    await store.add({ url: 'https://youtu.be/a' });
    await store.add({ url: 'https://youtu.be/b' });
    expect(store.list().length).toBe(2);
  });

  test('setBlockedResume chuyển blocked và queued về queued', async () => {
    const j1 = await store.add({ url: 'https://youtu.be/a' });
    const j2 = await store.add({ url: 'https://youtu.be/b' });
    await store.update(j1.id, { status: 'blocked' });
    await store.update(j2.id, { status: 'queued' });
    const resumed = await store.setBlockedResume([j1.id, j2.id]);
    expect(resumed).toBe(2);
    expect(store.get(j1.id).status).toBe('queued');
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx jest test/store.test.js`
Expected: FAIL với "Cannot find module"

- [ ] **Step 3: Implement JobStore**

Write to `src/queue/store.js`:
```javascript
const fs = require('fs').promises;
const path = require('path');
const { nanoid } = require('nanoid');

class JobStore {
  constructor(filePath) {
    this.filePath = filePath;
    this.jobs = new Map();
  }

  async init() {
    try {
      const content = await fs.readFile(this.filePath, 'utf8');
      const arr = JSON.parse(content);
      for (const job of arr) {
        // Job đang xử lý dở khi crash -> đưa về queued
        if (['expanding', 'fetching', 'waiting'].includes(job.status)) {
          job.status = 'queued';
        }
        this.jobs.set(job.id, job);
      }
    } catch (err) {
      if (err.code !== 'ENOENT') throw err;
      // file chưa tồn tại -> khởi tạo rỗng
    }
  }

  async _save() {
    const arr = Array.from(this.jobs.values());
    const tmp = this.filePath + '.tmp';
    await fs.mkdir(path.dirname(this.filePath), { recursive: true });
    await fs.writeFile(tmp, JSON.stringify(arr, null, 2), 'utf8');
    await fs.rename(tmp, this.filePath);
  }

  async add(partial) {
    const now = Date.now();
    const job = {
      id: nanoid(8),
      status: 'queued',
      progress: 0,
      etaSeconds: null,
      error: null,
      transcriptPath: null,
      transcriptText: null,
      transcriptSegments: null,
      title: null,
      playlistName: null,
      playlistOrder: null,
      videoId: null,
      languages: ['en'],
      createdAt: now,
      updatedAt: now,
      ...partial,
    };
    this.jobs.set(job.id, job);
    await this._save();
    return job;
  }

  async update(id, patch) {
    const job = this.jobs.get(id);
    if (!job) return null;
    Object.assign(job, patch, { updatedAt: Date.now() });
    await this._save();
    return job;
  }

  get(id) {
    return this.jobs.get(id);
  }

  list() {
    return Array.from(this.jobs.values());
  }

  async delete(id) {
    const existed = this.jobs.delete(id);
    if (existed) await this._save();
    return existed;
  }

  async setBlockedResume(ids) {
    let count = 0;
    for (const id of ids) {
      const job = this.jobs.get(id);
      if (job && ['blocked', 'queued'].includes(job.status)) {
        job.status = 'queued';
        job.error = null;
        job.updatedAt = Date.now();
        count++;
      }
    }
    if (count > 0) await this._save();
    return count;
  }
}

module.exports = { JobStore };
```

- [ ] **Step 4: Run test to verify it passes**

Run: `npx jest test/store.test.js`
Expected: PASS, 8 tests passed

- [ ] **Step 5: Commit**

```bash
git add src/queue/store.js test/store.test.js
git commit -m "feat(queue): add JobStore with atomic file persistence"
```

---

## Task 7: Queue - sse-bus (event emitter)

**Files:**
- Create: `src/queue/sse-bus.js`

**Interfaces:**
- Produces: instance với methods:
  - `subscribe(fn)` — đăng ký listener, trả function unsubscribe
  - `emit(event, data)` — phát event tới tất cả listener

- [ ] **Step 1: Implement SseBus**

Write to `src/queue/sse-bus.js`:
```javascript
class SseBus {
  constructor() {
    this.listeners = new Set();
  }

  subscribe(fn) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  emit(event, data) {
    for (const fn of this.listeners) {
      try {
        fn(event, data);
      } catch (err) {
        console.error('SSE listener error:', err);
      }
    }
  }
}

module.exports = { SseBus };
```

- [ ] **Step 2: Commit**

```bash
git add src/queue/sse-bus.js
git commit -m "feat(queue): add SSE event bus"
```

---

## Task 8: YT - expand (playlist/video -> list videos)

**Files:**
- Create: `src/yt/expand.js`

**Interfaces:**
- Consumes: `videoId: string|null, playlistId: string|null, isMix: boolean, baseUrl: string`
- Produces: `expand(input): Promise<{ items: [{ videoId, title, playlistName, playlistOrder }] }>`
  - Nếu `isMix=true` chỉ trả về 1 item (chính video đó)
  - Nếu `playlistId` có: gọi yt-dlp lấy toàn bộ video
  - Nếu chỉ có `videoId`: gọi yt-dlp lấy 1 video

- [ ] **Step 1: Implement expand**

Write to `src/yt/expand.js`:
```javascript
const YTDlpWrap = require('yt-dlp-wrap').default;
const path = require('path');

const ytDlpPath = process.env.YT_DLP_PATH ||
  require('fs').existsSync(path.join(process.cwd(), 'node_modules', 'yt-dlp-wrap', 'bin', 'yt-dlp'))
    ? undefined
    : 'yt-dlp';

// Sử dụng yt-dlp CLI qua child_process
const { execFile } = require('child_process');
const { promisify } = require('util');
const execFileP = promisify(execFile);

async function runYtDlp(args) {
  const bin = process.env.YT_DLP_BIN || 'yt-dlp';
  try {
    const { stdout } = await execFileP(bin, args, { maxBuffer: 50 * 1024 * 1024 });
    return stdout;
  } catch (err) {
    if (err.code === 'ENOENT') {
      throw new Error('yt-dlp không tìm thấy. Cài đặt: pip install yt-dlp hoặc brew install yt-dlp');
    }
    throw new Error(`yt-dlp failed: ${err.stderr || err.message}`);
  }
}

async function getVideoMeta(videoId) {
  const url = `https://www.youtube.com/watch?v=${videoId}`;
  const json = await runYtDlp(['--dump-json', '--no-warnings', '--no-playlist', url]);
  const meta = JSON.parse(json);
  return {
    videoId: meta.id,
    title: meta.title || videoId,
    duration: meta.duration || null,
  };
}

async function getPlaylistItems(playlistId, initialVideoId) {
  const url = `https://www.youtube.com/playlist?list=${playlistId}`;
  const json = await runYtDlp([
    '--dump-json', '--flat-playlist', '--no-warnings', url
  ]);
  const lines = json.trim().split('\n').filter(Boolean);
  return lines.map((line, idx) => {
    const item = JSON.parse(line);
    return {
      videoId: item.id,
      title: item.title || item.id,
      playlistName: playlistId,
      playlistOrder: idx + 1,
    };
  });
}

async function expand({ videoId, playlistId, isMix }) {
  // Mix playlist: chỉ lấy video đầu
  if (isMix && videoId) {
    const meta = await getVideoMeta(videoId);
    return {
      items: [{
        videoId: meta.videoId,
        title: meta.title,
        playlistName: null,
        playlistOrder: null,
        duration: meta.duration,
      }]
    };
  }

  if (playlistId) {
    const items = await getPlaylistItems(playlistId, videoId);
    return { items };
  }

  if (videoId) {
    const meta = await getVideoMeta(videoId);
    return {
      items: [{
        videoId: meta.videoId,
        title: meta.title,
        playlistName: null,
        playlistOrder: null,
        duration: meta.duration,
      }]
    };
  }

  throw new Error('Cần videoId hoặc playlistId');
}

module.exports = { expand };
```

- [ ] **Step 2: Commit**

```bash
git add src/yt/expand.js
git commit -m "feat(yt): add expand (video/playlist -> items)"
```

- [ ] **Step 3: Manual smoke test**

Run trong Node REPL hoặc file test nhanh:
```bash
node -e "require('./src/yt/expand').expand({videoId: 'jNQXAC9IVRw'}).then(r => console.log(r)).catch(e => console.error(e))"
```
Expected: in ra object có `items[0].videoId === 'jNQXAC9IVRw'` và `items[0].title` có giá trị.

Nếu fail vì không có yt-dlp → báo user, không tiếp tục task 9.

---

## Task 9: YT - fetchTranscript (videoId -> segments + text)

**Files:**
- Create: `src/yt/fetchTranscript.js`

**Interfaces:**
- Consumes: `videoId: string, languages: string[]`
- Produces: `fetchTranscript(videoId, languages): Promise<{ segments: [{start, duration, text}], text: string }>`

- [ ] **Step 1: Implement fetchTranscript**

Write to `src/yt/fetchTranscript.js`:
```javascript
const { Innertube } = require('youtubei');

async function fetchTranscript(videoId, languages = ['en']) {
  const yt = await Innertube.create();
  const info = await yt.getBasicInfo(videoId);
  const transcript = await info.getTranscript();

  if (!transcript || !transcript.transcript) {
    throw new Error('No captions available');
  }

  // Tìm track khớp languages theo thứ tự ưu tiên
  const tracks = transcript.transcript?.content?.body?.initial_data?.playerCaptionsTracklistRenderer?.captionTracks || [];
  if (tracks.length === 0) {
    throw new Error('No captions available');
  }

  let chosenTrack = null;
  for (const lang of languages) {
    chosenTrack = tracks.find(t =>
      t.languageCode === lang ||
      t.languageCode?.startsWith(lang + '.')  // en-US khớp en
    );
    if (chosenTrack) break;
  }
  if (!chosenTrack) chosenTrack = tracks[0];

  // Fetch nội dung
  const response = await fetch(chosenTrack.baseUrl);
  if (!response.ok) {
    if (response.status === 429) {
      throw new Error('YouTube blocked IP (429)');
    }
    throw new Error(`Fetch caption failed: HTTP ${response.status}`);
  }
  const xml = await response.text();

  // Parse XML <text start="1.5" dur="2.3">Hello world</text>
  const segments = parseTranscriptXml(xml);
  const text = segments.map(s => s.text).join(' ').trim();

  return { segments, text };
}

function parseTranscriptXml(xml) {
  const segments = [];
  const regex = /<text\s+start="([^"]+)"(?:\s+dur="([^"]+)")?[^>]*>([\s\S]*?)<\/text>/g;
  let match;
  while ((match = regex.exec(xml)) !== null) {
    const start = parseFloat(match[1]);
    const duration = match[2] ? parseFloat(match[2]) : 0;
    const text = decodeHtml(match[3]);
    if (text) segments.push({ start, duration, text });
  }
  return segments;
}

function decodeHtml(str) {
  return str
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(parseInt(n)))
    .replace(/\n/g, ' ')
    .trim();
}

module.exports = { fetchTranscript };
```

- [ ] **Step 2: Manual smoke test**

```bash
node -e "require('./src/yt/fetchTranscript').fetchTranscript('jNQXAC9IVRw', ['en']).then(r => console.log('segments:', r.segments.length, 'text len:', r.text.length)).catch(e => console.error(e.message))"
```
Expected: in ra số segments (>0) và độ dài text. Có thể fail với 429 nếu IP đang bị block — ghi nhận, không phải bug.

- [ ] **Step 3: Commit**

```bash
git add src/yt/fetchTranscript.js
git commit -m "feat(yt): add fetchTranscript using youtubei"
```

---

## Task 10: Queue - worker (ticker + processNext)

**Files:**
- Create: `src/queue/worker.js`
- Test: `test/worker.test.js`

**Interfaces:**
- Consumes: `store: JobStore, bus: SseBus, deps: { expand, fetchTranscript, writeFile, sleep }`
- Produces: instance với:
  - `start()` — bắt đầu ticker
  - `stop()` — dừng ticker
  - `pause()` — dừng xử lý (sau block)
  - `resume()` — tiếp tục xử lý

- [ ] **Step 1: Write failing test**

Write to `test/worker.test.js`:
```javascript
const { JobStore } = require('../src/queue/store');
const { SseBus } = require('../src/queue/sse-bus');
const { Worker } = require('../src/queue/worker');
const fs = require('fs');
const path = require('path');
const os = require('os');

describe('Worker', () => {
  let tmpDir, store, bus, events, deps, worker;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'worker-'));
    store = new JobStore(path.join(tmpDir, 'jobs.json'));
    bus = new SseBus();
    events = [];
    bus.subscribe((evt, data) => events.push({ evt, data }));

    deps = {
      expand: async (input) => ({
        items: [{ videoId: 'abc', title: 'Test Video', playlistName: null, playlistOrder: null, duration: 30 }]
      }),
      fetchTranscript: async (videoId, langs) => ({
        segments: [{ start: 0, duration: 1, text: 'Hello' }],
        text: 'Hello'
      }),
      writeFile: async (p, content) => fs.promises.writeFile(p, content, 'utf8'),
      sleep: async () => {},
    };

    worker = new Worker(store, bus, deps);
  });

  afterEach(async () => {
    await worker.stop();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  test('processNext chuyển queued -> expanding -> waiting -> fetching -> done', async () => {
    const job = await store.add({ url: 'https://youtu.be/abc', videoId: 'abc' });
    await worker.processNext();
    const final = store.get(job.id);
    expect(final.status).toBe('done');
    expect(final.transcriptText).toBe('Hello');
    expect(final.transcriptPath).toBeTruthy();
  });

  test('processNext không chạy khi pause', async () => {
    worker.pause();
    const job = await store.add({ url: 'https://youtu.be/abc', videoId: 'abc' });
    await worker.processNext();
    expect(store.get(job.id).status).toBe('queued');
  });

  test('error 429 -> status blocked, worker pause', async () => {
    deps.fetchTranscript = async () => {
      const e = new Error('YouTube blocked IP (429)');
      throw e;
    };
    worker = new Worker(store, bus, deps);
    const job = await store.add({ url: 'https://youtu.be/abc', videoId: 'abc' });
    await worker.processNext();
    expect(store.get(job.id).status).toBe('blocked');
    expect(worker.paused).toBe(true);
  });

  test('retry 1 lần sau block, vẫn fail -> error', async () => {
    deps.fetchTranscript = async () => {
      throw new Error('YouTube blocked IP (429)');
    };
    worker = new Worker(store, bus, deps);
    const job = await store.add({ url: 'https://youtu.be/abc', videoId: 'abc' });
    await worker.processNext(); // lần 1: blocked + retry
    expect(store.get(job.id).status).toBe('blocked');
    // resume và thử lại
    worker.resume();
    await worker.processNext();
    expect(store.get(job.id).status).toBe('error');
  });

  test('emit events qua bus', async () => {
    const job = await store.add({ url: 'https://youtu.be/abc', videoId: 'abc' });
    await worker.processNext();
    const events2 = events.filter(e => e.data?.id === job.id);
    expect(events2.length).toBeGreaterThan(0);
  });

  test('chỉ xử lý 1 job tại 1 thời điểm', async () => {
    let concurrent = 0, maxConcurrent = 0;
    deps.fetchTranscript = async () => {
      concurrent++;
      maxConcurrent = Math.max(maxConcurrent, concurrent);
      await new Promise(r => setTimeout(r, 10));
      concurrent--;
      return { segments: [{start:0, duration:1, text:'x'}], text: 'x' };
    };
    worker = new Worker(store, bus, deps);
    await store.add({ url: 'a', videoId: 'a' });
    await store.add({ url: 'b', videoId: 'b' });
    await worker.processNext();
    await worker.processNext();
    expect(maxConcurrent).toBe(1);
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx jest test/worker.test.js`
Expected: FAIL với "Cannot find module"

- [ ] **Step 3: Implement Worker**

Write to `src/queue/worker.js`:
```javascript
const path = require('path');
const { slugify } = require('../util/slugify');
const { sleep: defaultSleep } = require('../util/sleep');

class Worker {
  constructor(store, bus, deps = {}) {
    this.store = store;
    this.bus = bus;
    this.expand = deps.expand;
    this.fetchTranscript = deps.fetchTranscript;
    this.writeFile = deps.writeFile;
    this.sleep = deps.sleep || defaultSleep;
    this.transcriptsDir = deps.transcriptsDir || path.join(process.cwd(), 'transcripts');

    this.paused = false;
    this.busy = false;
    this.ticker = null;
  }

  start(intervalMs = 1000) {
    if (this.ticker) return;
    this.ticker = setInterval(() => this._tick(), intervalMs);
  }

  async stop() {
    if (this.ticker) {
      clearInterval(this.ticker);
      this.ticker = null;
    }
  }

  pause() {
    this.paused = true;
  }

  resume() {
    this.paused = false;
  }

  async _tick() {
    if (this.paused || this.busy) return;
    await this.processNext();
  }

  async processNext() {
    if (this.paused || this.busy) return null;
    const job = this.store.list().find(j => j.status === 'queued');
    if (!job) return null;
    this.busy = true;
    try {
      await this._processJob(job);
    } catch (err) {
      console.error('Worker processNext unexpected error:', err);
    } finally {
      this.busy = false;
    }
    return job;
  }

  async _processJob(job) {
    try {
      // 1. Expand (nếu chưa có videoId riêng)
      if (!job.videoId) {
        await this._transition(job, { status: 'expanding', progress: 5 });
        const { parseUrl } = require('../util/parseUrl');
        const parsed = parseUrl(job.url);
        if (!parsed) throw new Error('Invalid URL');
        const result = await this.expand(parsed);
        // Nếu chỉ 1 item -> xử lý chính job này
        if (result.items.length === 1) {
          await this.store.update(job.id, {
            videoId: result.items[0].videoId,
            title: result.items[0].title,
          });
          job.videoId = result.items[0].videoId;
          job.title = result.items[0].title;
        } else {
          // Tạo job con cho từng item
          await this.store.update(job.id, { status: 'done', progress: 100, error: null });
          this.bus.emit('job.updated', { ...job, status: 'done' });
          for (let i = 0; i < result.items.length; i++) {
            const item = result.items[i];
            await this.store.add({
              url: `https://youtu.be/${item.videoId}`,
              videoId: item.videoId,
              title: item.title,
              playlistName: item.playlistName,
              playlistOrder: item.playlistOrder,
              languages: job.languages,
            });
          }
          return;
        }
      }

      // 2. Waiting (sleep)
      await this._transition(job, { status: 'waiting', progress: 10 });
      await this.sleep(1000 + Math.random() * 1000);

      // 3. Fetching (có thể retry 1 lần nếu block)
      await this._transition(job, { status: 'fetching', progress: 30 });
      let result;
      try {
        result = await this.fetchTranscript(job.videoId, job.languages);
      } catch (err) {
        if (err.message && err.message.includes('429')) {
          // Block: thử 1 lần sau 30s
          await this._transition(job, { status: 'blocked', error: 'YouTube blocked IP, đợi 30s...' });
          this.pause();
          await this.sleep(30000);
          this.resume();
          if (this.paused) return; // pause bị set lại từ bên ngoài
          try {
            result = await this.fetchTranscript(job.videoId, job.languages);
          } catch (err2) {
            await this._transition(job, { status: 'error', error: 'YouTube blocked IP (sau retry)' });
            this.pause();
            return;
          }
        } else {
          throw err;
        }
      }

      // 4. Lưu file
      const filename = job.playlistOrder
        ? `${String(job.playlistOrder).padStart(2, '0')}-${slugify(job.title || job.videoId)}.txt`
        : `${slugify(job.title || job.videoId)}.txt`;
      const dir = job.playlistName
        ? path.join(this.transcriptsDir, job.playlistName)
        : this.transcriptsDir;
      const fullPath = path.join(dir, filename);
      await this.writeFile(fullPath, result.text);

      // 5. Done
      await this._transition(job, {
        status: 'done',
        progress: 100,
        transcriptText: result.text,
        transcriptSegments: result.segments,
        transcriptPath: fullPath,
      });
    } catch (err) {
      await this._transition(job, { status: 'error', error: err.message || String(err) });
    }
  }

  async _transition(job, patch) {
    await this.store.update(job.id, patch);
    Object.assign(job, patch);
    this.bus.emit('job.updated', { ...job });
  }
}

module.exports = { Worker };
```

- [ ] **Step 4: Run test to verify it passes**

Run: `npx jest test/worker.test.js`
Expected: PASS, 6 tests passed

- [ ] **Step 5: Commit**

```bash
git add src/queue/worker.js test/worker.test.js
git commit -m "feat(queue): add Worker with sequential processing and block handling"
```

---

## Task 11: API - SSE endpoint

**Files:**
- Create: `src/api/sse.js`

**Interfaces:**
- Consumes: `bus: SseBus, store: JobStore`
- Produces: `attachSse(app)` — mount `/api/events` route

- [ ] **Step 1: Implement SSE**

Write to `src/api/sse.js`:
```javascript
function attachSse(app, bus, store) {
  app.get('/api/events', (req, res) => {
    res.set({
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache',
      'Connection': 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    res.flushHeaders();

    // Gửi snapshot ban đầu
    res.write(`event: snapshot\ndata: ${JSON.stringify({
      jobs: store.list(),
      stats: computeStats(store),
    })}\n\n`);

    // Subscribe bus
    const unsubscribe = bus.subscribe((event, data) => {
      res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    });

    // Heartbeat
    const heartbeat = setInterval(() => {
      res.write(`: ping\n\n`);
    }, 15000);

    req.on('close', () => {
      clearInterval(heartbeat);
      unsubscribe();
    });
  });
}

function computeStats(store) {
  const counts = { total: 0, queued: 0, expanding: 0, waiting: 0, fetching: 0, done: 0, error: 0, blocked: 0 };
  for (const job of store.list()) {
    counts.total++;
    counts[job.status] = (counts[job.status] || 0) + 1;
  }
  return counts;
}

module.exports = { attachSse, computeStats };
```

- [ ] **Step 2: Commit**

```bash
git add src/api/sse.js
git commit -m "feat(api): add SSE endpoint with snapshot + heartbeat"
```

---

## Task 12: API - REST routes

**Files:**
- Create: `src/api/routes.js`
- Test: `test/api.integration.test.js`

**Interfaces:**
- Consumes: `store: JobStore, bus: SseBus, worker: Worker, deps`
- Produces: `attachRoutes(app)` — mount tất cả REST routes

- [ ] **Step 1: Write failing test**

Write to `test/api.integration.test.js`:
```javascript
const fs = require('fs');
const path = require('path');
const os = require('os');
const express = require('express');
const request = require('supertest');
const { JobStore } = require('../src/queue/store');
const { SseBus } = require('../src/queue/sse-bus');
const { Worker } = require('../src/queue/worker');
const { attachRoutes } = require('../src/api/routes');

describe('API integration', () => {
  let tmpDir, app, store, bus, worker;

  beforeEach(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'api-'));
    store = new JobStore(path.join(tmpDir, 'jobs.json'));
    await store.init();
    bus = new SseBus();

    const deps = {
      expand: async ({ videoId }) => ({
        items: [{ videoId: videoId || 'abc', title: 'Mock', playlistName: null, playlistOrder: null, duration: 30 }]
      }),
      fetchTranscript: async () => ({ segments: [{ start: 0, duration: 1, text: 'Mock' }], text: 'Mock' }),
      writeFile: async (p, c) => fs.promises.writeFile(p, c, 'utf8'),
      sleep: async () => {},
      transcriptsDir: tmpDir,
    };
    worker = new Worker(store, bus, deps);

    app = express();
    app.use(express.json());
    attachRoutes(app, { store, bus, worker });
  });

  afterEach(async () => {
    await worker.stop();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  test('GET /api/jobs trả mảng rỗng ban đầu', async () => {
    const res = await request(app).get('/api/jobs');
    expect(res.status).toBe(200);
    expect(res.body).toEqual([]);
  });

  test('POST /api/jobs với URL không hợp lệ -> 400', async () => {
    const res = await request(app).post('/api/jobs').send({ url: 'https://example.com' });
    expect(res.status).toBe(400);
    expect(res.body.code).toBe('INVALID_URL');
  });

  test('POST /api/jobs tạo job queued', async () => {
    const res = await request(app).post('/api/jobs').send({ url: 'https://youtu.be/abc' });
    expect(res.status).toBe(201);
    expect(res.body.status).toBe('queued');
  });

  test('GET /api/jobs/:id trả chi tiết', async () => {
    const created = await request(app).post('/api/jobs').send({ url: 'https://youtu.be/abc' });
    const res = await request(app).get(`/api/jobs/${created.body.id}`);
    expect(res.status).toBe(200);
    expect(res.body.id).toBe(created.body.id);
  });

  test('POST /api/jobs/:id/retry chuyển về queued', async () => {
    const created = await request(app).post('/api/jobs').send({ url: 'https://youtu.be/abc' });
    await store.update(created.body.id, { status: 'error' });
    const res = await request(app).post(`/api/jobs/${created.body.id}/retry`);
    expect(res.status).toBe(200);
    expect(store.get(created.body.id).status).toBe('queued');
  });

  test('POST /api/jobs/resume resume queue', async () => {
    const j1 = await request(app).post('/api/jobs').send({ url: 'https://youtu.be/a' });
    await store.update(j1.body.id, { status: 'blocked' });
    worker.pause();
    const res = await request(app).post('/api/jobs/resume');
    expect(res.status).toBe(200);
    expect(res.body.resumed).toBe(1);
    expect(worker.paused).toBe(false);
  });

  test('DELETE /api/jobs/:id xóa job', async () => {
    const created = await request(app).post('/api/jobs').send({ url: 'https://youtu.be/abc' });
    const res = await request(app).delete(`/api/jobs/${created.body.id}`);
    expect(res.status).toBe(200);
    expect(store.get(created.body.id)).toBeUndefined();
  });

  test('GET /api/stats trả counts', async () => {
    await request(app).post('/api/jobs').send({ url: 'https://youtu.be/a' });
    const res = await request(app).get('/api/stats');
    expect(res.status).toBe(200);
    expect(res.body.total).toBe(1);
  });

  test('GET /api/jobs/:id/download format=txt', async () => {
    const created = await request(app).post('/api/jobs').send({ url: 'https://youtu.be/abc' });
    await worker.processNext();
    const res = await request(app).get(`/api/jobs/${created.body.id}/download?format=txt`);
    expect(res.status).toBe(200);
    expect(res.headers['content-disposition']).toContain('attachment');
    expect(res.text).toBe('Mock');
  });

  test('GET /api/jobs/:id/download format=srt', async () => {
    const created = await request(app).post('/api/jobs').send({ url: 'https://youtu.be/abc' });
    await worker.processNext();
    const res = await request(app).get(`/api/jobs/${created.body.id}/download?format=srt`);
    expect(res.status).toBe(200);
    expect(res.text).toContain('00:00:00,000 --> 00:00:01,000');
  });

  test('GET /api/jobs/:id/download khi transcriptSegments rỗng -> 400', async () => {
    const created = await request(app).post('/api/jobs').send({ url: 'https://youtu.be/abc' });
    // Không chạy worker, transcriptSegments = null
    const res = await request(app).get(`/api/jobs/${created.body.id}/download?format=srt`);
    expect(res.status).toBe(400);
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx jest test/api.integration.test.js`
Expected: FAIL với "Cannot find module"

- [ ] **Step 3: Implement routes**

Write to `src/api/routes.js`:
```javascript
const path = require('path');
const fs = require('fs');
const { parseUrl } = require('../util/parseUrl');
const { segmentsToSrt } = require('../format/srt');
const { computeStats } = require('./sse');

function attachRoutes(app, { store, bus, worker }) {
  // Submit URL
  app.post('/api/jobs', async (req, res) => {
    const { url, languages } = req.body || {};
    if (!url || typeof url !== 'string') {
      return res.status(400).json({ error: 'Thiếu URL', code: 'INVALID_URL' });
    }
    const parsed = parseUrl(url);
    if (!parsed) {
      return res.status(400).json({ error: 'URL không hợp lệ (cần youtube.com hoặc youtu.be)', code: 'INVALID_URL' });
    }
    const job = await store.add({
      url,
      videoId: parsed.isMix ? parsed.videoId : (parsed.type === 'video' ? parsed.videoId : null),
      languages: Array.isArray(languages) && languages.length > 0 ? languages : ['en'],
    });
    bus.emit('job.created', job);
    bus.emit('stats.changed', computeStats(store));
    res.status(201).json(job);
  });

  // List jobs
  app.get('/api/jobs', (req, res) => {
    const jobs = store.list().map(({ transcriptText, transcriptSegments, ...rest }) => rest);
    res.json(jobs);
  });

  // Job detail
  app.get('/api/jobs/:id', (req, res) => {
    const job = store.get(req.params.id);
    if (!job) return res.status(404).json({ error: 'Không tìm thấy job', code: 'NOT_FOUND' });
    res.json(job);
  });

  // Retry
  app.post('/api/jobs/:id/retry', async (req, res) => {
    const job = store.get(req.params.id);
    if (!job) return res.status(404).json({ error: 'Không tìm thấy job', code: 'NOT_FOUND' });
    await store.update(job.id, { status: 'queued', error: null, progress: 0 });
    bus.emit('job.updated', store.get(job.id));
    bus.emit('stats.changed', computeStats(store));
    res.json(store.get(job.id));
  });

  // Resume queue
  app.post('/api/jobs/resume', async (req, res) => {
    worker.resume();
    const ids = store.list().filter(j => ['blocked', 'queued'].includes(j.status)).map(j => j.id);
    const resumed = await store.setBlockedResume(ids);
    bus.emit('stats.changed', computeStats(store));
    for (const id of ids) {
      bus.emit('job.updated', store.get(id));
    }
    res.json({ resumed });
  });

  // Delete
  app.delete('/api/jobs/:id', async (req, res) => {
    const job = store.get(req.params.id);
    if (job && job.transcriptPath) {
      try { await fs.promises.unlink(job.transcriptPath); } catch {}
    }
    await store.delete(req.params.id);
    bus.emit('job.deleted', { id: req.params.id });
    bus.emit('stats.changed', computeStats(store));
    res.json({ ok: true });
  });

  // Download
  app.get('/api/jobs/:id/download', (req, res) => {
    const job = store.get(req.params.id);
    if (!job || job.status !== 'done') {
      return res.status(404).json({ error: 'Transcript chưa sẵn sàng', code: 'NOT_READY' });
    }
    const format = req.query.format || 'txt';
    const baseName = path.basename(job.transcriptPath || '', '.txt');

    if (format === 'txt') {
      res.set({
        'Content-Type': 'text/plain; charset=utf-8',
        'Content-Disposition': `attachment; filename="${baseName}.txt"`,
      });
      return res.send(job.transcriptText || '');
    }

    if (format === 'srt') {
      if (!job.transcriptSegments || job.transcriptSegments.length === 0) {
        return res.status(400).json({ error: 'SRT yêu cầu transcript có timestamps', code: 'NO_TIMESTAMPS' });
      }
      res.set({
        'Content-Type': 'application/x-subrip; charset=utf-8',
        'Content-Disposition': `attachment; filename="${baseName}.srt"`,
      });
      return res.send(segmentsToSrt(job.transcriptSegments));
    }

    res.status(400).json({ error: 'format phải là txt hoặc srt', code: 'INVALID_FORMAT' });
  });

  // Stats
  app.get('/api/stats', (req, res) => {
    res.json(computeStats(store));
  });
}

module.exports = { attachRoutes };
```

- [ ] **Step 4: Run test to verify it passes**

Run: `npx jest test/api.integration.test.js`
Expected: PASS, 11 tests passed

- [ ] **Step 5: Commit**

```bash
git add src/api/routes.js test/api.integration.test.js
git commit -m "feat(api): add REST routes for jobs CRUD + download"
```

---

## Task 13: Server entry point

**Files:**
- Create: `server.js`

**Interfaces:** None (composition root)

- [ ] **Step 1: Implement server.js**

Write to `server.js`:
```javascript
const express = require('express');
const path = require('path');
const { JobStore } = require('./src/queue/store');
const { SseBus } = require('./src/queue/sse-bus');
const { Worker } = require('./src/queue/worker');
const { attachSse } = require('./src/api/sse');
const { attachRoutes } = require('./src/api/routes');
const { expand } = require('./src/yt/expand');
const { fetchTranscript } = require('./src/yt/fetchTranscript');

const PORT = process.env.PORT || 3000;
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, 'data');
const TRANSCRIPTS_DIR = process.env.TRANSCRIPTS_DIR || path.join(__dirname, 'transcripts');

async function main() {
  // 1. Khởi tạo
  const store = new JobStore(path.join(DATA_DIR, 'jobs.json'));
  await store.init();
  const bus = new SseBus();

  const worker = new Worker(store, bus, {
    expand,
    fetchTranscript,
    writeFile: (p, c) => require('fs').promises.writeFile(p, c, 'utf8'),
    transcriptsDir: TRANSCRIPTS_DIR,
  });

  // 2. Express
  const app = express();
  app.use(express.json());
  app.use(express.static(path.join(__dirname, 'public')));

  attachSse(app, bus, store);
  attachRoutes(app, { store, bus, worker });

  // 3. Start
  app.listen(PORT, () => {
    console.log(`Server listening on http://localhost:${PORT}`);
    console.log(`  Data: ${DATA_DIR}`);
    console.log(`  Transcripts: ${TRANSCRIPTS_DIR}`);
  });

  // 4. Worker start (sau khi server lắng nghe)
  worker.start(1000);

  // Graceful shutdown
  process.on('SIGINT', async () => {
    console.log('\nShutting down...');
    await worker.stop();
    process.exit(0);
  });
}

main().catch(err => {
  console.error('Failed to start:', err);
  process.exit(1);
});
```

- [ ] **Step 2: Commit**

```bash
git add server.js
git commit -m "feat: add server entry point"
```

---

## Task 14: Frontend - HTML skeleton

**Files:**
- Create: `public/index.html`

- [ ] **Step 1: Implement index.html**

Write to `public/index.html`:
```html
<!DOCTYPE html>
<html lang="vi">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>YouTube Transcript</title>
  <link rel="stylesheet" href="/css/style.css">
</head>
<body>
  <header class="header">
    <h1 class="header__title">YouTube Transcript</h1>
    <div class="header__stats" id="stats"></div>
  </header>

  <main class="layout">
    <aside class="sidebar">
      <form class="input-form" id="input-form">
        <input
          type="text"
          class="input-form__field"
          id="url-input"
          placeholder="Dán link YouTube (video hoặc playlist)..."
          autocomplete="off"
          required
        >
        <button type="submit" class="input-form__submit">+ Thêm</button>
      </form>
      <div class="block-banner hidden" id="block-banner">
        <span>⚠ YouTube đang chặn IP. Đợi rồi bấm [Resume].</span>
        <button id="resume-btn">Resume</button>
      </div>
      <ul class="job-list" id="job-list"></ul>
    </aside>

    <section class="detail" id="detail">
      <div class="detail__empty">
        <p>← Chọn một video để xem transcript</p>
      </div>
    </section>
  </main>

  <div class="toast hidden" id="toast"></div>
  <div class="modal hidden" id="preview-modal"></div>

  <script type="module" src="/js/main.js"></script>
</body>
</html>
```

- [ ] **Step 2: Commit**

```bash
git add public/index.html
git commit -m "feat(ui): add HTML skeleton"
```

---

## Task 15: Frontend - CSS

**Files:**
- Create: `public/css/style.css`

- [ ] **Step 1: Implement CSS**

Write to `public/css/style.css`:
```css
:root {
  --bg: #f7f7f8;
  --surface: #ffffff;
  --border: #e1e4e8;
  --text: #24292e;
  --text-muted: #6a737d;
  --primary: #0366d6;
  --primary-hover: #024ea4;
  --success: #28a745;
  --error: #d73a49;
  --warning: #b08800;
  --shadow: 0 1px 3px rgba(0, 0, 0, 0.08);
}

* { box-sizing: border-box; }

body {
  margin: 0;
  font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
  background: var(--bg);
  color: var(--text);
  font-size: 14px;
  line-height: 1.5;
}

.hidden { display: none !important; }

/* Header */
.header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  height: 48px;
  padding: 0 20px;
  background: var(--surface);
  border-bottom: 1px solid var(--border);
  box-shadow: var(--shadow);
}

.header__title { font-size: 16px; margin: 0; }

.header__stats {
  font-size: 12px;
  color: var(--text-muted);
}

/* Layout */
.layout {
  display: grid;
  grid-template-columns: 320px 1fr;
  height: calc(100vh - 48px);
}

/* Sidebar */
.sidebar {
  background: var(--surface);
  border-right: 1px solid var(--border);
  display: flex;
  flex-direction: column;
  overflow: hidden;
}

.input-form {
  display: flex;
  gap: 8px;
  padding: 12px;
  border-bottom: 1px solid var(--border);
}

.input-form__field {
  flex: 1;
  padding: 6px 10px;
  border: 1px solid var(--border);
  border-radius: 4px;
  font-size: 13px;
}

.input-form__submit {
  padding: 6px 12px;
  background: var(--primary);
  color: white;
  border: none;
  border-radius: 4px;
  cursor: pointer;
  font-size: 13px;
}

.input-form__submit:hover { background: var(--primary-hover); }

.block-banner {
  background: #fff8c5;
  border-bottom: 1px solid var(--border);
  padding: 10px 12px;
  font-size: 12px;
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 8px;
}

.block-banner button {
  padding: 4px 10px;
  background: var(--warning);
  color: white;
  border: none;
  border-radius: 4px;
  cursor: pointer;
  font-size: 12px;
}

.job-list {
  list-style: none;
  margin: 0;
  padding: 0;
  overflow-y: auto;
  flex: 1;
}

.job-item {
  padding: 10px 12px;
  border-bottom: 1px solid var(--border);
  cursor: pointer;
  transition: background 0.1s;
}

.job-item:hover { background: #f0f3f6; }
.job-item--selected { background: #e3f2fd; }

.job-item__title {
  font-size: 13px;
  font-weight: 500;
  display: flex;
  align-items: center;
  gap: 6px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.job-item__icon {
  flex-shrink: 0;
  width: 14px;
  text-align: center;
}

.job-item__status-done { color: var(--success); }
.job-item__status-fetching { color: var(--primary); }
.job-item__status-queued { color: var(--text-muted); }
.job-item__status-error { color: var(--error); }
.job-item__status-blocked, .job-item__status-waiting { color: var(--warning); }

.job-item__progress {
  margin-top: 4px;
  font-size: 11px;
  color: var(--text-muted);
}

.progress-bar {
  height: 4px;
  background: #e1e4e8;
  border-radius: 2px;
  overflow: hidden;
  margin-top: 4px;
}

.progress-bar__fill {
  height: 100%;
  background: var(--primary);
  transition: width 0.3s;
}

/* Detail */
.detail {
  overflow-y: auto;
  padding: 24px;
}

.detail__empty {
  display: flex;
  align-items: center;
  justify-content: center;
  height: 100%;
  color: var(--text-muted);
}

.detail__title {
  font-size: 20px;
  margin: 0 0 8px;
  word-break: break-word;
}

.detail__meta {
  font-size: 12px;
  color: var(--text-muted);
  margin-bottom: 12px;
}

.detail__actions {
  display: flex;
  gap: 8px;
  margin-bottom: 16px;
  flex-wrap: wrap;
}

.btn {
  padding: 6px 12px;
  background: var(--surface);
  border: 1px solid var(--border);
  border-radius: 4px;
  cursor: pointer;
  font-size: 13px;
  position: relative;
}

.btn:hover { background: #f0f3f6; }

.btn--primary { background: var(--primary); color: white; border-color: var(--primary); }
.btn--primary:hover { background: var(--primary-hover); }

.dropdown {
  position: relative;
  display: inline-block;
}

.dropdown__menu {
  position: absolute;
  top: 100%;
  right: 0;
  background: var(--surface);
  border: 1px solid var(--border);
  border-radius: 4px;
  box-shadow: var(--shadow);
  list-style: none;
  margin: 4px 0 0;
  padding: 4px 0;
  z-index: 10;
  min-width: 120px;
}

.dropdown__item {
  padding: 6px 12px;
  cursor: pointer;
  font-size: 13px;
}

.dropdown__item:hover { background: #f0f3f6; }

.transcript {
  background: var(--surface);
  border: 1px solid var(--border);
  border-radius: 4px;
  padding: 16px;
  font-family: ui-monospace, SFMono-Regular, "SF Mono", Menlo, Consolas, monospace;
  font-size: 13px;
  line-height: 1.6;
  white-space: pre-wrap;
  word-break: break-word;
  max-height: 70vh;
  overflow-y: auto;
}

/* Toast */
.toast {
  position: fixed;
  bottom: 24px;
  left: 50%;
  transform: translateX(-50%);
  background: #24292e;
  color: white;
  padding: 10px 20px;
  border-radius: 4px;
  font-size: 13px;
  z-index: 100;
  box-shadow: 0 4px 12px rgba(0, 0, 0, 0.15);
}

/* Modal */
.modal {
  position: fixed;
  inset: 0;
  background: rgba(0, 0, 0, 0.5);
  display: flex;
  align-items: center;
  justify-content: center;
  z-index: 50;
  padding: 5vh 5vw;
}

.modal__content {
  background: var(--surface);
  border-radius: 8px;
  width: 90vw;
  height: 85vh;
  padding: 24px;
  overflow-y: auto;
  position: relative;
}

.modal__close {
  position: absolute;
  top: 12px;
  right: 12px;
  background: transparent;
  border: none;
  font-size: 24px;
  cursor: pointer;
  color: var(--text-muted);
}

.modal__transcript {
  font-size: 16px;
  line-height: 1.8;
  white-space: pre-wrap;
  margin-top: 16px;
}

/* Mobile */
@media (max-width: 768px) {
  .layout { grid-template-columns: 1fr; }
  .sidebar { display: none; }
  .sidebar--open { display: flex; position: fixed; inset: 48px 0 0; z-index: 20; }
}
```

- [ ] **Step 2: Commit**

```bash
git add public/css/style.css
git commit -m "feat(ui): add CSS styles"
```

---

## Task 16: Frontend - store (state pub/sub)

**Files:**
- Create: `public/js/store.js`

**Interfaces:**
- Produces: instance với:
  - `state: { jobs: Map, selectedId, stats, blocked: boolean }`
  - `subscribe(fn)` — listener
  - `setState(patch)` — merge patch
  - `setSelectedId(id)`
  - `getJob(id)`

- [ ] **Step 1: Implement store**

Write to `public/js/store.js`:
```javascript
class Store {
  constructor() {
    this.state = {
      jobs: new Map(),
      selectedId: null,
      stats: { total: 0, queued: 0, fetching: 0, done: 0, error: 0, blocked: 0 },
      blocked: false,
    };
    this.listeners = new Set();
  }

  subscribe(fn) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  _emit() {
    for (const fn of this.listeners) fn(this.state);
  }

  setState(patch) {
    Object.assign(this.state, patch);
    this._emit();
  }

  upsertJob(job) {
    this.state.jobs.set(job.id, job);
    this._emit();
  }

  removeJob(id) {
    this.state.jobs.delete(id);
    if (this.state.selectedId === id) this.state.selectedId = null;
    this._emit();
  }

  setSelectedId(id) {
    this.state.selectedId = id;
    this._emit();
  }

  getJob(id) {
    return this.state.jobs.get(id);
  }
}

export const store = new Store();
```

- [ ] **Step 2: Commit**

```bash
git add public/js/store.js
git commit -m "feat(ui): add state store with pub/sub"
```

---

## Task 17: Frontend - API client

**Files:**
- Create: `public/js/api.js`

**Interfaces:**
- Produces: object với methods: `listJobs`, `getJob`, `submitJob`, `retryJob`, `resumeAll`, `deleteJob`, `downloadUrl`, `connectSse`

- [ ] **Step 1: Implement API client**

Write to `public/js/api.js`:
```javascript
async function jsonFetch(url, options = {}) {
  const res = await fetch(url, {
    headers: { 'Content-Type': 'application/json' },
    ...options,
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.error || `HTTP ${res.status}`);
  }
  return res.json();
}

export const api = {
  listJobs: () => jsonFetch('/api/jobs'),

  getJob: (id) => jsonFetch(`/api/jobs/${id}`),

  submitJob: (url, languages) => jsonFetch('/api/jobs', {
    method: 'POST',
    body: JSON.stringify({ url, languages }),
  }),

  retryJob: (id) => jsonFetch(`/api/jobs/${id}/retry`, { method: 'POST' }),

  resumeAll: () => jsonFetch('/api/jobs/resume', { method: 'POST' }),

  deleteJob: (id) => jsonFetch(`/api/jobs/${id}`, { method: 'DELETE' }),

  downloadUrl: (id, format = 'txt') => `/api/jobs/${id}/download?format=${format}`,

  connectSse(onEvent) {
    const es = new EventSource('/api/events');
    const events = ['snapshot', 'job.created', 'job.updated', 'job.deleted', 'stats.changed'];
    for (const evt of events) {
      es.addEventListener(evt, (e) => {
        try { onEvent(evt, JSON.parse(e.data)); } catch {}
      });
    }
    return es;
  },
};
```

- [ ] **Step 2: Commit**

```bash
git add public/js/api.js
git commit -m "feat(ui): add API client with SSE"
```

---

## Task 18: Frontend - components (jobItem, progressBar, sidebar, transcript, detail, previewModal)

**Files:**
- Create: `public/js/components/progressBar.js`
- Create: `public/js/components/jobItem.js`
- Create: `public/js/components/sidebar.js`
- Create: `public/js/components/transcript.js`
- Create: `public/js/components/detail.js`
- Create: `public/js/components/previewModal.js`

- [ ] **Step 1: progressBar.js**

Write to `public/js/components/progressBar.js`:
```javascript
export function createProgressBar(progress, etaSeconds) {
  const el = document.createElement('div');

  if (etaSeconds) {
    const meta = document.createElement('div');
    meta.className = 'job-item__progress';
    meta.textContent = `▓▓░░ ${progress}% · ~${formatEta(etaSeconds)} còn lại`;
    el.appendChild(meta);
  }

  const bar = document.createElement('div');
  bar.className = 'progress-bar';
  const fill = document.createElement('div');
  fill.className = 'progress-bar__fill';
  fill.style.width = `${progress}%`;
  bar.appendChild(fill);
  el.appendChild(bar);

  return el;
}

function formatEta(seconds) {
  if (seconds < 60) return `${Math.round(seconds)}s`;
  return `${Math.floor(seconds / 60)}m ${Math.round(seconds % 60)}s`;
}
```

- [ ] **Step 2: jobItem.js**

Write to `public/js/components/jobItem.js`:
```javascript
import { createProgressBar } from './progressBar.js';

const STATUS_ICON = {
  done: { char: '✓', cls: 'job-item__status-done' },
  fetching: { char: '⟳', cls: 'job-item__status-fetching' },
  expanding: { char: '⟳', cls: 'job-item__status-fetching' },
  waiting: { char: '⏸', cls: 'job-item__status-blocked' },
  queued: { char: '⋯', cls: 'job-item__status-queued' },
  error: { char: '⚠', cls: 'job-item__status-error' },
  blocked: { char: '⏸', cls: 'job-item__status-blocked' },
};

export function createJobItem(job, { selected, onClick }) {
  const li = document.createElement('li');
  li.className = 'job-item' + (selected ? ' job-item--selected' : '');

  const title = document.createElement('div');
  title.className = 'job-item__title';

  const icon = document.createElement('span');
  icon.className = 'job-item__icon ' + (STATUS_ICON[job.status]?.cls || '');
  icon.textContent = STATUS_ICON[job.status]?.char || '·';

  const text = document.createElement('span');
  text.textContent = job.title || job.url || job.id;

  title.appendChild(icon);
  title.appendChild(text);
  li.appendChild(title);

  if (['fetching', 'expanding', 'waiting'].includes(job.status) || (job.progress > 0 && job.progress < 100)) {
    li.appendChild(createProgressBar(job.progress || 0, job.etaSeconds));
  }

  li.addEventListener('click', () => onClick(job.id));
  return li;
}
```

- [ ] **Step 3: sidebar.js**

Write to `public/js/components/sidebar.js`:
```javascript
import { store } from '../store.js';
import { api } from '../api.js';
import { createJobItem } from './jobItem.js';

export function mountSidebar() {
  const form = document.getElementById('input-form');
  const input = document.getElementById('url-input');
  const list = document.getElementById('job-list');
  const banner = document.getElementById('block-banner');
  const resumeBtn = document.getElementById('resume-btn');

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

  resumeBtn.addEventListener('click', async () => {
    try { await api.resumeAll(); } catch (err) { alert(err.message); }
  });

  store.subscribe((state) => {
    // Banner
    banner.classList.toggle('hidden', !state.blocked);
  });

  store.subscribe((state) => {
    // Render list
    const jobs = Array.from(state.jobs.values())
      .sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
    const prevScrollTop = list.scrollTop;
    const nearBottom = list.scrollHeight - list.scrollTop - list.clientHeight < 50;

    list.innerHTML = '';
    for (const job of jobs) {
      const item = createJobItem(job, {
        selected: state.selectedId === job.id,
        onClick: (id) => store.setSelectedId(id),
      });
      list.appendChild(item);
    }

    // Auto-scroll chỉ khi user ở gần bottom
    if (nearBottom) list.scrollTop = list.scrollHeight;
    else list.scrollTop = prevScrollTop;
  });
}
```

- [ ] **Step 4: transcript.js**

Write to `public/js/components/transcript.js`:
```javascript
import { api } from '../api.js';

export function mountTranscript() {
  // Toast helper
  const toast = document.getElementById('toast');
  let toastTimer;
  function showToast(msg) {
    toast.textContent = msg;
    toast.classList.remove('hidden');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => toast.classList.add('hidden'), 2000);
  }

  return {
    showCopyButton(button, text) {
      button.addEventListener('click', async () => {
        try {
          await navigator.clipboard.writeText(text);
          showToast('Đã copy!');
        } catch {
          showToast('Copy thất bại');
        }
      });
    },
    showToast,
  };
}
```

- [ ] **Step 5: detail.js**

Write to `public/js/components/detail.js`:
```javascript
import { store } from '../store.js';
import { api } from '../api.js';
import { mountTranscript } from './transcript.js';
import { mountPreviewModal } from './previewModal.js';

export function mountDetail() {
  const root = document.getElementById('detail');
  const transcriptCtl = mountTranscript();
  const previewCtl = mountPreviewModal();

  store.subscribe(async (state) => {
    const job = state.selectedId ? state.jobs.get(state.selectedId) : null;
    if (!job) {
      root.innerHTML = '<div class="detail__empty"><p>← Chọn một video để xem transcript</p></div>';
      return;
    }

    // Lấy full job (có transcriptText) nếu done
    let fullJob = job;
    if (job.status === 'done' && !job.transcriptText) {
      try { fullJob = await api.getJob(job.id); } catch {}
    }

    root.innerHTML = '';

    const h2 = document.createElement('h2');
    h2.className = 'detail__title';
    h2.textContent = fullJob.title || fullJob.url;
    root.appendChild(h2);

    const meta = document.createElement('div');
    meta.className = 'detail__meta';
    meta.textContent = `Trạng thái: ${fullJob.status} · ${fullJob.progress || 0}%` +
      (fullJob.playlistName ? ` · Playlist: ${fullJob.playlistName}` : '');
    root.appendChild(meta);

    if (fullJob.status === 'done') {
      // Actions
      const actions = document.createElement('div');
      actions.className = 'detail__actions';

      const copyBtn = document.createElement('button');
      copyBtn.className = 'btn';
      copyBtn.textContent = 'Copy';
      transcriptCtl.showCopyButton(copyBtn, fullJob.transcriptText || '');
      actions.appendChild(copyBtn);

      const previewBtn = document.createElement('button');
      previewBtn.className = 'btn';
      previewBtn.textContent = 'Preview';
      previewBtn.addEventListener('click', () => previewCtl.open(fullJob.transcriptText || ''));
      actions.appendChild(previewBtn);

      // Download dropdown
      const dropdown = document.createElement('div');
      dropdown.className = 'dropdown';
      const dlBtn = document.createElement('button');
      dlBtn.className = 'btn';
      dlBtn.textContent = 'Download ▼';
      dropdown.appendChild(dlBtn);
      const menu = document.createElement('ul');
      menu.className = 'dropdown__menu hidden';
      for (const fmt of ['txt', 'srt']) {
        const li = document.createElement('li');
        li.className = 'dropdown__item';
        li.textContent = `.${fmt}`;
        li.addEventListener('click', () => {
          window.location.href = api.downloadUrl(fullJob.id, fmt);
          menu.classList.add('hidden');
        });
        menu.appendChild(li);
      }
      dropdown.appendChild(menu);
      dlBtn.addEventListener('click', () => menu.classList.toggle('hidden'));
      actions.appendChild(dropdown);

      root.appendChild(actions);

      // Transcript text
      const pre = document.createElement('pre');
      pre.className = 'transcript';
      pre.textContent = fullJob.transcriptText || '(trống)';
      root.appendChild(pre);
    } else if (fullJob.status === 'error') {
      const err = document.createElement('div');
      err.className = 'detail__meta';
      err.style.color = 'var(--error)';
      err.textContent = `Lỗi: ${fullJob.error || 'không rõ'}`;
      root.appendChild(err);
    } else {
      const p = document.createElement('p');
      p.textContent = 'Đang xử lý...';
      root.appendChild(p);
    }
  });
}
```

- [ ] **Step 6: previewModal.js**

Write to `public/js/components/previewModal.js`:
```javascript
export function mountPreviewModal() {
  const modal = document.getElementById('preview-modal');
  return {
    open(text) {
      modal.innerHTML = '';
      const content = document.createElement('div');
      content.className = 'modal__content';
      const close = document.createElement('button');
      close.className = 'modal__close';
      close.textContent = '×';
      close.addEventListener('click', () => modal.classList.add('hidden'));
      content.appendChild(close);
      const body = document.createElement('div');
      body.className = 'modal__transcript';
      body.textContent = text;
      content.appendChild(body);
      modal.appendChild(content);

      modal.classList.remove('hidden');
      modal.addEventListener('click', (e) => {
        if (e.target === modal) modal.classList.add('hidden');
      });
      const escHandler = (e) => {
        if (e.key === 'Escape') {
          modal.classList.add('hidden');
          document.removeEventListener('keydown', escHandler);
        }
      };
      document.addEventListener('keydown', escHandler);
    },
  };
}
```

- [ ] **Step 7: Commit**

```bash
git add public/js/components/
git commit -m "feat(ui): add all frontend components"
```

---

## Task 19: Frontend - main entry (wire everything)

**Files:**
- Create: `public/js/main.js`

**Interfaces:** Composition root

- [ ] **Step 1: Implement main.js**

Write to `public/js/main.js`:
```javascript
import { store } from './store.js';
import { api } from './api.js';
import { mountSidebar } from './components/sidebar.js';
import { mountDetail } from './components/detail.js';

async function main() {
  // 1. Load initial data
  try {
    const jobs = await api.listJobs();
    for (const job of jobs) store.upsertJob(job);
  } catch (err) {
    console.error('Failed to load jobs:', err);
  }

  // 2. Connect SSE
  api.connectSse((event, data) => {
    switch (event) {
      case 'snapshot':
        for (const job of data.jobs) store.upsertJob(job);
        store.setState({ stats: data.stats, blocked: (data.stats.blocked || 0) > 0 });
        break;
      case 'job.created':
        store.upsertJob(data);
        break;
      case 'job.updated':
        store.upsertJob(data);
        break;
      case 'job.deleted':
        store.removeJob(data.id);
        break;
      case 'stats.changed':
        store.setState({ stats: data, blocked: (data.blocked || 0) > 0 });
        break;
    }
  });

  // 3. Mount components
  mountSidebar();
  mountDetail();
}

main();
```

- [ ] **Step 2: Commit**

```bash
git add public/js/main.js
git commit -m "feat(ui): add main entry point"
```

---

## Task 20: Manual end-to-end test

**Files:** None (chạy server và test thủ công)

- [ ] **Step 1: Khởi động server**

Run: `npm start`
Expected: `Server listening on http://localhost:3000`, không có error. Để server chạy nền.

- [ ] **Step 2: Mở browser**

Mở `http://localhost:3000`. Expected: thấy header "YouTube Transcript", sidebar trống có input URL, panel phải có "← Chọn một video".

- [ ] **Step 3: Submit 1 video lẻ**

Paste `https://youtu.be/jNQXAC9IVRw` vào input, bấm "+ Thêm".
Expected:
- Job xuất hiện trong sidebar với icon ⟳
- Progress bar hiển thị
- Sau vài giây (sleep 1-2s + fetch), status chuyển thành ✓ done
- Auto-cập nhật qua SSE không cần refresh

- [ ] **Step 4: Click vào job done**

Expected: panel phải hiển thị title, status, nút Copy / Preview / Download, transcript text.

- [ ] **Step 5: Test Copy**

Bấm "Copy". Expected: toast "Đã copy!" hiện 2s. Paste vào editor khác, thấy nội dung transcript.

- [ ] **Step 6: Test Preview**

Bấm "Preview". Expected: modal mở toàn màn hình với transcript. Bấm × hoặc Esc hoặc click ngoài để đóng.

- [ ] **Step 7: Test Download .txt**

Bấm "Download ▼" → ".txt". Expected: file `.txt` tải về với tên `<slug>.txt`, nội dung đúng.

- [ ] **Step 8: Test Download .srt**

Bấm "Download ▼" → ".srt". Expected: file `.srt` tải về, mở bằng text editor thấy format:
```
1
00:00:00,000 --> 00:00:01,000
First line
```

- [ ] **Step 9: Test playlist**

Paste `https://www.youtube.com/playlist?list=PLrAXtmRdnEQy6nuLMHjMZOz59Oq8B9bAk` (playlist test nhỏ).
Expected: nhiều job xuất hiện trong sidebar, xử lý tuần tự 1 cái 1.

- [ ] **Step 10: Test URL không hợp lệ**

Paste `https://example.com/abc`. Expected: alert "URL không hợp lệ..." không tạo job.

- [ ] **Step 11: Test restart server**

Tắt server (Ctrl+C), khởi động lại `npm start`. Mở browser.
Expected: danh sách job được giữ nguyên, các job `done` vẫn có thể click xem transcript.

- [ ] **Step 12: Test mobile view**

Mở DevTools, set viewport < 768px. Expected: sidebar ẩn, có nút toggle (chưa cài đặt, OK để TODO).

- [ ] **Step 13: Commit final**

```bash
git status  # kiểm tra có gì chưa commit
git log --oneline  # xem lại lịch sử
# Nếu có thay đổi cuối cùng:
git add -A
git commit -m "chore: manual testing complete"
```

---

## Done!

Sau task 20, dự án đã hoàn thành MVP. Có thể:
- Thêm tính năng (xem "Mở rộng trong tương lai" trong spec)
- Cải thiện CSS / responsive
- Thêm test cases
- Deploy lên server
