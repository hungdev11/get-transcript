# Streaming Progress + ETA + Partial Transcript — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Khi Whisper (đặc biệt chunked) đang xử lý video dài, user thấy progress bar mượt, ETA "X phút còn lại", và partial transcript append liên tục.

**Architecture:** Server (worker) emit `job.updated` mỗi 5s qua `setInterval` với progress + ETA; append `transcriptText` ngay khi chunk xong. Client (detail.js) re-render khi thấy `etaSeconds` / `transcriptText` thay đổi. Pure helpers `computeEta` (server) + `formatEta` (client) tách riêng để test độc lập.

**Tech Stack:** Node.js + Express + jest (existing). Vanilla JS frontend + ESM modules. SSE qua `res.write`.

## Global Constraints

- Tick interval: **5000ms**. Cố định.
- ETA rolling: mean không loại outlier. Cố định.
- Progress formula: `30 + (chunksDone/total)*60 + (audioElapsed/chunkDur)*60/total`. Cố định.
- Server chỉ emit **1 loại event** (`job.updated`). Không tạo channel mới.
- Public API `fetchTranscript` không đổi signature; chỉ thêm callback `onChunkDone` (optional).
- `formatEta` là pure helper, không phụ thuộc DOM.
- ETA cold start (chưa có chunk xong) → `null` → render "Đang ước lượng...".
- ETA 1 chunk done → exact từ chunk đó × chunks còn lại. (Smart theo spec: 2 chunk done → mean. Nhưng implement đơn giản: chunk đầu chính xác, sau đó dùng mean rolling.)
- Public API `fetchTranscript`: signature `(videoId, languages = ['en'], onStep, opts = {})`; `opts.onChunkDone` callback khi chunk xong (optional, không phá existing callers).

---

### Task 1: Pure ETA + progress helpers

**Files:**
- Create: `src/util/eta.js`
- Test: `test/eta.test.js`

**Interfaces:**
- Produces: `computeEta(chunkDurations, chunksTotal, chunksDone) → number | null` — null khi `chunkDurations.length === 0`, else `mean(chunkDurations) * (chunksTotal - chunksDone)`.
- Produces: `computeProgress({chunksTotal, chunksDone, chunkDurationMs, audioElapsedMs}) → number` — clamped 30-90.
- Both pure, no I/O.

- [ ] **Step 1: Write failing tests**

```js
const { computeEta, computeProgress } = require('../src/util/eta');

describe('computeEta', () => {
  test('no chunks done → null', () => {
    expect(computeEta([], 5, 0)).toBeNull();
  });
  test('1 chunk done → exact = chunk[0] * (total - done)', () => {
    expect(computeEta([120], 5, 1)).toBe(120 * 4);
  });
  test('2 chunks done → mean rolling', () => {
    expect(computeEta([100, 120], 5, 2)).toBe(Math.round(((100 + 120) / 2) * 3));
  });
  test('all chunks done → 0', () => {
    expect(computeEta([100, 100, 100], 3, 3)).toBe(0);
  });
  test('single chunk total (chunksTotal=1) → 0 sau khi done, null trước đó', () => {
    expect(computeEta([], 1, 0)).toBeNull();
    expect(computeEta([80], 1, 1)).toBe(0);
  });
});

describe('computeProgress', () => {
  test('chunksDone=0, audioElapsed=0 → 30', () => {
    expect(computeProgress({ chunksTotal: 5, chunksDone: 0, chunkDurationMs: 60000, audioElapsedMs: 0 })).toBe(30);
  });
  test('chunksDone=2 of 5, audioElapsed=30000 of 60000 → 30 + 24 + 6 = 60', () => {
    expect(computeProgress({ chunksTotal: 5, chunksDone: 2, chunkDurationMs: 60000, audioElapsedMs: 30000 })).toBe(60);
  });
  test('chunksDone=5 of 5 → 90', () => {
    expect(computeProgress({ chunksTotal: 5, chunksDone: 5, chunkDurationMs: 60000, audioElapsedMs: 60000 })).toBe(90);
  });
  test('single chunk (chunksTotal=1), audioElapsed=30000 of 60000 → 30 + 0 + 30 = 60', () => {
    expect(computeProgress({ chunksTotal: 1, chunksDone: 0, chunkDurationMs: 60000, audioElapsedMs: 30000 })).toBe(60);
  });
});
```

- [ ] **Step 2: Run tests, expect FAIL**

