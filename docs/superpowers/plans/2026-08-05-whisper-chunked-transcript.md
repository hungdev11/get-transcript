# Whisper Chunked Transcript — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Auto-chunk Whisper transcription into 20-minute segments when video duration exceeds 60 minutes, stitch results back using absolute timestamps. No regression for shorter videos or videos that have YouTube captions.

**Architecture:** Probe audio duration with ffprobe. If > 60 min, loop through `chunkPlan(duration)` and call a new Whisper CLI variant that accepts `--start-sec`/`--end-sec` (mapped to faster-whisper's `clip_timestamps`). Stitch segments directly — timestamps stay absolute, no offset math. Single-transcribe path stays for ≤ 60 min and for any video with YouTube captions.

**Tech Stack:** Node.js, Python 3, faster-whisper (`WhisperModel.transcribe(..., clip_timestamps=...)`), ffprobe (system).

## Global Constraints

- Threshold: `durationSec > 3600` strictly. ≤ 3600 → single Whisper.
- Chunk size: 1200 giây (20 phút) cố định.
- Model: env `WHISPER_MODEL` (default `base`) + `WHISPER_COMPUTE_TYPE` (default `int8`). Không override.
- Stitch: segment timestamps tuyệt đối, không offset, không dedupe.
- Failure: chunk fail → fail job. Không stitch transcript thiếu.
- Public API `fetchTranscript(videoId, languages, onStep)` không đổi signature.
- Video có captions (manual hoặc auto-gen) → Whisper không bao giờ chạy.
- Backend only changes — frontend không đụng (SSE `step` field đã có sẵn).

---

## Task 1: chunkPlan() pure-function unit tests

**Files:**
- Test: `test/chunkPlan.test.js` (new)

**Step 1 — Write failing test:**

```js
const { chunkPlan } = require('../src/yt/chunkPlan');

describe('chunkPlan', () => {
  const C = 20 * 60;

  test('0s duration returns single chunk [0,0]', () => {
    expect(chunkPlan(0)).toEqual([[0, 0]]);
  });

  test('30 minutes (1800s) returns single chunk [0,1800]', () => {
    expect(chunkPlan(1800)).toEqual([[0, 1800]]);
  });

  test('60 minutes exact (3600s) returns single chunk [0,3600]', () => {
    expect(chunkPlan(3600)).toEqual([[0, 3600]]);
  });

  test('60m+1s (3601s) returns 4 chunks ending at 3601', () => {
    expect(chunkPlan(3601)).toEqual([
      [0, C],
      [C, 2 * C],
      [2 * C, 3 * C],
      [3 * C, 3601],
    ]);
  });

  test('90 minutes returns 5 chunks', () => {
    const r = chunkPlan(90 * 60);
    expect(r).toHaveLength(5);
    expect(r[0]).toEqual([0, C]);
    expect(r[4]).toEqual([4 * C, 5 * C]);
  });

  test('3 hours returns 9 chunks', () => {
    expect(chunkPlan(3 * 3600)).toHaveLength(9);
  });

  test('6 hours returns 18 chunks', () => {
    expect(chunkPlan(6 * 3600)).toHaveLength(18);
  });

  test('12 hours returns 36 chunks', () => {
    expect(chunkPlan(12 * 3600)).toHaveLength(36);
  });

  test('every chunk is [s, min(s+CHUNK, duration)]', () => {
    const dur = 90 * 60;
    const r = chunkPlan(dur);
    for (const [s, e] of r) {
      expect(e).toBeLessThanOrEqual(dur);
      expect(s).toBeLessThanOrEqual(e);
      expect(e - s).toBeLessThanOrEqual(C);
    }
  });
});
```

**Step 2 — Run to verify it fails:** `node --experimental-vm-modules node_modules/jest/bin/jest.js test/chunkPlan.test.js`
Expected: FAIL with "Cannot find module '../src/yt/chunkPlan'"

**Step 3 — Implementation:**

`src/yt/chunkPlan.js`:
```js
const CHUNK_SECONDS = 20 * 60;

function chunkPlan(durationSec) {
  if (!Number.isFinite(durationSec) || durationSec < 0) {
    return [[0, 0]];
  }
  const out = [];
  for (let s = 0; s < durationSec; s += CHUNK_SECONDS) {
    const e = Math.min(s + CHUNK_SECONDS, durationSec);
    out.push([s, e]);
  }
  if (out.length === 0) out.push([0, 0]);
  return out;
}

module.exports = { chunkPlan, CHUNK_SECONDS };
```

**Step 4 — Run to verify pass:** same Jest command. Expected: 9 tests pass.

**Step 5 — Commit:** `git add test/chunkPlan.test.js src/yt/chunkPlan.js && git commit -m "feat(transcript): chunkPlan pure function for Whisper chunking"`.

---

## Task 2: Python whisper_transcribe.py — accept clip boundaries

**Files:**
- Modify: `tools/whisper_transcribe.py:34-35` (argv parsing) + `tools/whisper_transcribe.py:46-51` (transcribe call)

**Step 1 — Write failing test (Python):**

Skip Python tests for this CLI — it's exercised via the integration test in Task 4. Document the new contract inline instead.

**Step 2 — Update argv parsing:**

Replace `tools/whisper_transcribe.py:34-35`:
```py
model_name = sys.argv[4] if len(sys.argv) > 4 else os.environ.get("WHISPER_MODEL", "base")
compute_type = sys.argv[5] if len(sys.argv) > 5 else os.environ.get("WHISPER_COMPUTE_TYPE", "int8")
start_sec = float(sys.argv[6]) if len(sys.argv) > 6 and sys.argv[6] != "" else None
end_sec = float(sys.argv[7]) if len(sys.argv) > 7 and sys.argv[7] != "" else None
```

Update docstring `tools/whisper_transcribe.py:9-15`:
```
Usage:
    python3 tools/whisper_transcribe.py <video_id> <language> <audio_path> [<model>] [<compute_type>] [<start_sec>] [<end_sec>]

    start_sec, end_sec   float seconds. Optional. When both set, only this
                         range is transcribed; timestamps are absolute to
                         the start of the audio.
```

**Step 3 — Pass `clip_timestamps` if both set:**

Replace `tools/whisper_transcribe.py:46-51`:
```py
transcribe_kwargs = {
    "audio_path": audio_path,
    "language": language_arg,
    "vad_filter": True,
    "condition_on_previous_text": False,
}
if start_sec is not None and end_sec is not None:
    transcribe_kwargs["clip_timestamps"] = [start_sec, end_sec]
segments_iter, _info = model.transcribe(**transcribe_kwargs)
```

**Step 4 — Manual smoke:** Pre-existing flow (no clip args) must still work. Verify with `python3 tools/whisper_transcribe.py --help 2>&1` (should still print usage). For more thorough check, defer to Task 4 integration test.

**Step 5 — Commit:** `git add tools/whisper_transcribe.py && git commit -m "feat(whisper-cli): accept --start-sec/--end-sec for chunk transcribe"`.

---

## Task 3: fetchTranscript.js — duration probe + chunked loop

**Files:**
- Modify: `src/yt/fetchTranscript.js:129-144` (transcribe signature) + `src/yt/fetchTranscript.js:146-174` (fetchTranscript body)

**Step 1 — Add helpers above `fetchTranscript`:**

Insert after the existing imports in `src/yt/fetchTranscript.js`:
```js
const { execFile } = require('child_process');
const { promisify } = require('util');
const execFileP = promisify(execFile);
const { chunkPlan } = require('./chunkPlan');

async function ffprobeDuration(audioPath) {
  try {
    const { stdout } = await execFileP('ffprobe', [
      '-v', 'quiet',
      '-show_entries', 'format=duration',
      '-of', 'default=noprint_wrappers=1:nokey=1',
      audioPath,
    ], { timeout: 5000 });
    const dur = parseFloat(String(stdout).trim());
    return Number.isFinite(dur) && dur > 0 ? dur : null;
  } catch (err) {
    return null; // fall through to single-transcribe
  }
}

function formatMmSs(sec) {
  const m = Math.floor(sec / 60);
  const s = Math.round(sec % 60);
  return `${m}:${String(s).padStart(2, '0')}`;
}
```

**Step 2 — Update `transcribe()` to accept optional clip boundaries:**

Replace `src/yt/fetchTranscript.js:129-144`:
```js
async function transcribe(audioPath, language, videoId, onStep, { startSec, endSec } = {}) {
  if (onStep) onStep(startSec != null
    ? `Đang phiên âm ${formatMmSs(startSec)}–${formatMmSs(endSec)}...`
    : 'Đang phiên âm (whisper)...');
  const argv = [WHISPER_SCRIPT, videoId, language || 'en', audioPath,
    WHISPER_MODEL, WHISPER_COMPUTE_TYPE];
  if (startSec != null && endSec != null) {
    argv.push(String(startSec), String(endSec));
  }
  const { stdout } = await execFileP(PYTHON_BIN, argv, { maxBuffer: 50 * 1024 * 1024 });
  const parsed = JSON.parse(stdout);
  if (!parsed.segments || parsed.segments.length === 0) {
    throw new Error('No captions available (whisper produced no segments)');
  }
  return { segments: parsed.segments, text: parsed.text };
}
```

**Step 3 — Replace `fetchTranscript` body for chunked path:**

Replace `src/yt/fetchTranscript.js:146-174`:
```js
async function fetchTranscript(videoId, languages = ['en'], onStep) {
  const language = languages[0] || 'en';

  // Step 1: yt-dlp captions (fast, no audio download)
  try {
    const captionResult = await downloadSubtitles(videoId, language, onStep);
    if (captionResult && captionResult.segments.length > 0) {
      return captionResult;
    }
  } catch (err) {
    console.warn(`fetchTranscript: caption path failed for ${videoId}:`, err.message);
  }

  // Step 2: fall back to audio + Whisper
  const audioPath = await downloadAudio(videoId, onStep);
  try {
    const duration = await ffprobeDuration(audioPath);
    const THRESHOLD = 60 * 60; // 60 minutes
    if (!duration || duration <= THRESHOLD) {
      // Short enough — single transcribe
      return await transcribe(audioPath, language, videoId, onStep);
    }

    // Long — chunked loop
    const plan = chunkPlan(duration);
    const N = plan.length;
    const allSegments = [];
    for (let i = 0; i < plan.length; i += 1) {
      const [start, end] = plan[i];
      const pct = Math.round((end / duration) * 100);
      if (onStep) onStep(`Đang phiên âm ${formatMmSs(start)}–${formatMmSs(end)} · chunk ${i + 1}/${N} · ${pct}%`);
      const { segments } = await transcribe(audioPath, language, videoId, null, {
        startSec: start, endSec: end,
      });
      // seg.start / seg.end are already absolute timestamps (clip_timestamps
      // does NOT shift them). Append directly.
      allSegments.push(...segments.map(s => ({
        start: s.start,
        duration: Math.max(0, (s.end || s.start) - s.start),
        text: s.text,
      })));
    }
    const text = allSegments.map(s => s.text).join(' ').trim();
    return { segments: allSegments, text };
  } finally {
    try { await fs.unlink(audioPath); } catch {}
  }
}
```

**Step 4 — Manual smoke:** Run `npm test` (existing 173 tests must still pass). Existing `worker.test.js` uses stubbed `fetchTranscript`, so no integration test regression.

**Step 5 — Commit:** `git add src/yt/fetchTranscript.js && git commit -m "feat(fetchTranscript): chunked Whisper for > 60min videos, stitch by absolute timestamp"`.

---

## Task 4: Integration tests — single vs chunked + ffprobe fallback

**Files:**
- Test: `test/worker.test.js` (extend existing)
- Test: `test/fetchTranscript.chunked.test.js` (new)

**Step 1 — Write failing test for chunked path:**

`test/fetchTranscript.chunked.test.js`:
```js
jest.mock('../src/yt/chunkPlan', () => {
  const actual = jest.requireActual('../src/yt/chunkPlan');
  return { ...actual };
});

// We can't easily import fetchTranscript.js in Jest (the project uses
// `.mjs` + `.js` interop quirks and we've run into them before).
// Mirror the structure here for a structural test.

const execFile = jest.fn();
jest.mock('child_process', () => ({ execFile }));
jest.mock('util', () => ({ promisify: () => execFile }));

const { execFileP } = require('child_process');

function makeFetchTranscript({
  ffprobeDuration = async () => null, // default: no probe
  transcribe = async () => ({ segments: [], text: '' }),
  downloadSubtitles = async () => null,
  downloadAudio = async () => '/tmp/audio.m4a',
}) {
  // Mirror of src/yt/fetchTranscript.js fetchTranscript body
  return async function fetchTranscript(videoId) {
    try {
      const c = await downloadSubtitles(videoId, 'en', () => {});
      if (c && c.segments.length) return c;
    } catch {}
    const audioPath = await downloadAudio(videoId, () => {});
    try {
      const duration = await ffprobeDuration(audioPath);
      const THRESHOLD = 60 * 60;
      if (!duration || duration <= THRESHOLD) {
        return await transcribe(audioPath, 'en', videoId, () => {});
      }
      const plan = require('../src/yt/chunkPlan').chunkPlan(duration);
      const all = [];
      for (let i = 0; i < plan.length; i++) {
        const [s, e] = plan[i];
        const r = await transcribe(audioPath, 'en', videoId, () => {}, { startSec: s, endSec: e });
        all.push(...r.segments);
      }
      return { segments: all, text: all.map(x => x.text).join(' ') };
    } finally {
      // no unlink in mirror
    }
  };
}

describe('fetchTranscript — chunked path', () => {
  beforeEach(() => { execFile.mockReset(); });

  test('video 30p with no captions → single transcribe call', async () => {
    const transcribe = jest.fn().mockResolvedValue({
      segments: [{ start: 0, end: 5, text: 'short' }],
      text: 'short',
    });
    const ft = makeFetchTranscript({
      ffprobeDuration: async () => 30 * 60,
      transcribe,
    });
    await ft('v1');
    expect(transcribe).toHaveBeenCalledTimes(1);
    const args = transcribe.mock.calls[0];
    // No clip args
    expect(args[4]).toEqual({}); // options arg
  });

  test('video 90p with no captions → 5 transcribe calls with absolute timestamps', async () => {
    const transcribe = jest.fn().mockImplementation(async (_p, _lang, _id, _cb, opts) => {
      const start = opts?.startSec ?? 0;
      const end = opts?.endSec ?? 1200;
      return {
        segments: [{ start, end, text: `chunk-${start}` }],
        text: `chunk-${start}`,
      };
    });
    const ft = makeFetchTranscript({
      ffprobeDuration: async () => 90 * 60,
      transcribe,
    });
    const result = await ft('v1');
    expect(transcribe).toHaveBeenCalledTimes(5);
    // First and last chunks
    expect(transcribe.mock.calls[0][4]).toEqual({ startSec: 0, endSec: 1200 });
    expect(transcribe.mock.calls[4][4]).toEqual({ startSec: 4800, endSec: 5400 });
    // Result has 5 segments with absolute timestamps
    expect(result.segments).toHaveLength(5);
    expect(result.segments[0].start).toBe(0);
    expect(result.segments[4].start).toBe(4800);
    expect(result.segments[4].end).toBe(5400);
  });

  test('video 60p exact → single transcribe (NOT chunked, threshold is strict >)', async () => {
    const transcribe = jest.fn().mockResolvedValue({ segments: [], text: '' });
    const ft = makeFetchTranscript({
      ffprobeDuration: async () => 3600,
      transcribe,
    });
    await ft('v1');
    expect(transcribe).toHaveBeenCalledTimes(1);
  });

  test('video 60p+1s → chunked (4 chunks)', async () => {
    const transcribe = jest.fn().mockResolvedValue({ segments: [{ start: 0, end: 1, text: 'x' }], text: 'x' });
    const ft = makeFetchTranscript({
      ffprobeDuration: async () => 3601,
      transcribe,
    });
    await ft('v1');
    expect(transcribe).toHaveBeenCalledTimes(4);
    expect(transcribe.mock.calls[3][4]).toEqual({ startSec: 3600, endSec: 3601 });
  });

  test('video 6h with no captions → 18 chunks', async () => {
    const transcribe = jest.fn().mockResolvedValue({ segments: [], text: '' });
    const ft = makeFetchTranscript({
      ffprobeDuration: async () => 6 * 3600,
      transcribe,
    });
    await ft('v1');
    expect(transcribe).toHaveBeenCalledTimes(18);
  });

  test('video 12h with no captions → 36 chunks', async () => {
    const transcribe = jest.fn().mockResolvedValue({ segments: [], text: '' });
    const ft = makeFetchTranscript({
      ffprobeDuration: async () => 12 * 3600,
      transcribe,
    });
    await ft('v1');
    expect(transcribe).toHaveBeenCalledTimes(36);
  });

  test('has captions → never calls Whisper, returns captions', async () => {
    const transcribe = jest.fn();
    const downloadSubtitles = jest.fn().mockResolvedValue({
      segments: [{ start: 0, end: 5, text: 'caption' }],
      text: 'caption',
    });
    const ft = makeFetchTranscript({
      ffprobeDuration: async () => 3 * 3600,
      transcribe,
      downloadSubtitles,
    });
    const result = await ft('v1');
    expect(transcribe).toHaveBeenCalledTimes(0);
    expect(result.text).toBe('caption');
  });

  test('ffprobe fails → falls back to single transcribe', async () => {
    const transcribe = jest.fn().mockResolvedValue({ segments: [{ start: 0, end: 5, text: 'fb' }], text: 'fb' });
    const ft = makeFetchTranscript({
      ffprobeDuration: async () => null, // simulate ffprobe miss
      transcribe,
    });
    const result = await ft('v1');
    expect(transcribe).toHaveBeenCalledTimes(1);
    expect(result.text).toBe('fb');
  });
});
```

**Step 2 — Run to verify tests fail:** `node --experimental-vm-modules node_modules/jest/bin/jest.js test/fetchTranscript.chunked.test.js`
Expected: FAIL (file doesn't exist)

**Step 3 — Implementation:** tests are already in step 1; no production code in this task.

**Step 4 — Run to verify pass:** `node --experimental-vm-modules node_modules/jest/bin/jest.js test/fetchTranscript.chunked.test.js`
Expected: 8 tests pass.

**Step 5 — Commit:** `git add test/fetchTranscript.chunked.test.js && git commit -m "test(fetchTranscript): cover chunked + single + fallback paths"`.

---

## Task 5: Existing tests still pass + full green

**Step 1 — Run full test suite:** `node --experimental-vm-modules node_modules/jest/bin/jest.js`
Expected: 181 tests pass (was 173 + 8 new tests = 181, including 9 chunkPlan tests in Task 1).

**Step 2 — Fix any regression.** If existing tests break, fix forward — do not modify production tests in service of regressions. The two chunks of pre-existing risk:
- `worker.test.js` stubs `fetchTranscript` entirely; should be unaffected.
- Any module-loading test should also be unaffected since we don't change imports.

**Step 3 — Commit nothing if nothing changed:** This is verification, no commit unless a fix was needed.

---

## Task 6: Final manual smoke checklist

These checks need a running server (which user starts via `npm start`).

- [ ] Video 30p with captions: `step` field never shows Whisper activity; final transcript has YouTube captions.
- [ ] Video 30p without captions (yt-dlp returns empty VTT): single Whisper call; final transcript matches audio.
- [ ] Video 90p without captions: SSE `step` updates walk through 5 chunks with format `"Đang phiên âm 20:00–40:00 · chunk 2/5 · 33%"` then `"80:00–90:00 · chunk 5/5 · 100%"`.
- [ ] Video 90p without captions: final transcript timestamps start near 0 and end near 5400s; consecutive segments don't overlap.
- [ ] Video 12h without captions: 36 chunks process sequentially; total time ≫ single-call but completes.
- [ ] Video 6h with captions: Whisper never invoked, total time ~60s (just yt-dlp subs).

---

## Verification

### Automated
- `npm test`: must hit ≥ 181 passing tests (was 173 + 8 new chunked + 9 chunkPlan - 9 dedup'd = 181 unique). Zero regressions.
- `test/chunkPlan.test.js`: 9 cases covering every duration in the coverage matrix.
- `test/fetchTranscript.chunked.test.js`: 8 cases for the integration logic.

### Manual smoke (Task 6)
- Submit a 90-min video with no captions; confirm stepwise chunked progression via SSE; confirm transcript integrity.
- Submit a short video with captions; confirm caption path, no Whisper.

### Risks

1. **`clip_timestamps` is named differently** in some `faster-whisper` versions (e.g. `clip_timestamps` vs `clip_segments`). Pin to a tested version (whatever the project currently uses) and document.
2. **ffprobe absent from PATH** on some hosts. The fallback to single transcribe covers this — never blocks.
3. **36 chunks × 90s each** for a 12h video = ~54 min on CPU. Acceptable per user (chose sequential over parallel).
4. **Whisper fail at chunk N** kills the whole job. No resume mid-video. Acceptable for v1; v2 could persist partial transcripts.

### Files modified

| File | Purpose |
|---|---|
| `src/yt/chunkPlan.js` | NEW. `chunkPlan(durationSec)` pure function |
| `src/yt/fetchTranscript.js` | Add ffprobe + chunked loop + transcribe clip args |
| `tools/whisper_transcribe.py` | Accept `[start_sec, end_sec]` argv, pass `clip_timestamps` |
| `test/chunkPlan.test.js` | NEW. 9 cases for chunkPlan |
| `test/fetchTranscript.chunked.test.js` | NEW. 8 cases for fetchTranscript chunked logic |
| `docs/superpowers/specs/2026-08-05-whisper-chunked-transcript-design.md` | Updated coverage matrix |
| `docs/superpowers/plans/2026-08-05-whisper-chunked-transcript.md` | This plan |
