# Web UI cho YouTube Transcript — Design Spec

**Ngày:** 2026-08-04
**Trạng thái:** Draft

## Mục tiêu

Thay thế workflow CLI bằng giao diện web:
- Paste URL YouTube (video lẻ hoặc playlist) vào input
- Sidebar hiển thị danh sách video đã được "làm phẳng" (playlist → từng video), có thể cuộn, có thanh tiến trình, ETA, trạng thái (queued, waiting, fetching, done, error, blocked)
- Click 1 job để xem chi tiết + transcript
- Có chức năng copy transcript, preview và download (txt/srt)

## Phạm vi

### MVP (làm trong lần này)
- Backend Node.js + Express
- Frontend vanilla JS (không framework, không build step)
- Job queue tuần tự trong process, persist ra file JSON
- SSE cập nhật realtime
- Hỗ trợ video lẻ + playlist (expand tự động)
- Ngôn ngữ mặc định: tiếng Anh (`en`)
- Copy, Preview, Download (.txt, .srt)
- Xử lý block IP: dừng queue, hiện banner Resume
- Resume sau khi restart server (đọc lại từ `data/jobs.json`)

### Ngoài phạm vi (YAGNI)
- Đa ngôn ngữ UI (chỉ tiếng Việt)
- Tùy chỉnh sleep interval, ngôn ngữ ưu tiên (hardcode `en`)
- Dark mode
- Authentication / multi-user
- Export toàn bộ playlist thành 1 file
- Retry tự động job error (chỉ retry job blocked)

## Kiến trúc tổng thể

```
┌─────────────────────────────────────────────────────────┐
│  Browser (vanilla JS)                                   │
│  ┌──────────────┐  ┌────────────────────────────────┐  │
│  │  Sidebar     │  │  Detail panel                  │  │
│  │  - input URL │  │  - title, status, progress     │  │
│  │  - job list  │  │  - transcript text             │  │
│  │  - scrollbar │  │  - copy, preview, download     │  │
│  └──────────────┘  └────────────────────────────────┘  │
│         ▲                    ▲                          │
│         │  EventSource       │  fetch                   │
└─────────┼────────────────────┼──────────────────────────┘
          │ SSE                │ REST
          ▼                    ▼
┌─────────────────────────────────────────────────────────┐
│  Node.js (Express)                                       │
│  ┌─────────────────────────────────────────────────┐   │
│  │  HTTP layer (routes)                            │   │
│  │  - GET  /api/jobs         (list)                │   │
│  │  - POST /api/jobs         (submit URL)          │   │
│  │  - GET  /api/jobs/:id     (detail + transcript) │   │
│  │  - POST /api/jobs/:id/retry                      │   │
│  │  - POST /api/jobs/resume   (resume after block) │   │
│  │  - DELETE /api/jobs/:id                          │   │
│  │  - GET  /api/jobs/:id/download?format=txt|srt   │   │
│  │  - GET  /api/stats                              │   │
│  │  - GET  /api/events       (SSE)                 │   │
│  └─────────────────────────────────────────────────┘   │
│  ┌─────────────────────────────────────────────────┐   │
│  │  Job queue (in-memory)                          │   │
│  │  - jobs Map<id, Job>                            │   │
│  │  - persist → data/jobs.json (atomic write)      │   │
│  └─────────────────────────────────────────────────┘   │
│  ┌─────────────────────────────────────────────────┐   │
│  │  Worker (single, sequential)                    │   │
│  │  - ticker mỗi 1s                                │   │
│  │  - process 1 job tại 1 thời điểm               │   │
│  │  - sleep ngẫu nhiên 1-2s giữa job               │   │
│  └─────────────────────────────────────────────────┘   │
└─────────┬───────────────────────────────────────────────┘
          │
          ▼
┌─────────────────────────────────────────────────────────┐
│  File system                                             │
│  - data/jobs.json          (job state, persist)          │
│  - transcripts/<playlist>/*.txt  (output files)          │
└─────────────────────────────────────────────────────────┘
```