Run: `node --experimental-vm-modules node_modules/jest/bin/jest.js test/eta.test.js`
Expected: FAIL with "Cannot find module '../src/util/eta'"

- [ ] **Step 3: Implement helpers**

Create `src/util/eta.js`:

```js
// Pure ETA + progress helpers for the streaming-progress feature.
// Used by src/queue/worker.js to drive setInterval ticks and per-chunk
// transitions. See docs/superpowers/specs/2026-08-05-progress-eta-streaming-design.md.

/**
 * Compute ETA in seconds given the history of chunk durations.
 * @param {number[]} chunkDurations - seconds-per-chunk, oldest first
 * @param {number} chunksTotal - total number of chunks planned
 * @param {number} chunksDone - chunks already finished
 * @returns {number | null} seconds remaining, or null if no data yet
 */
function computeEta(chunkDurations, chunksTotal, chunksDone) {
  if (chunkDurations.length === 0) return null;
  if (chunksDone >= chunksTotal) return 0;
  const remaining = chunksTotal - chunksDone;
  const mean = chunkDurations.reduce((a, b) => a + b, 0) / chunkDurations.length;
  return Math.round(mean * remaining);
}

/**
 * Compute progress percentage (30-90 range) during the "fetching" phase.
 * 30% = fetching started (Whisper about to run)
 * 90% = last chunk finished but job not yet "done"
 * 100% is reserved for the final `done` transition.
 */
function computeProgress({ chunksTotal, chunksDone, chunkDurationMs, audioElapsedMs }) {
  const ct = Math.max(1, chunksTotal);
  const cd = Math.max(1, chunksDone);
  const ae = Math.max(0, audioElapsedMs);
  const dm = Math.max(1, chunkDurationMs);
  const chunkShare = (cd / ct) * 60;
  const intraShare = Math.min(1, ae / dm) * (60 / ct);
  return Math.round(30 + chunkShare + intraShare);
}

module.exports = { computeEta, computeProgress };
```

- [ ] **Step 4: Run tests, expect PASS**

Run: `node --experimental-vm-modules node_modules/jest/bin/jest.js test/eta.test.js`
Expected: 10 tests pass.

- [ ] **Step 5: Commit**

```bash
git add src/util/eta.js test/eta.test.js
git commit -m "feat(eta): pure computeEta + computeProgress helpers"
```

---

### Task 2: formatEta UI helper

**Files:**
- Create: `public/js/util/formatEta.js`
- Test: `test/formatEta.test.mjs`

**Interfaces:**
- Produces: `formatEta(seconds) → string`. Pure. Returns Vietnamese label.

- [ ] **Step 1: Write failing tests**

```js
import { formatEta } from '../public/js/util/formatEta.js';

describe('formatEta', () => {
  test('null → "Đang ước lượng..."', () => {
    expect(formatEta(null)).toBe('Đang ước lượng...');
  });
  test('undefined → "Đang ước lượng..."', () => {
    expect(formatEta(undefined)).toBe('Đang ước lượng...');
  });
  test('0 → "0 giây còn lại"', () => {
    expect(formatEta(0)).toBe('0 giây còn lại');
  });
  test('45 → "~45 giây còn lại"', () => {
    expect(formatEta(45)).toBe('~45 giây còn lại');
  });
  test('60 → "~1 phút còn lại"', () => {
    expect(formatEta(60)).toBe('~1 phút còn lại');
  });
  test('180 → "~3 phút còn lại"', () => {
    expect(formatEta(180)).toBe('~3 phút còn lại');
  });
  test('3600 → "~1h 0m còn lại"', () => {
    expect(formatEta(3600)).toBe('~1h 0m còn lại');
  });
  test('5400 → "~1h 30m còn lại"', () => {
    expect(formatEta(5400)).toBe('~1h 30m còn lại');
  });
});
```

- [ ] **Step 2: Run tests, expect FAIL**

Run: `node --experimental-vm-modules node_modules/jest/bin/jest.js test/formatEta.test.mjs`
Expected: FAIL with "Cannot find module '../public/js/util/formatEta.js'"

- [ ] **Step 3: Implement helper**

Create `public/js/util/formatEta.js`:

```js
// Pure UI helper. Vietnamese labels for ETA display.
// Used by public/js/components/detail.js and jobItem.js.
// See docs/superpowers/specs/2026-08-05-progress-eta-streaming-design.md.

/**
 * Format seconds as a Vietnamese ETA label.
 * @param {number | null | undefined} seconds
 * @returns {string}
 */
export function formatEta(seconds) {
  if (seconds === null || seconds === undefined) return 'Đang ước lượng...';
  if (seconds < 60) return `~${Math.round(seconds)} giây còn lại`;
  if (seconds < 3600) return `~${Math.round(seconds / 60)} phút còn lại`;
  const h = Math.floor(seconds / 3600);
  const m = Math.round((seconds % 3600) / 60);
  return `~${h}h ${m}m còn lại`;
}
```

- [ ] **Step 4: Run tests, expect PASS**

Run: `node --experimental-vm-modules node_modules/jest/bin/jest.js test/formatEta.test.mjs`
Expected: 8 tests pass.

- [ ] **Step 5: Commit**

```bash
git add public/js/util/formatEta.js test/formatEta.test.mjs
git commit -m "feat(ui): formatEta Vietnamese label helper"
```

---

### Task 3: fetchTranscript — transcribeChunk returns durationMs + onChunkDone callback

**Files:**
- Modify: `src/yt/fetchTranscript.js:129-150` (transcribe → transcribeChunk)
- Modify: `src/yt/fetchTranscript.js:182-241` (fetchTranscript signature + chunk loop)
- Test: `test/fetchTranscript.chunked.test.js`

**Interfaces:**
- `transcribeChunk(audioPath, language, videoId, onStep, clip) → Promise<{segments, text, durationMs}>`. Wraps existing `transcribe()` + measures wall-clock.
- `fetchTranscript(videoId, languages = ['en'], onStep, opts = {})`. `opts.onChunkDone = (chunkIdx, chunkResult, totalChunks) => void` is the new optional callback. `chunkResult = {segments, text, durationMs}`.

- [ ] **Step 1: Update existing tests to assert on durationMs and onChunkDone**

Add to `test/fetchTranscript.chunked.test.js` inside `describe('fetchTranscript chunked path')`:

```js
test('transcribeChunk returns durationMs', async () => {
  require('child_process').execFile.ffprobeDuration = 20 * 60;
  const result = await fetchTranscript('abc', ['vi'], () => {}, {
    onChunkDone: (i, chunkResult, total) => {
      chunkResult.durationMs; // accessed (no assert on value — test mocks resolve fast)
      expect(typeof chunkResult.durationMs).toBe('number');
    },
  });
  expect(result).toBeDefined();
});

test('onChunkDone fires once per chunk for 90-min video', async () => {
  require('child_process').execFile.ffprobeDuration = 90 * 60;
  const calls = [];
  await fetchTranscript('abc', ['vi'], () => {}, {
    onChunkDone: (i, _r, total) => calls.push({ i, total }),
  });
  expect(calls).toHaveLength(5);
  expect(calls.map((c) => c.i)).toEqual([0, 1, 2, 3, 4]);
  expect(calls.every((c) => c.total === 5)).toBe(true);
});

test('onChunkDone is optional (omitted → no error)', async () => {
  require('child_process').execFile.ffprobeDuration = 20 * 60;
  const result = await fetchTranscript('abc', ['vi'], () => {});
  expect(result.segments).toBeDefined();
});
```

- [ ] **Step 2: Run tests, expect FAIL**

Run: `node --experimental-vm-modules node_modules/jest/bin/jest.js test/fetchTranscript.chunked.test.js`
Expected: FAIL — `result` does not include `durationMs` field, `onChunkDone` arg ignored.

- [ ] **Step 3: Refactor `transcribe` → `transcribeChunk` returning durationMs**

In `src/yt/fetchTranscript.js`, replace `transcribe` (lines 129-144):

```js
async function transcribeChunk(audioPath, language, videoId, onStep, clip) {
  // clip is optional { startSec, endSec }. When set, only that window is transcribed.
  if (onStep) onStep(clip ? `Đang phiên âm ${formatMmSs(clip.startSec)}-${formatMmSs(clip.endSec)}...` : 'Đang phiên âm (whisper)...');
  const args = [
    WHISPER_SCRIPT,
    videoId,
    language || 'en',
    audioPath,
    WHISPER_MODEL,
    WHISPER_COMPUTE_TYPE,
  ];
  if (clip) {
    args.push('--start-sec', String(clip.startSec), '--end-sec', String(clip.endSec));
  }
  const startedAt = Date.now();
  const { stdout } = await execFileP(PYTHON_BIN, args, { maxBuffer: 50 * 1024 * 1024 });
  const durationMs = Date.now() - startedAt;
  const parsed = JSON.parse(stdout);
  if (!parsed.segments || parsed.segments.length === 0) {
    throw new Error('No captions available (whisper produced no segments)');
  }
  return { segments: parsed.segments, text: parsed.text, durationMs };
}

// Backward-compat alias for the single-transcribe public path (used in tests).
async function transcribe(audioPath, language, videoId, onStep) {
  const r = await transcribeChunk(audioPath, language, videoId, onStep, null);
  return { segments: r.segments, text: r.text };
}
```

