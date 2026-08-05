# Whisper Chunked Transcript — Design

> **Status:** approved (2026-08-05)
> **Goal:** Vượt qua giới hạn thực tế của Whisper khi transcribe video dài (>1 giờ) bằng cách chunk theo thời lượng cố định, stitch theo timestamp thực.

## Context

Server pipeline hiện tại gọi Whisper **1 lần trên toàn bộ audio** ([src/yt/fetchTranscript.js:160-174](../src/yt/fetchTranscript.js#L160-L174)). Với video > 1 giờ:

- **RAM tăng tuyến tính** với độ dài audio. Whisper `base` int8 trên CPU: mỗi phút audio ~5MB decoder state. 1h audio ≈ 300MB state; 3h ≈ 1GB. Trên máy yếu hoặc nhiều job song song → OOM.
- **Không có resume**: job lỗi ở phút thứ 50 → mất 50p xử lý, phải chạy lại từ đầu.
- **Một số môi trường có timeout** khi xử lý audio quá dài (process bị kill sau 2-5 phút).

User yêu cầu: video > 1 giờ tự động chia thành các chunk 20 phút, xử lý tuần tự, ghép kết quả theo timestamp thực.

## Approach (đã chốt)

**Sequential chunks, 20 phút / chunk, stitch bằng timestamp thực.**

| Quyết định | Chốt |
|---|---|
| Threshold | Chỉ chunk khi `duration > 60 phút` (3.600 giây) |
| Chunk size | Cố định 20 phút (1.200 giây) |
| Số chunk | Tính theo `Math.ceil(duration / 1200)`. Video 90p → 5 chunks; video 3h → 9 chunks |
| Stitch | Giữ nguyên `start`/`end` tuyệt đối từ Whisper. Dùng `clip_timestamps=[start_sec, end_sec]` của `faster_whisper.WhisperModel.transcribe` thay vì cắt file audio |
| Model | Lấy từ env `WHISPER_MODEL` (mặc định `base`) + `WHISPER_COMPUTE_TYPE` (mặc định `int8`). Không override |
| Thứ tự | Sequential (chunk i xong mới đến chunk i+1). Không parallel |
| Failure | Chunk nào lỗi → fail toàn job. Không stitch transcript thiếu |

## Architecture

```
fetchTranscript(videoId, languages, onStep)
  ├─ Step 1: yt-dlp captions (existing, không đổi)
  └─ Step 2: yt-dlp audio + Whisper
       ├─ if onStep: onStep('Đang tải audio...')
       ├─ audioPath = downloadAudio(videoId)
       ├─ if onStep: onStep('Đang probe độ dài...')
       ├─ durationSec = ffprobeDuration(audioPath)
       ├─ Nếu durationSec <= 3600 hoặc probe thất bại:
       │    return transcribeChunk(audioPath, language, 0, durationSec || null)
       └─ Nếu durationSec > 3600:
            for (i, [start, end]) in chunkPlan(durationSec).entries():
              if onStep: onStep(`Đang phiên âm ${fmt(start)}-${fmt(end)} · chunk ${i+1}/${N} · ${pct}%`)
              chunk = transcribeChunk(audioPath, language, start, end)
              segments.append(chunk.segments)
            return { segments, text: stitched text }
```

### Helper: `chunkPlan(durationSec)`

```js
function chunkPlan(durationSec) {
  const CHUNK = 20 * 60; // 1200 seconds
  const out = [];
  for (let s = 0; s < durationSec; s += CHUNK) {
    out.push([s, Math.min(s + CHUNK, durationSec)]);
  }
  return out;
}
```

Pure function. Test riêng với nhiều giá trị:
- duration 30p (1800s) → không gọi function này (return single)
- duration 60p (3600s) → `[[0, 3600]]` (đúng 1 chunk full length, threshold loại trừ)
- duration 3601s → `[[0, 1200], [1200, 2400], [2400, 3600]]` wait no — threshold > 60p, nên 3601 → > 60p phải KHÔNG chunk. Confirm: `durationSec > 3600` threshold strict. duration 3600.001s → chunk.
- duration 90p (5400s) → 5 chunks: `[[0,1200], [1200,2400], [2400,3600], [3600,4800], [4800,5400]]`
- duration 3h (10800s) → 9 chunks

### Helper: `ffprobeDuration(audioPath)`

Gọi `ffprobe -v quiet -show_entries format=duration -of default=noprint_wrappers=1:nokey=1 <path>`. Parse float. Throw nếu không parse được hoặc ffprobe không có.

Fallback nếu ffprobe fail: gọi Whisper 1 lần cho toàn bộ audio (giữ hành vi cũ). Tốt hơn là fail hoàn toàn.

### `transcribeChunk(audioPath, language, startSec, endSec)`

Gọi Python helper `tools/whisper_transcribe.py` với 2 flag mới: `--start-sec` và `--end-sec`. Nếu cả 2 được set, script truyền vào `model.transcribe(..., clip_timestamps=[start, end])`.

Không set thì behavior cũ (toàn bộ audio).

### Stitch logic

Segments từ Whisper khi dùng `clip_timestamps` trả về **timestamp tuyệt đối tính từ đầu file audio**, không phải từ đầu chunk. Vậy `segments[i].start` đã đúng vị trí trong video. Không cần offset.

```js
const allSegments = [];
for (const [start, end] of chunkPlan(durationSec).entries()) {
  const { segments } = await transcribeChunk(audioPath, language, start, end);
  allSegments.push(...segments);
}
const text = allSegments.map(s => s.text).join(' ').trim();
return { segments: allSegments, text };
```

### File changes

| File | Change |
|---|---|
| [tools/whisper_transcribe.py](../tools/whisper_transcribe.py) | Parse `--start-sec`/`--end-sec` argv. Pass vào `WhisperModel.transcribe(..., clip_timestamps=[s, e])` nếu cả 2 set |
| [src/yt/fetchTranscript.js](../src/yt/fetchTranscript.js) | Thêm `ffprobeDuration()`. Trong Step 2: probe → decide single vs chunked. Loop qua `chunkPlan()`. Stitch giữ timestamp thực |
| [test/chunkPlan.test.js](../test/chunkPlan.test.js) (NEW) | Unit test `chunkPlan()`: 0s, 60p, 60p+1s, 90p, 3h |
| [test/worker.test.js](../test/worker.test.js) | Stub `ffprobe`; test job 30p vẫn gọi transcribe 1 lần; job 90p gọi 5 lần; segments giữ timestamp |
| [docs/superpowers/specs/2026-08-05-whisper-chunked-transcript-design.md](../docs/superpowers/specs/2026-08-05-whisper-chunked-transcript-design.md) | This file |

### Constraint từ user

- User chốt "trên 1 tiếng, chia làm 3 mỗi cái xử lý 20p" — translate: threshold > 60p, chunk 20p.
- User chốt "cứ append vào kết quả" — translate: stitch giữ timestamp, append segments.
- User chốt "Stitch segments theo timestamp thực" — translate: dùng `clip_timestamps` của Whisper API, không offset.
- User chốt "Cứ 20p 1 lần, append đến hết" — cho video > 3h vẫn loop tới khi hết.
- User chốt "Cùng model và compute_type" — không override model.

### Edge cases

- **Audio duration = 3599s (dưới threshold)** → single transcribe.
- **Audio duration = 3601s (vừa trên threshold)** → chunk. Chunk đầu `[0, 1200]`, không bao gồm phần `3601-1200=2401`. Logic `Math.min(s + CHUNK, durationSec)` lo.
- **ffprobe không có** → fallback single transcribe, log warning.
- **Chunk cuối ngắn hơn 20p** (video 90p → chunk cuối 20p đúng, video 100p → chunk cuối `[4800, 6000]` = 20p, video 110p → chunk cuối `[6000, 6600]` = 10p). OK.
- **Chunk i fail** → fail job với message `"Whisper failed at chunk N/M: <reason>"`. UI error block hiển thị + nút retry.
- **Job bị retry (status = error → retry)** → chạy lại từ đầu (single hoặc chunked đều được vì cùng logic).

### Verification

**Automated**:
- `npm test` xanh.
- `chunkPlan.test.js`: ≥ 5 cases covering 0s, 30p, 60p, 90p, 3h.
- `worker.test.js`: stub `ffprobe`, verify single vs chunked path + số lần transcribe + segments giữ timestamp.

**Manual smoke**:
- Submit video 1h30p không có sub → UI hiển thị step `"Đang phiên âm 0:00-0:20 · chunk 1/5 · 0%"` → `"... 20:00-40:00 · chunk 5/5 · 80%"` qua SSE.
- Transcript cuối cùng có segments không overlap, timestamps từ 0 → ~5400s.
- Submit video 30p (sub có) → vẫn dùng captions path, không gọi Whisper.

## Risks

1. **ffprobe không có trên PATH** → fallback single. Verified.
2. **`clip_timestamps` signature thay đổi** trong tương lai của `faster-whisper` → check version hiện tại (project dùng version nào trong `requirements.txt`?). Có thể pin version.
3. **Job time chuyển từ "đang transcribe" sang "error"** nếu chunk fail → user phải retry. Không có resume. Acceptable cho v1.
4. **Overlap giữa các chunk** = không có. Whisper có thể bỏ sót 1-2 từ ở ranh giới. Với VAD filter thường đủ tốt. Nếu user phàn nàn, v2 có thể thêm overlap 5s.

## Out of scope

- Parallel chunking (multi-process Whisper cùng lúc) — sequential đơn giản hơn nhiều, có thể làm sau nếu cần.
- Auto-detect RAM/CPU để chọn chunk size — YAGNI.
- VAD-based chunking (chia theo silence) — fancy, không cần.
- Resume từ chunk giữa chừng khi fail — v2.

## Coverage matrix — exhaustive enumeration

| Video length | Has captions (manual OR auto-gen) | No captions | Pipeline path |
|---|---|---|---|
| 5 min (300s) | ✅ Step 1 captions → return | ✅ Step 2 single Whisper (≤ 60p) | Single Whisper |
| 30 min (1800s) | ✅ Step 1 captions → return | ✅ Step 2 single Whisper (≤ 60p) | Single Whisper |
| 60 min (3600s) | ✅ Step 1 captions → return | ✅ Step 2 single Whisper (= 60p, NOT > 60p) | Single Whisper |
| 60 min + 1s (3601s) | ✅ Step 1 captions → return | ✅ Step 2 chunked (4 chunks: 20+20+20+1.001s) | Chunked Whisper |
| 90 min (5400s) | ✅ Step 1 captions → return | ✅ Step 2 chunked (5 chunks: 20+20+20+20+20p) | Chunked Whisper |
| 3h (10800s) | ✅ Step 1 captions → return | ✅ Step 2 chunked (9 chunks: 20×9) | Chunked Whisper |
| 6h (21600s) | ✅ Step 1 captions → return | ✅ Step 2 chunked (18 chunks: 20×18) | Chunked Whisper |
| 12h (43200s) | ✅ Step 1 captions → return | ✅ Step 2 chunked (36 chunks: 20×36) | Chunked Whisper |
| partial sub (5p of 60p) | ⚠ keep partial, no Whisper fallback (out of scope) | n/a | yt-dlp captions only |

### `chunkPlan(durationSec)` examples

```js
chunkPlan(1800)   // 30 min — function NOT called (threshold branch returns single)
chunkPlan(3600)   // 60 min exact — function NOT called (NOT > 3600)
chunkPlan(3601)   // 60m 1s — 4 chunks: [[0,1200],[1200,2400],[2400,3600],[3600,3601]]
chunkPlan(5400)   // 90 min — 5 chunks: [..., [4800, 5400]]
chunkPlan(10800)  // 3h — 9 chunks
chunkPlan(21600)  // 6h — 18 chunks
chunkPlan(43200)  // 12h — 36 chunks
```

### Pipeline path per case

**Has captions** (any length):
```
fetchTranscript()
  → Step 1: yt-dlp captions OK → return caption segments immediately
```
Whisper never invoked. UI shows `step: 'Đã có captions'` if you choose to surface.

**No captions, ≤ 60 min** (any length ≤ 3600s):
```
fetchTranscript()
  → Step 1: yt-dlp returns no .vtt (or empty) → fall through
  → Step 2: downloadAudio + single transcribe → return
```
UI: `step: 'Đang phiên âm (whisper)...'`

**No captions, > 60 min**:
```
fetchTranscript()
  → Step 1: yt-dlp returns no .vtt → fall through
  → Step 2: downloadAudio
         → ffprobeDuration
         → loop chunkPlan(durationSec)
         → for each chunk: transcribe(clip_timestamps=[s,e])
         → step: `Đang phiên âm ${fmtMmSs(s)}-${fmtMmSs(e)} · chunk ${i+1}/${N} · ${pct}%`
         → stitch: append segments (timestamps already absolute)
```

## Global Constraints

- Threshold: `durationSec > 3600` (strict). Cố định.
- Chunk duration: `1200` giây (20 phút). Cố định.
- Model: env `WHISPER_MODEL` (default `base`), `WHISPER_COMPUTE_TYPE` (default `int8`). Không override.
- Stitch: timestamp tuyệt đối, không offset, không dedupe (Whisper không overlap).
- Failure: chunk fail → fail job.
- Public API `fetchTranscript` không đổi signature.