**3 tiến trình con chính:**
1. **HTTP layer** (Express) — nhận URL, trả job list, phục vụ transcript
2. **Worker** (in-process ticker) — chạy 1 job tại 1 thời điểm
3. **SSE broadcaster** — phát event khi job đổi trạng thái

**Triết lý:** chạy tuần tự không song song (giống codebase Python gốc), tránh bị YouTube block IP.

## Stack công nghệ

| Layer | Công nghệ | Lý do |
|-------|-----------|-------|
| Backend | Node.js + Express | Đơn giản, ecosystem lớn |
| YouTube metadata | `yt-dlp-wrap` (gọi CLI yt-dlp) | Đáng tin cậy nhất, cùng logic với Python |
| YouTube transcript | `youtubei` (InnerTube port) | Tương đương `youtube-transcript-api` |
| Frontend | Vanilla JS + HTML + CSS | Không build step, dễ đọc, dễ sửa |
| Real-time | Server-Sent Events | Đơn giản hơn WebSocket, đủ dùng cho 1 chiều |
| Storage | File JSON + file txt | Không cần database, dễ debug, dễ copy ra ngoài |
| Test | Jest | Tiêu chuẩn, có sẵn mock |

## Mô hình dữ liệu Job

```js
// data/jobs.json — mảng các job
{
  "id": "abc123",                    // nanoid, unique
  "url": "https://...",              // URL gốc người dùng paste
  "type": "video" | "playlist",      // phân loại ngay khi expand
  "title": "Homer and the Invention...", // lấy từ expand step
  "playlistName": "great-books",     // null nếu là video lẻ
  "playlistOrder": 2,                // null nếu là video lẻ
  "videoId": "jNQXAC9IVRw",
  "languages": ["en"],               // mặc định
  "status": "queued" | "expanding" | "waiting" | "fetching" | "done" | "error" | "blocked",
  "progress": 0,                     // 0-100
  "etaSeconds": null | 30,           // ước lượng thời gian còn lại
  "error": null | "string",
  "transcriptPath": null | "transcripts/great-books/02-homer.txt",
  "transcriptText": null | "string", // cache trong RAM, không persist
  "transcriptSegments": null | [{ start, duration, text }], // dùng cho SRT export + ETA, persist
  "createdAt": 1722345678901,
  "updatedAt": 1722345678901
}
```

**Lưu ý:**
- `transcriptText` không persist (RAM only) — khi restart, đọc lại từ `transcriptPath` để tiết kiệm dung lượng file
- `transcriptSegments` được persist trong `data/jobs.json` (cần cho SRT export) — chấp nhận tăng kích thước file để đổi lấy tiện export
- File `data/jobs.json` được ghi **atomic** (ghi tạm `.tmp` rồi rename) để tránh hỏng khi crash giữa chừng
- Mỗi lần status đổi → `persist()` + `broadcast(event)`

## State machine

```
                    ┌──────────┐
   POST /jobs ───►  │  queued  │
                    └────┬─────┘
                         │ worker pick
                         ▼
                  ┌──────────────┐
                  │  expanding   │  ← gọi yt-dlp-wrap để lấy danh sách
                  └──────┬───────┘
            ┌────────────┴────────────┐
            │ playlist               │ video lẻ
            ▼                        │
     (tạo N job con, status queued)  │
            │                        │
            ▼                        │
       (loop tiếp)                   │
                                     ▼
                            ┌──────────────┐
                            │  waiting     │  ← sleep ngẫu nhiên 1-2s
                            └──────┬───────┘
                                   ▼
                            ┌──────────────┐
                            │  fetching    │  ← lấy transcript
                            └──────┬───────┘
                       ┌────────────┼────────────┐
                       ▼            ▼            ▼
                    ┌─────┐     ┌──────┐    ┌─────────┐
                    │ done│     │ error│    │ blocked │
                    └─────┘     └──────┘    └────┬────┘
                                                  │ ← retry 1 lần sau 30s
                                                  ▼
                                            (waiting/error)
```