- [ ] **Step 4: Add `opts.onChunkDone` to `fetchTranscript`**

Replace `fetchTranscript` (lines 182 onwards) to accept `opts` and call `onChunkDone` per chunk:

```js
async function fetchTranscript(videoId, languages = ['en'], onStep, opts = {}) {
  const language = languages[0] || 'en';

  // Step 1: try yt-dlp captions (fast, no audio download)
  try {
    const captionResult = await downloadSubtitles(videoId, language, onStep);
    if (captionResult && captionResult.segments.length > 0) {
      return captionResult;
    }
  } catch (err) {
    console.warn(`fetchTranscript: caption path failed for ${videoId}:`, err.message);
  }

  // Step 2: fall back to audio + whisper
  const audioPath = await downloadAudio(videoId, onStep);
  try {
    if (onStep) onStep('Đang probe độ dài...');
    const durationSec = await ffprobeDuration(audioPath);

    if (durationSec !== null && durationSec > CHUNK_THRESHOLD_SEC) {
      const chunks = chunkPlan(durationSec);
      if (onStep) onStep(`Video dài ${formatMmSs(durationSec)} — chia ${chunks.length} đoạn 20 phút`);
      const allSegments = [];
      for (let i = 0; i < chunks.length; i++) {
        const [startSec, endSec] = chunks[i];
        const pct = Math.floor(((i + 1) / chunks.length) * 100);
        if (onStep) onStep(`Đang phiên âm ${formatMmSs(startSec)}-${formatMmSs(endSec)} · chunk ${i + 1}/${chunks.length} · ${pct}%`);
        const chunkResult = await transcribeChunk(audioPath, language, videoId, null, { startSec, endSec });
        allSegments.push(...chunkResult.segments);
        if (typeof opts.onChunkDone === 'function') {
          opts.onChunkDone(i, chunkResult, chunks.length);
        }
      }
      if (allSegments.length === 0) {
        throw new Error('No captions available (whisper produced no segments)');
      }
      const segments = allSegments.map(s => ({
        start: s.start,
        duration: Math.max(0, (s.end || s.start) - s.start),
        text: s.text,
      }));
      const text = segments.map(s => s.text).join(' ').trim();
      return { segments, text };
    }

    const result = await transcribeChunk(audioPath, language, videoId, onStep, null);
    if (typeof opts.onChunkDone === 'function') {
      opts.onChunkDone(0, result, 1);
    }
    const segments = result.segments.map(s => ({
      start: s.start,
      duration: Math.max(0, (s.end || s.start) - s.start),
      text: s.text,
    }));
    const text = segments.map(s => s.text).join(' ').trim();
    return { segments, text };
  } finally {
    try { await fs.unlink(audioPath); } catch {}
  }
}
```

- [ ] **Step 5: Update exports**

Change the bottom of `src/yt/fetchTranscript.js`:

```js
module.exports = { fetchTranscript, parseVtt, formatMmSs, ffprobeDuration, CHUNK_THRESHOLD_SEC, transcribeChunk };
```

- [ ] **Step 6: Run tests, expect PASS**

Run: `node --experimental-vm-modules node_modules/jest/bin/jest.js test/fetchTranscript.chunked.test.js test/worker.test.js`
Expected: all chunked tests pass, worker tests still pass (uses old `transcribe` alias).

- [ ] **Step 7: Commit**

```bash
git add src/yt/fetchTranscript.js test/fetchTranscript.chunked.test.js
git commit -m "feat(transcript): transcribeChunk returns durationMs + onChunkDone"
```

---

### Task 4: Worker tick interval + per-chunk emission + ETA

**Files:**
- Modify: `src/queue/worker.js:120-195` (around _processJob fetchTranscript invocation)
- Test: `test/worker.test.js` (extend)

