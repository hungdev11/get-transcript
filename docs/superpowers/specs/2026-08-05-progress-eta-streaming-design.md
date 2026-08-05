# Streaming Progress + ETA + Partial Transcript — Design

> **Status:** approved (2026-08-05)
> **Goal:** Khi Whisper (đặc biệt chunked) đang xử lý video dài, user thấy được progress mượt, ETA "X phút còn lại", và partial transcript append liên tục thay vì phải đợi xong toàn bộ.

## Context

Hiện tại job hiển thị progress bar dạng "bậc thang" trong sidebar (`job-item__progress` — base 4px, transition 0.3s). Worker chỉ set `progress` tại 4 điểm rời rạc: `5` (expanding), `10` (waiting), `30` (fetching started), `100` (done). Giữa 30 → 100 với video 90 phút qua Whisper, user nhìn thấy thanh đứng yên ~3-5 phút, không biết phải đợi bao lâu.

`job.step` được emit qua `onStep` callback (tiếng Việt: "Đang phiên âm...", "Đang probe độ dài...") nhưng **không được render trong detail panel** — chỉ `status` + `progress` được hiển thị ở [detail.js:218](public/js/components/detail.js#L218).

Với chunked Whisper (>60 phút), worker đã thu thập `allSegments` qua từng chunk trong `fetchTranscript.js:206-214` nhưng chỉ gửi full text 1 lần khi job done — user không thấy partial transcript.

User yêu cầu: progress bar smooth + ETA "X phút còn lại" + step text rõ ràng + partial transcript append từng phần. Áp dụng cho cả captions path (yt-dlp) và Whisper path (single + chunked).

## Approach (đã chốt)

**Stacked layout. Smooth progress qua 5s tick. Smart ETA: range khi mới bắt đầu → exact sau ≥2 chunks. Plain append partial transcript.**

| Quyết định | Chốt |
|---|---|
| Layout | Stacked: progress + ETA phía trên, partial transcript bên dưới trong cùng scroll area |
| ETA format | Smart: `null` → "Đang ước lượng..."; 1 chunk done → range; ≥2 chunks done → exact |
| Partial style | Plain append: text liền mạch, không header per chunk |
| Progress granularity | Tick mỗi 5s (smooth qua tick events) |
| Cold start ETA | "Đang ước lượng..." (không đoán số khi chưa có data) |
| Server → client channel | 1 loại event: `job.updated` — thêm `etaSeconds` field + append `transcriptText` qua từng chunk |
| Tick mechanism | `setInterval(5000)` trong worker `_processJob`, clear trên done/error/blocked/pause |
| Approach | **Emit-only-now**: server emit khi có thay đổi, không polling client |

## Architecture

```
                  server (worker + bus + SSE)                              browser
                                                                  ┌─────────────────────┐
  _transition(job, {progress, step, etaSeconds})                  │   detail.js render  │
       │                                                          │  ┌────────────────┐ │
       ▼                                                          │  │  step label    │ │ ← job.step
  bus.emit('job.updated', {...job})                               │  │  progress bar  │ │ ← job.progress
       │                                                          │  │  ETA           │ │ ← job.etaSeconds
       ▼                                                          │  ├────────────────┤ │
  SSE: event: job.updated                                         │  │  partial       │ │ ← job.transcriptText
       │                                                          │  │  transcript    │ │   (append từng chunk)
       ▼                                                          │  └────────────────┘ │
  browser store.upsertJob(job) → detail.js re-render              └─────────────────────┘

  (every 5s while chunk Whisper running)
  setInterval tick:
    compute progress + etaSeconds
    _transition(job, {progress, etaSeconds})
    bus.emit('job.updated', {...job, transcriptText unchanged})

  On chunk finish:
    append chunk text to job.transcriptText (in-memory)
    push chunkDuration to history
    _transition(job, {progress, etaSeconds, transcriptText, transcriptSegments: [...allSegments]})
    bus.emit('job.updated', {...job})  // SSE carries new text
```

## Data model

```js
job = {
  ...existing fields,
  progress: number,           // 0-100 (existing, smooth now via tick)
  step: string,               // existing, Vietnamese label
  etaSeconds: number | null,  // NEW. null = "Đang ước lượng..."
  transcriptText: string,     // existing — NOW updated incrementally
  transcriptSegments: [...],  // existing — appended per chunk
  // worker-only state (not serialized to client):
  chunkDurations: number[],   // seconds-per-chunk history for ETA rolling
  chunkTimings: {             // chunk loop state
    startedAt: number,        // Date.now() of current chunk start
    chunksTotal: number,      // eg 5 (or 1 for short videos)
    chunksDone: number,       // eg 2
  }
}
```

### Progress formula

```
progress = 30 + (chunksDone / chunksTotal) * 60 + (audioElapsedMs / chunkDurationMs) * (60 / chunksTotal)
```

- 30% = "fetching started" (caption download hoặc audio download xong, Whisper sắp chạy)
- 60% spread đều cho chunks: 1/5 chunks done → 30 + 12 + (audioElapsed/chunkDuration) * 12 ≈ 42-54%
- 100% = "done"
- `audioElapsedMs` = `Date.now() - chunkTimings.startedAt` (chỉ để smooth bar; không dùng cho ETA)

### ETA formula

```js
function computeEta(chunkDurations, chunksTotal, chunksDone) {
  if (chunkDurations.length === 0) return null; // "Đang ước lượng..."
  if (chunkDurations.length === 1) {
    // Range: ±30% quanh chunk duration đầu tiên
    const d = chunkDurations[0];
    return Math.round(d * (chunksTotal - chunksDone));
  }
  // ≥2 chunks: exact via mean
  const mean = chunkDurations.reduce((a, b) => a + b, 0) / chunkDurations.length;
  return Math.round(mean * (chunksTotal - chunksDone));
}
```

Single-transcribe path (video ≤60p): `chunksTotal=1`, `chunksDone=0` lúc đầu → `etaSeconds=null`. Khi xong → `chunksDone=1` → emit final progress 100% + done. ETA hiển thị "Đang ước lượng..." trong ~30s của 1 chunk, acceptable.

## File changes

| File | Change |
|---|---|
| [src/yt/fetchTranscript.js](src/yt/fetchTranscript.js) | `transcribeChunk()` returns `{segments, text, durationMs}`. Chunk loop gọi callback `onChunkDone(chunkIdx, chunkResult, totalChunks)` thay vì chỉ `onStep`. Thêm `computeEta()` helper. |
| [src/queue/worker.js](src/queue/worker.js) | Wrap `fetchTranscript` invocation: start setInterval 5s, pass `onTick` + `onChunkDone`. Compute progress + ETA, `_transition`. Append chunk text vào `job.transcriptText` ngay khi chunk xong (trước khi final stitch). Clear interval on done/error/blocked/pause. |
| [public/js/components/detail.js](public/js/components/detail.js) | New `renderProgress(job)`: progress bar + step + ETA thay cho `"Trạng thái: ${status} · ${progress}%"` cũ. `renderKey` mở rộng thêm `etaSeconds`, `transcriptText.length`. Render partial transcript ngay khi có content. |
| [public/js/components/jobItem.js](public/js/components/jobItem.js) | (Optional polish) Hiển thị ETA inline trong `.job-item__progress` line — same `formatEta()` helper reused. |
| [public/css/style.css](public/css/style.css) | New `.detail__progress`, `.detail__progress-label`, `.detail__progress-eta`. Dùng lại `.progress-bar` + `.progress-bar__fill` đã có. |
| [test/worker.test.js](test/worker.test.js) | Thêm: tick emits progress + ETA mỗi 5s; chunk done → transcriptText append; ETA formula đúng; interval cleared on done/error/blocked/pause. |
| [test/fetchTranscript.chunked.test.js](test/fetchTranscript.chunked.test.js) | Thêm: `transcribeChunk` returns `durationMs`; `onChunkDone` fires per chunk; `computeEta` đúng các cases. |
| [test/formatEta.test.mjs](test/formatEta.test.mjs) | NEW. `formatEta(null) === 'Đang ước lượng...'`, các ngưỡng Xs / X phút / Xh Ym. |
| [docs/superpowers/specs/2026-08-05-progress-eta-streaming-design.md](docs/superpowers/specs/2026-08-05-progress-eta-streaming-design.md) | This file. |

### Frontend rendering contract

**detail.js**:
```js
function renderProgress(job) {
  if (job.status === 'done') return null; // transcript final — render full
  if (job.status === 'error') return renderJobError(job);
  if (job.status === 'blocked') return renderJobBlocked(job);

  return `
    <div class="detail__progress">
      <div class="detail__progress-label">${escapeHtml(job.step || '')}</div>
      <div class="progress-bar"><div class="progress-bar__fill" style="width:${job.progress || 0}%"></div></div>
      <div class="detail__progress-eta">${formatEta(job.etaSeconds)}</div>
    </div>
    <div class="detail__partial">
      ${job.transcriptText ? `<pre>${escapeHtml(job.transcriptText)}</pre>` : '<p>Đang chờ dữ liệu...</p>'}
    </div>
  `;
}

function formatEta(seconds) {
  if (seconds === null || seconds === undefined) return 'Đang ước lượng...';
  if (seconds < 60) return `~${seconds} giây còn lại`;
  if (seconds < 3600) return `~${Math.round(seconds / 60)} phút còn lại`;
  const h = Math.floor(seconds / 3600);
  const m = Math.round((seconds % 3600) / 60);
  return `~${h}h ${m}m còn lại`;
}
```

## Constraint từ user

- User chốt "ETA hiển thị 'X phút còn lại'" → ETA format helper ở frontend
- User chốt "Progress bar thay vì text step" → thay meta div cũ bằng `.detail__progress` block
- User chốt "Trạng thái rõ ràng: 'đang tải captions / đang tải audio / đang phiên âm'" → `job.step` đã có các string này; chỉ cần render nó
- User chốt "lấy được đến đâu append hiển thị đến đó của từng chunk nếu chạy chunks" → append `transcriptText` qua từng chunk
- User chốt "Áp dụng cho cả đường captions (yt-dlp) và Whisper" → tick + ETA chạy cả khi captions (yt-dlp thường nhanh <10s nhưng vẫn có progress update)

## Edge cases

- **Cold start** (chưa có chunk done nào) → `etaSeconds=null` → "Đang ước lượng..."
- **Single chunk** (video ≤60p) → `chunksTotal=1`, ETA hiển thị "Đang ước lượng..." trong suốt job (acceptable cho video ngắn)
- **Chunk i fail** → interval clear, ETA clear, UI hiển thị error block
- **User pause** → interval clear; on resume, fresh interval với history `chunkDurations` được giữ (đã lưu trên job)
- **Reload mid-job** → SSE reconnect, browser nhận snapshot hiện tại với `transcriptText` partial + `etaSeconds` → render tiếp từ đó
- **yt-dlp captions path** (caption OK, không Whisper) → setInterval vẫn chạy nhưng progress 30→100 smooth qua tick đơn giản (vì job thường xong trong 1-3s, ít tick thấy được)
- **2 jobs song song** → mỗi job có setInterval riêng, store merge theo `id` — không conflict

## Coverage matrix

| Path | Progress smooth? | ETA hiển thị? | Partial transcript? |
|---|---|---|---|
| Captions OK (yt-dlp) | 30→100 smooth qua tick (~2-3 tick) | "Đang ước lượng..." → xong | Không (job xong ngay) |
| Whisper single (≤60p) | 30→100 smooth qua tick (30-60s, ~6-12 tick) | "Đang ước lượng..." → xong | Append 1 lần khi job done |
| Whisper chunked (>60p) | 30→100 smooth qua tick (1-5 phút / chunk) | "Đang ước lượng..." → "~2-4 phút" → "~3 phút còn lại" | Append qua từng chunk |

## Risks

1. **Tick spam qua SSE** — 1 job × 5s tick × 5 phút = 60 events. Acceptable. Nếu có 5 jobs song song = 300 events / 5 phút. SSE đủ sức.
2. **`transcriptText` partial không lưu disk** — nếu server crash mid-chunk, mất partial. Acceptable cho v1 (đã có retry).
3. **Chunk đầu chậm do Whisper warm-up** — làm `chunkDurations[0]` cao hơn trung bình. ETA sẽ ước lượng cao ở lần đầu. Sau chunk 2, mean ổn định.
4. **`computeEta` với single chunk** — hiển thị "Đang ước lượng..." suốt job. Có thể polish sau: nếu `chunksTotal===1 && audioElapsedMs > 30000`, hiển thị range từ heuristic. Để v2.
5. **Race tick ↔ chunk finish** — 2 `_transition` gần nhau, ai thắng thì sau thắng. Store merge idempotent. Không catastrophic.

## Out of scope

- Per-segment streaming (mỗi 5s trong chunk Whisper) — chunk-level là đủ
- Adaptive tick interval (giảm xuống 2s khi gần xong) — YAGNI
- ETA history chart / sparkline — UX nặng
- Pause/resume ETA từ chunk giữa — v2
- Whisper model warm-up time adjustment vào ETA — v2

## Verification

**Automated**:
- `npm test` xanh. Existing 193 + new ~15 tests.
- Worker tests cover: tick interval, chunk append, ETA formula, cleanup paths.
- `formatEta.test.mjs` cover: null, <60s, <3600s, ≥3600s.

**Manual smoke**:
- Submit video 90p no-sub → progress bar smooth 0→100, ETA "Đang ước lượng..." → "~2-4 phút" → "~3 phút còn lại", partial transcript append qua từng chunk.
- Submit video 5p no-sub → progress smooth 30→100, ETA "Đang ước lượng..." suốt job.
- Submit video có captions → progress smooth 30→100 trong 1-3s, không partial transcript (job done ngay).
- Reload mid-job → snapshot hiển thị partial transcript đang có.

## Global Constraints

- Tick interval: **5000ms**. Cố định.
- ETA rolling: mean không loại outlier. Cố định.
- Progress formula: 30% = fetching started; 100% = done. Spread đều qua chunks.
- Server chỉ emit 1 loại event (`job.updated`). Không tạo channel mới.
- Public API `fetchTranscript` không đổi signature (chỉ thêm callback `onChunkDone`, optional).
- `formatEta` là pure helper, không phụ thuộc React/DOM.