**Quan trọng:** Playlist **không** fetch trực tiếp — bước `expanding` chỉ tạo N job con, từng job con tự xử lý tuần tự.

## API Endpoints

### REST

| Method | Path | Mục đích | Request | Response |
|--------|------|----------|---------|----------|
| `POST` | `/api/jobs` | Submit URL mới | `{ url: string, languages?: string[] }` | `{ id, status: "queued" }` |
| `GET` | `/api/jobs` | List tất cả job | — | `Job[]` (không kèm `transcriptText`) |
| `GET` | `/api/jobs/:id` | Chi tiết 1 job | — | `Job` (kèm `transcriptText` nếu `done`) |
| `POST` | `/api/jobs/:id/retry` | Retry job lỗi/blocked | — | `{ id, status: "queued" }` |
| `POST` | `/api/jobs/resume` | Resume queue sau block | — | `{ resumed: number }` |
| `DELETE` | `/api/jobs/:id` | Xóa job + file transcript | — | `{ ok: true }` |
| `GET` | `/api/jobs/:id/download?format=txt\|srt` | Download file transcript | — | file stream |
| `GET` | `/api/stats` | Tổng quan | — | `{ total, queued, fetching, done, error, blocked }` |

**Validation:** URL phải match `youtube.com` hoặc `youtu.be`. Trả `400 INVALID_URL` nếu sai.

**Error format:**
```json
{ "error": "string message", "code": "INVALID_URL" }
```

### SSE Protocol — `GET /api/events`

**Server gửi (event types):**

```
event: snapshot       data: { jobs: [...], stats: {...} }     ← gửi khi client mới connect
event: job.created    data: { id, status: "queued", ... }
event: job.updated    data: { id, status: "fetching", progress: 30, ... }
event: job.deleted    data: { id }
event: stats.changed  data: { total: 5, queued: 2, fetching: 1, ... }
```

**Reconnect strategy:**
- EventSource tự động reconnect — server giữ state trong RAM
- Khi reconnect, gửi event `snapshot` để client khởi tạo UI

**Heartbeat:** Server gửi `: ping\n\n` mỗi 15s để giữ connection không bị proxy đứt.

### Luồng client ví dụ

```
1. Page load → GET /api/jobs (lấy state ban đầu)
2. Mở EventSource('/api/events') → nhận snapshot
3. User paste URL → POST /api/jobs → server tạo job, broadcast job.created
4. Worker pick job → broadcast job.updated (status=expanding)
5. Worker fetch → broadcast job.updated (status=fetching, progress=...)
6. Worker xong → broadcast job.updated (status=done)
7. User click job → GET /api/jobs/:id → render transcript + nút copy/preview/download
```

## Frontend Layout & Components

### Layout (chia 2 cột)

```
┌─────────────────────────────────────────────────────────────────┐
│  Header:  "YouTube Transcript"                       [stats]    │  ← 48px
├──────────────────┬──────────────────────────────────────────────┤
│                  │                                              │
│  Sidebar (320px) │  Detail panel (flex)                         │
│                  │                                              │
│  ┌────────────┐  │  ┌──────────────────────────────────────┐   │
│  │ Input URL  │  │  │  Title (h2)                          │   │
│  │ [+ Submit] │  │  │  Status badge · progress bar         │   │
│  └────────────┘  │  ├──────────────────────────────────────┤   │
│                  │  │  Actions: [Copy] [Preview] [Download▼] │   │
│  ─────────────   │  ├──────────────────────────────────────┤   │
│                  │  │                                      │   │
│  Job 1 ✓ done    │  │  Transcript text                     │   │
│  ───────────     │  │  (scrollable, monospace)             │   │
│                  │  │                                      │   │
│  Job 2 ⟳ fetch   │  │                                      │   │
│  ▓▓▓▓▓░░ 60%     │  │                                      │   │
│  ~ 1m 30s left   │  │                                      │   │
│  ───────────     │  │                                      │   │
│                  │  │                                      │   │
│  Job 3 ⋯ queued  │  │                                      │   │
│  ───────────     │  │                                      │   │
│                  │  │                                      │   │
│  (scrollable)    │  │                                      │   │
│                  │  │                                      │   │
└──────────────────┴──────────────────────────────────────────────┘
```