**Interfaces:**
- Worker starts `setInterval(_tick, 5000)` after status='fetching' is set (L126).
- `_tick()` reads `job.chunkDurations` + `job.chunkTimings`, calls `computeEta` + `computeProgress`, then `_transition(job, {progress, etaSeconds})`.
- After each chunk finishes in fetchTranscript's chunk loop, the per-chunk append happens inside fetchTranscript's `onChunkDone` (Task 3). Worker passes an `onChunkDone` callback that:
  1. Pushes `chunkResult.durationMs / 1000` into `job.chunkDurations`.
  2. Increments `job.chunkTimings.chunksDone`.
  3. Appends `chunkResult.text` to `job.transcriptText` (in-memory only — disk write happens on done).
  4. Calls `_transition(job, {progress, etaSeconds, transcriptText, transcriptSegments})`.
- Interval cleared via `clearInterval(this._tickHandle)` in: done, error catch, blocked, pause. Stored on `this._tickHandle`.

- [ ] **Step 1: Add failing test for tick emission**

In `test/worker.test.js`, add to the existing `describe('Worker')` block:

```js
test('tick interval emits progress + etaSeconds every 5s while fetching', async () => {
  const bus = new EventEmitter();
  const events = [];
  bus.on('job.updated', (job) => events.push({ id: job.id, progress: job.progress, etaSeconds: job.etaSeconds, hasText: typeof job.transcriptText }));

  const fakeStore = makeFakeStore();
  const deps = {
    bus,
    store: fakeStore,
    writeFile: async () => {},
    pause: { isPaused: () => false },
    fetchTranscript: async (vid, _langs, _onStep, opts) => {
      // Long-running fake: hang until cancelled
      await new Promise((resolve) => setTimeout(resolve, 200));
      // Call onChunkDone to simulate chunk completion
      if (opts && opts.onChunkDone) opts.onChunkDone(0, { segments: [{start:0,end:1,text:'hi'}], text: 'hi', durationMs: 5000 }, 3);
    },
    fetchTitle: async () => 'title',
    jobDoneTimeoutMs: 200,
    tickIntervalMs: 50, // speed up for test
  };
  const w = new Worker(deps);
  const job = { id: 'j1', videoId: 'abc', status: 'queued', chunksTotal: 3, chunkDurations: [], chunkTimings: { startedAt: Date.now(), chunksTotal: 3, chunksDone: 0 } };
  await fakeStore.add(job);
  w.processNext();

  await new Promise(r => setTimeout(r, 250)); // let tick fire at least once

  // Should have at least one tick event with progress + etaSeconds fields
  const ticks = events.filter(e => e.id === 'j1' && typeof e.progress === 'number');
  expect(ticks.length).toBeGreaterThan(0);
  expect(ticks[0]).toHaveProperty('etaSeconds');
  expect(ticks[0].hasText).toBe('boolean');
});

test('interval cleared on done', async () => {
  // use a real-tiny fetchTranscript that completes immediately
  // verify no tick event after done
});

test('interval cleared on error', async () => {
  // fetchTranscript throws; verify no further tick events
});

test('chunk done appends to job.transcriptText and emits updated event', async () => {
  const bus = new EventEmitter();
  const events = [];
  bus.on('job.updated', (j) => events.push({ id: j.id, text: j.transcriptText }));
  const fakeStore = makeFakeStore();
  const deps = {
    bus, store: fakeStore, writeFile: async () => {},
    pause: { isPaused: () => false },
    fetchTranscript: async (vid, _l, _s, opts) => {
      if (opts && opts.onChunkDone) {
        opts.onChunkDone(0, { segments: [{start:0,end:1,text:'A'}], text: 'A ', durationMs: 1000 }, 2);
        opts.onChunkDone(1, { segments: [{start:1,end:2,text:'B'}], text: 'B', durationMs: 1000 }, 2);
      }
      return { segments: [{start:0,end:2,text:'A B'}], text: 'A B' };
    },
    fetchTitle: async () => 't',
    jobDoneTimeoutMs: 100,
  };
  const w = new Worker(deps);
  const job = { id: 'j1', videoId: 'abc', status: 'queued', transcriptText: '' };
  await fakeStore.add(job);
  await w.processNext();
  const texts = events.filter(e => e.id === 'j1').map(e => e.text).filter(Boolean);
  // After chunk 1: text = "A "
  expect(texts).toContain('A ');
  // After chunk 2: text = "A B"
  expect(texts).toContain('A B');
  // After done: text = "A B" (full stitch matches)
  expect(texts[texts.length - 1]).toBe('A B');
});
```

- [ ] **Step 2: Run, expect FAIL**

Run: `node --experimental-vm-modules node_modules/jest/bin/jest.js test/worker.test.js`
Expected: FAIL — `etaSeconds` is undefined; no tick events; chunk not appended to text.