### Components (mỗi file 1 component, vanilla JS)

| File | Vai trò | State chính |
|------|---------|-------------|
| `public/index.html` | Skeleton, mount points | — |
| `public/css/style.css` | Layout grid, sidebar/panel | — |
| `public/js/main.js` | Khởi tạo, nối các module | entry point |
| `public/js/api.js` | Wrap fetch + EventSource | base URL |
| `public/js/store.js` | Pub/sub store (jobs Map + stats) | `jobs`, `stats`, `selectedId` |
| `public/js/components/sidebar.js` | Input + danh sách job | render từ store |
| `public/js/components/jobItem.js` | 1 dòng trong sidebar | props: job |
| `public/js/components/detail.js` | Panel bên phải | job đang chọn |
| `public/js/components/transcript.js` | Text + nút copy/preview/download | props: text |
| `public/js/components/progressBar.js` | Thanh tiến trình + ETA | props: progress, etaSeconds |
| `public/js/components/previewModal.js` | Modal overlay transcript | show/hide |

### Sidebar item — visual states

```
[✓] Video title...                    done     (xám, checkmark xanh)
[⟳] Video title...         ▓▓▓░░ 60%  fetching (xanh dương, spinner)
[⋯] Video title...                   queued   (xám nhạt, dot)
[⚠] Video title...                   error    (đỏ, icon cảnh báo)
[⏸] Video title...         blocked   waiting  (vàng, đồng hồ cát)
```

### Tương tác

- **Click job** → `store.setSelectedId(id)` → detail panel render lại
- **Submit URL** (Enter hoặc click nút) → POST → clear input, không chọn job mới
- **Auto-scroll sidebar:** Nếu user đang ở gần bottom thì tự cuộn theo khi job mới xuất hiện; nếu user đã cuộn lên để đọc thì giữ nguyên vị trí
- **Copy button:** Dùng `navigator.clipboard.writeText()`, hiển thị toast "Copied!" 2s
- **Preview button:** Mở modal overlay toàn màn hình, hiển thị transcript dạng formatted
- **Download dropdown:** `.txt` hoặc `.srt` (nếu transcript có timestamps)
- **Empty state:** Khi chưa chọn job nào → hiện placeholder "← Chọn một video để xem transcript"

### Responsive

- Desktop ≥ 768px: 2 cột như trên
- Mobile < 768px: stack dọc (sidebar collapse thành drawer, mở bằng nút toggle)

## Export: Preview, Download .txt, Download .srt

### Actions trong detail panel

```
┌─ Title ──────────────────────────────┐
│  [Copy]  [Preview]  [Download .txt ▼]│  ← dropdown có .txt / .srt
└──────────────────────────────────────┘
```

### Preview
- Mở modal overlay toàn màn hình (90vw × 85vh, scrollable)
- Cùng nội dung transcript, font lớn hơn (16px), line-height 1.6
- Nút [Đóng] góc trên phải + Esc + click ngoài

### Download .txt
- Endpoint: `GET /api/jobs/:id/download?format=txt`
- Server stream file `transcripts/.../<video>.txt` với header:
  ```
  Content-Disposition: attachment; filename="<slug>.txt"
  Content-Type: text/plain; charset=utf-8
  ```

### Download .srt
- Endpoint: `GET /api/jobs/:id/download?format=srt`
- Convert transcript sang định dạng SRT (nếu có timestamps):
  ```
  1
  00:00:01,500 --> 00:00:04,200
  First line of subtitle
  
  2
  00:00:04,500 --> 00:00:07,800
  Second line
  ```
- Nếu transcript không có timestamps → trả 400 với error "SRT requires timestamped transcript"
- Job lưu `transcriptSegments: [{ start, duration, text }]` khi fetch (dùng cho cả SRT và ETA)

### Format thời gian SRT
```js
function formatSrtTime(seconds) {
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = Math.floor(seconds % 60);
  const ms = Math.round((seconds % 1) * 1000);
  return `${pad(h,2)}:${pad(m,2)}:${pad(s,2)},${pad(ms,3)}`;
}
```

## Error handling & Edge cases

### Phân loại lỗi

| Lỗi | Cách xử lý | Trạng thái |
|-----|------------|------------|
| URL không hợp lệ | Trả `400` ngay khi POST, không tạo job | — |
| Video không có phụ đề | Ghi log, đánh dấu job `error`, message "No captions available" | `error` |
| Video bị xóa / private | `error: "Video unavailable"` | `error` |
| **YouTube block IP (429)** | Worker dừng tất cả job đang `fetching` → `blocked`, sleep 30s, retry 1 lần duy nhất. Nếu vẫn fail → `error`, các job `queued`/`waiting` tiếp theo **dừng xử lý** cho đến khi user bấm Resume | `blocked` |
| Network timeout | `error: "Network timeout after 30s"` | `error` |
| yt-dlp crash / exit non-zero | Log stderr, `error: "yt-dlp failed: <message>"` | `error` |
| File write fail (disk full) | `error: "Cannot write transcript file"` | `error` |

### "Block" semantics

- Khi **1 job** bị block → worker dừng toàn bộ hàng đợi
- UI hiện banner lớn: "⚠ YouTube đang chặn IP. Đợi ~1h rồi bấm [Resume]."
- Nút **Resume** → `POST /api/jobs/resume` → set tất cả `blocked`/`queued` về `queued`, worker chạy lại
- Job `error` (không phải block) **không** tự retry, để user quyết định (bấm [Retry] trên job)

### ETA calculation

`etaSeconds` của 1 job được tính từ 2 thành phần:
1. **Sleep còn lại** nếu job đang `waiting`: `random(1, 2) - elapsedSinceWaiting`
2. **Fetch time ước lượng** nếu job đang `fetching`: dựa trên số segments đã lấy / tổng segments. Tổng segments ước lượng = số segments tối đa phổ biện (3000) trừ khi yt-dlp trả về `duration` thì dùng `duration / avgSegmentLength (~4s)`. Cập nhật mỗi segment nhận được.

`etaSeconds` cho toàn queue: tổng ETA của tất cả job `queued` + `waiting` + `fetching`. Hiển thị ở header.

### Idempotency & resume sau restart

- Khi restart server → đọc `data/jobs.json` → khôi phục state
- Job `fetching`/`expanding`/`waiting` khi restart → set về `queued` (chưa xong, xử lý lại)
- Job `done` → giữ nguyên, file transcript vẫn còn trên disk
- File transcript đã tồn tại → skip (giống `--force` = false mặc định)

### URL handling
- Link dạng `watch?v=XXX&list=PLxxx` mặc định coi là playlist (lấy toàn bộ video)
- Playlist tự sinh (`list=RD...` — radio/mix) bị bỏ qua vì dài vô hạn; chỉ lấy đúng video trong link
- Link trùng nhau giữa các dòng input được lọc tự động (check theo `videoId`)
- Video trùng tiêu đề được thêm hậu tố `-2`, `-3` để không ghi đè nhau

## File layout cuối cùng