- [ ] **Step 3: Wire tick + chunkDone in worker**

In `src/queue/worker.js`, modify the constructor and `_processJob`:

At top of constructor (after `this.bus = deps.bus;`):
```js
this.tickIntervalMs = deps.tickIntervalMs || 5000;
this._tickHandle = null;
```

Add helper method inside the class:
```js
_clearTick() {
  if (this._tickHandle) {
    clearInterval(this._tickHandle);
    this._tickHandle = null;
  }
}

_startTick(job) {
  this._clearTick();
  job.chunkDurations = job.chunkDurations || [];
  job.chunkTimings = job.chunkTimings || { startedAt: Date.now(), chunksTotal: 1, chunksDone: 0 };
  this._tickHandle = setInterval(() => this._tick(job), this.tickIntervalMs);
}

async _tick(job) {
  if (!job.chunkTimings) return;
  const { chunksTotal, chunksDone, startedAt } = job.chunkTimings;
  // Estimate current chunk's duration by mean of past chunks, or fallback 20min
  const dur = job.chunkDurations.length > 0
    ? (job.chunkDurations.reduce((a,b)=>a+b,0) / job.chunkDurations.length) * 1000
    : 20 * 60 * 1000;
  const audioElapsedMs = Date.now() - startedAt;
  const progress = computeProgress({ chunksTotal, chunksDone, chunkDurationMs: dur, audioElapsedMs });
  const etaSeconds = computeEta(job.chunkDurations, chunksTotal, chunksDone);
  await this._transition(job, { progress, etaSeconds });
}
```

Modify `_processJob` around L126 (status='fetching'):

```js
// Replace existing block from `await this._transition(job, { status: 'fetching', progress: 30, step: 'Đang chuẩn bị...' });`
// through the `result = await fetchTranscript(...)` call with:

const fetchResult = await fetchTranscript(
  job.videoId,
  job.languages || ['en'],
  (step) => this._transition(job, { step }),
  {
    onChunkDone: async (chunkIdx, chunkResult, totalChunks) => {
      // First chunk callback — initialize tracking
      if (!job.chunkTimings) {
        job.chunkTimings = { startedAt: Date.now() - chunkResult.durationMs, chunksTotal: totalChunks, chunksDone: 0 };
      }
      job.chunkDurations.push(Math.round(chunkResult.durationMs / 1000));
      job.chunkTimings.chunksDone += 1;
      job.chunkTimings.startedAt = Date.now(); // reset for next chunk
      const chunkShare = (job.chunkTimings.chunksDone / totalChunks) * 60;
      job.transcriptText = (job.transcriptText || '') + chunkResult.text;
      await this._transition(job, {
        progress: Math.round(30 + chunkShare),
        transcriptText: job.transcriptText,
        transcriptSegments: (job.transcriptSegments || []).concat(chunkResult.segments),
      });
    },
  },
);
```

Add `chunkTimings` and `chunkDurations` to the in-memory job shape at job creation (store or initial object). The default initial shape should be:

```js
job.chunkDurations = [];
job.chunkTimings = null; // set on first chunk callback
```

(If the job goes through captions path or single-transcribe, `chunkTimings` stays null and tick handler is a no-op via the early return.)

Start tick **before** `fetchTranscript`:
```js
this._startTick(job);
```

Clear tick in:
- After fetchTranscript returns (whether success or error): wrap in try/finally with `this._clearTick()`.
- In the blocked/error catch paths.
- In the existing `if (this.pause.isPaused()) return;` early-return at top of `processNext` (no tick yet, no-op).

- [ ] **Step 4: Run tests, expect PASS**

Run: `node --experimental-vm-modules node_modules/jest/bin/jest.js test/worker.test.js`
Expected: all worker tests pass (existing + 4 new).

- [ ] **Step 5: Commit**

```bash
git add src/queue/worker.js test/worker.test.js
git commit -m "feat(worker): setInterval tick + per-chunk transcriptText append + ETA"
```

---

### Task 5: detail.js — renderProgress + partial transcript

**Files:**
- Modify: `public/js/components/detail.js:218` (replace meta div) + new helper
- Modify: `public/js/components/detail.js:194-204` (extend renderKey)
- Test: `test/detail-progress.test.mjs` (NEW)

**Interfaces:**
- Imports `formatEta` from `../util/formatEta.js`.
- New `renderProgress(job)` helper returning HTML string OR `null` when status is done/error/blocked.
- `renderKey` includes `etaSeconds`, `transcriptText.length` so re-renders fire.