```
get_transcript/
├── package.json
├── server.js                       # Express entry
├── src/
│   ├── api/
│   │   ├── routes.js               # Express routes
│   │   └── sse.js                  # SSE broadcaster
│   ├── queue/
│   │   ├── store.js                # jobs Map + persist
│   │   ├── worker.js               # ticker, processNext
│   │   └── sse-bus.js              # event emitter
│   ├── yt/
│   │   ├── expand.js               # gọi yt-dlp-wrap
│   │   └── fetchTranscript.js      # gọi youtubei
│   ├── format/
│   │   └── srt.js                  # convert segments -> SRT
│   └── util/
│       ├── slugify.js
│       └── sleep.js
├── public/                         # static files (frontend)
│   ├── index.html
│   ├── css/style.css
│   └── js/
│       ├── main.js
│       ├── store.js
│       ├── api.js
│       └── components/
│           ├── sidebar.js
│           ├── jobItem.js
│           ├── detail.js
│           ├── transcript.js
│           ├── progressBar.js
│           └── previewModal.js
├── test/
│   ├── slugify.test.js
│   ├── store.test.js
│   ├── worker.test.js
│   ├── srt.test.js
│   └── api.integration.test.js
├── data/
│   └── jobs.json                   # auto-generated
└── transcripts/                    # auto-generated
    └── ...
```

## Testing strategy

### Unit tests (Jest)
- `slugify.test.js` — chuẩn hóa tên file (Unicode, ký tự đặc biệt, trùng tên)
- `store.test.js` — persist/load `jobs.json`, atomic write, recovery sau restart
- `worker.test.js` — chuyển trạng thái đúng, không xử lý song song, block dừng queue
- `srt.test.js` — format thời gian đúng, segments -> SRT string

### Integration test
- Mock `yt-dlp-wrap` + `youtubei`, kiểm tra flow từ `POST /api/jobs` → `done`
- Verify SSE events được emit đúng thứ tự
- Verify file transcript được ghi ra đúng vị trí

### Manual test checklist
- [ ] Paste 1 video lẻ → done, transcript hiển thị
- [ ] Paste 1 playlist → expand ra N job, xử lý tuần tự
- [ ] Click job done → transcript hiện, copy/preview/download hoạt động
- [ ] Scroll sidebar nhiều job, click chọn, đổi job khác
- [ ] Download .txt — file đúng nội dung
- [ ] Download .srt — file đúng format (nếu có timestamps)
- [ ] Giả lập 429 → UI hiện banner Resume
- [ ] Bấm Resume → queue chạy lại
- [ ] Restart server giữa chừng → state được khôi phục
- [ ] Mobile view (drawer toggle)

## Câu lệnh chạy

```bash
npm install
node server.js                    # mặc định port 3000
PORT=8080 node server.js
```

Mở browser: `http://localhost:3000`

## Rủi ro & giảm thiểu

| Rủi ro | Giảm thiểu |
|--------|------------|
| `yt-dlp-wrap` API khác CLI Python | Test expand với 1 playlist thật + 1 video lẻ trong integration test |
| `youtubei` JS port có thể bị YouTube chặn sớm hơn Python lib | Theo dõi issue GitHub; fallback: gọi trực tiếp InnerTube HTTP endpoint từ Node fetch |
| yt-dlp CLI cần cài trên máy | Document rõ trong README; kiểm tra `yt-dlp --version` lúc server start |
| SSE qua reverse proxy bị timeout | Heartbeat 15s, document cấu hình nginx `proxy_read_timeout 3600s` |
| File JSON lớn nếu queue nhiều nghìn job | Giới hạn MVP: chấp nhận tốc độ; nếu cần scale chuyển SQLite |

## Mở rộng trong tương lai (không làm bây giờ)

- Tùy chỉnh sleep interval qua UI
- Tùy chỉnh ngôn ngữ qua UI
- Dark mode
- Retry job error từ UI
- Export toàn bộ playlist thành 1 file zip
- SQLite thay JSON khi cần scale
- Authentication + multi-user