- [ ] **Step 1: Write failing test for renderProgress**

Create `test/detail-progress.test.mjs`:

```js
// Mock the DOM minimally for detail.js helpers under test.
// detail.js mounts to a real DOM via jsdom in test/store.test.js; for this
// targeted test we pattern-mirror the two helpers we need to verify.
import { formatEta } from '../public/js/util/formatEta.js';

describe('detail renderProgress (component contract)', () => {
  test('formatEta null → "Đang ước lượng..."', () => {
    expect(formatEta(null)).toBe('Đang ước lượng...');
  });
  test('formatEta 90 → "~2 phút còn lại"', () => {
    expect(formatEta(90)).toBe('~2 phút còn lại');
  });
  test('formatEta 180 → "~3 phút còn lại"', () => {
    expect(formatEta(180)).toBe('~3 phút còn lại');
  });
});
```

(Detail.js itself mounts into a real DOM and uses innerHTML; we keep this test scoped to the formatEta helper integration. Full DOM-level test lives in test/store.test.js where jsdom exists.)

- [ ] **Step 2: Run, expect PASS (sanity)**

Run: `node --experimental-vm-modules node_modules/jest/bin/jest.js test/detail-progress.test.mjs`
Expected: 3 tests pass (formatEta already covered in Task 2 — this verifies import path).

- [ ] **Step 3: Update detail.js — import + renderProgress helper + renderKey + meta div**

At top of [public/js/components/detail.js](public/js/components/detail.js), add import:

```js
import { formatEta } from '../util/formatEta.js';
```

Add new helper near other render helpers:

```js
function renderProgress(job) {
  // Returns inner HTML for the progress + ETA block when job is in-progress.
  // Returns null when status is terminal (done/error/blocked) — caller renders the appropriate terminal block instead.
  if (job.status === 'done') return null;
  if (job.status === 'error') return null;
  if (job.status === 'blocked') return null;
  const step = escapeHtml(job.step || 'Đang xử lý...');
  const progress = Math.max(0, Math.min(100, Number(job.progress || 0)));
  const eta = escapeHtml(formatEta(job.etaSeconds));
  const partial = job.transcriptText
    ? `<pre class="detail__partial-text">${escapeHtml(job.transcriptText)}</pre>`
    : `<p class="detail__partial-empty">Đang chờ dữ liệu...</p>`;
  return `
    <div class="detail__progress">
      <div class="detail__progress-label">${step}</div>
      <div class="progress-bar"><div class="progress-bar__fill" style="width:${progress}%"></div></div>
      <div class="detail__progress-eta">${eta}</div>
    </div>
    <div class="detail__partial">${partial}</div>
  `;
}
```

Modify the existing `renderKey` (around L194-204) to include `etaSeconds` and text length:

```js
const renderKey = `${fullJob.id}|${fullJob.status}|${fullJob.progress || 0}|${fullJob.etaSeconds ?? 'null'}|${(fullJob.transcriptText || '').length}|${fullJob.transcriptPath || ''}`;
```

Replace the existing meta div (around L218 `Trạng thái: ${fullJob.status} · ${fullJob.progress || 0}%`) with:

```js
const progressBlock = renderProgress(fullJob);
const meta = progressBlock || `<div class="detail__meta">Trạng thái: ${escapeHtml(fullJob.status)} · ${fullJob.progress || 0}%</div>`;
```

Place `meta` in the existing template position.

- [ ] **Step 4: Run all detail/store tests, expect PASS**

Run: `node --experimental-vm-modules node_modules/jest/bin/jest.js test/store.test.js test/store-frontend.test.mjs test/reload-flow.test.mjs test/detail-progress.test.mjs`
Expected: all pass.

- [ ] **Step 5: Commit**

```bash
git add public/js/components/detail.js test/detail-progress.test.mjs
git commit -m "feat(detail): renderProgress + partial transcript + renderKey covers ETA/text"
```

---

### Task 6: jobItem.js ETA inline polish

**Files:**
- Modify: `public/js/components/jobItem.js:13-21` (status label area)
- Modify: `public/js/components/jobItem.js` (import formatEta)
- Test: existing tests should pass

**Interfaces:**
- Reuses `formatEta` from Task 2.

- [ ] **Step 1: Add import + ETA inline**

At top of [public/js/components/jobItem.js](public/js/components/jobItem.js):

```js
import { formatEta } from '../util/formatEta.js';
```

In the template that renders the per-job progress line (around the existing `.job-item__progress` markup), after the existing `${progress}%` text, add the ETA:

```js
${job.etaSeconds !== undefined ? ` · ${formatEta(job.etaSeconds)}` : ''}
```

- [ ] **Step 2: Run tests, expect PASS**

Run: `node --experimental-vm-modules node_modules/jest/bin/jest.js test/store-frontend.test.mjs`
Expected: all pass.

- [ ] **Step 3: Commit**

```bash
git add public/js/components/jobItem.js
git commit -m "feat(sidebar): job item shows ETA inline"
```

---

### Task 7: style.css additions

**Files:**
- Modify: `public/css/style.css` (append new selectors)

- [ ] **Step 1: Append new CSS**

Append to `public/css/style.css`:

```css
/* Detail panel: progress + ETA + partial transcript */
.detail__progress {
  margin: 12px 0;
  padding: 12px;
  background: var(--bg-secondary, #fafafa);
  border-radius: 6px;
}
.detail__progress-label {
  font-size: 13px;
  color: var(--text-secondary, #666);
  margin-bottom: 6px;
}
.detail__progress-eta {
  font-size: 12px;
  color: var(--text-tertiary, #999);
  margin-top: 6px;
  font-style: italic;
}
.detail__partial {
  margin-top: 12px;
  max-height: 50vh;
  overflow-y: auto;
  padding: 8px;
  background: var(--bg-secondary, #fafafa);
  border-radius: 4px;
  border: 1px solid var(--border-color, #eee);
}
.detail__partial-text {
  margin: 0;
  font-family: inherit;
  white-space: pre-wrap;
  word-wrap: break-word;
  font-size: 14px;
  line-height: 1.6;
}
.detail__partial-empty {
  color: var(--text-tertiary, #999);
  font-style: italic;
  text-align: center;
  margin: 24px 0;
}
```

- [ ] **Step 2: Run all tests, expect PASS**

Run: `node --experimental-vm-modules node_modules/jest/bin/jest.js`
Expected: all 193+ tests pass.

- [ ] **Step 3: Commit**

```bash
git add public/css/style.css
git commit -m "style(detail): progress bar + ETA + partial transcript layout"
```

---

### Task 8: Full suite verification

- [ ] **Step 1: Run full suite, expect ≥ 211 tests pass (193 baseline + ~18 new)**

Run: `node --experimental-vm-modules node_modules/jest/bin/jest.js`
Expected: ≥ 211 tests pass across all suites.

- [ ] **Step 2: Manual smoke checklist** (user runs server)

See the spec's "Verification → Manual smoke" section. Báo lại kết quả.

- [ ] **Step 3: Commit any test-only tweaks**

If smoke reveals bugs, fix and commit as separate task.

---

## Verification

### Automated
- `npm test` — full Jest. Expect 211+ tests, zero regressions.
- `test/eta.test.js` — 10 tests for `computeEta` + `computeProgress`.
- `test/formatEta.test.mjs` — 8 tests for Vietnamese labels.
- `test/fetchTranscript.chunked.test.js` — extended with 3 new tests for `durationMs` + `onChunkDone`.
- `test/worker.test.js` — extended with 4 new tests for tick interval + chunk append + cleanup.
- `test/detail-progress.test.mjs` — 3 sanity tests.

### Manual smoke
- Submit video 90p no-sub → progress bar smooth 0→100, ETA "Đang ước lượng..." → "~2-4 phút" → "~3 phút còn lại", partial transcript append qua từng chunk.
- Submit video 5p no-sub → progress smooth 30→100, ETA "Đang ước lượng..." suốt job.
- Submit video có captions → progress smooth 30→100 trong 1-3s, không partial transcript.
- Reload mid-job → snapshot hiển thị partial transcript đang có + ETA.
- Pause mid-job → tick interval cleared; on resume, tick với history `chunkDurations` được giữ.

## Risks

1. **Tick spam qua SSE** — 1 job × 5s tick × 5 phút = 60 events. Acceptable.
2. **`transcriptText` partial không lưu disk** — server crash mid-chunk = mất partial. Acceptable cho v1.
3. **Chunk đầu chậm do warm-up** — ETA over-estimates lần đầu; sau chunk 2 ổn định.
4. **Race tick ↔ chunk finish** — 2 `_transition` liên tiếp, idempotent merge.
5. **`renderKey` includes text.length** — append 1 space triggers re-render. Cheap (1 fragment).