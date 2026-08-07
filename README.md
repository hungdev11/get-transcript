# get_transcript

> **Tóm tắt / Overview**: Công cụ lấy transcript + tóm tắt video YouTube bằng AI.  
> AI-powered YouTube transcript fetcher + summarizer. Two interfaces:
> a Node.js web app and a Python CLI.

Hai giao diện: web UI (Node.js) cho tương tác trực quan, và CLI Python cho scripting / batch.  
Two interfaces: a Node.js web UI for interactive use, and a Python CLI for scripting and batch ops.

---

## Tính năng / Features

- Lấy transcript từ YouTube (caption có sẵn, hoặc Whisper fallback cho video không có phụ đề).  
  Auto-fetch YouTube transcripts — captions first, Whisper fallback when none exist.
- Tóm tắt bằng AI qua nhiều provider (Gemini, OpenRouter, Anthropic, OpenAI-compatible).  
  AI summarization across multiple providers (Gemini, OpenRouter, Anthropic, OpenAI-compatible).
- Hỗ trợ playlist, batch nhiều video, ZIP download.  
  Playlist + batch support with ZIP download.
- Hỏi đáp về nội dung video (Q&A thread).  
  Q&A about video content with persistent history.
- UI song ngữ: Tiếng Việt + English.  
  Multi-language UI (Vietnamese + English).
- 3 chế độ giao diện: sáng / tối / theo hệ thống.  
  3 theme modes: light / dark / system.
- Chọn ngôn ngữ tóm tắt (vi / en) trước khi submit.  
  Pick the summary language before submitting a job.
- SSE-based real-time progress cho từng job.  
  Server-sent events for real-time per-job progress.
- Prompt có sẵn cho nhiều kiểu tóm tắt (key points, outline, deep-dive, books…).  
  Built-in prompts for several summary styles (key points, outline, deep-dive, books…).

---

## Web UI (Node.js) — Khuyên dùng / Recommended

Single-page Express app. Server chỉ làm expand link + fetch transcript + summarize prompt.  
Single-page Express app. The server only expands links, fetches transcripts, and renders the prompt — AI calls go straight from the browser to the provider.

### Yêu cầu / Prerequisites

- Node.js ≥ 18 (tested trên / tested on 22.x)
- npm
- `yt-dlp` có sẵn trong PATH (dùng cho / on `PATH` for download fallback)
- Optional: `ffmpeg` (audio extraction cho Whisper fallback)

### Cài đặt / Install

```bash
git clone <repo>
cd get_transcript
npm install
```

Không cần API key để chạy — chỉ cần khi bạn muốn dùng tính năng tóm tắt.  
No API key needed to run — only when you actually use the AI summarizer.

### Chạy / Run

```bash
# Production
npm start

# Dev (auto-reload khi file thay đổi / auto-reload on file changes)
npm run dev
```

Mặc định server mở ở `http://localhost:3367`. Đổi bằng biến `PORT`.  
The server listens on `http://localhost:3367` by default. Override with the `PORT` env var.

### Cấu hình / Configuration

Tất cả qua biến môi trường — không có file `.env.example`, đặt trực tiếp trong shell hoặc trình quản lý process.  
All configuration via environment variables — there is no `.env.example`; set them in your shell or process manager.

| Biến / Var | Mặc định / Default | � nghĩa / Meaning |
|---|---|---|
| `PORT` | `3367` | Cổng HTTP / HTTP port |
| `DATA_DIR` | `./data` | Lưu `jobs.json` + summaries / holds `jobs.json` + summaries |
| `TRANSCRIPTS_DIR` | `./transcripts` | Thư mục ghi file `.txt` / where transcript `.txt` files land |
| `PROMPTS_DIR` | `./prompts` | Thư mục prompt tóm tắt / directory of summarize prompts |
| `MAX_JOBS` | `150` | Số job tối đa lưu trong store / cap on retained jobs |

### Bảo mật API key / API key privacy

App dùng API key **phía client** — trình duyệt giữ key trong `localStorage` và gọi thẳng tới provider AI. Server không bao giờ thấy key.  
The app uses **client-side** API keys — your browser stores the key in `localStorage` and calls the AI provider directly. The server never sees it.

> **API key MUST never reach the backend (browser-only localStorage).**
> Đây là security constraint cốt lõi của dự án. Xem chi tiết cách gọi ở `public/js/summarize-client.mjs` (`callLLM`, `withLLM`).  
> This is a hard project constraint. See `public/js/summarize-client.mjs` (`callLLM`, `withLLM`) for the call path.

### Tính năng UI / UI features

#### Dark mode / Chế độ tối

Bấm nút theme trên header (`🖥` → `☀` → `🌙`) để xoay light / dark / system. Preference lưu vào `localStorage` key `app.theme`.  
Click the theme button on the header (`🖥` → `☀` → `🌙`) to cycle light / dark / system. Preference is persisted to `localStorage` as `app.theme`.

#### i18n (vi + en)

Bấm nút locale (`VI` / `EN`) trên header để đổi ngôn ngữ UI. Preference lưu vào `localStorage` key `i18n.locale`. Thêm locale mới bằng cách tạo `public/js/locales/<code>.json` với cùng key như `vi.json`.  
Click the locale button (`VI` / `EN`) on the header to switch UI language. Preference is persisted to `localStorage` as `i18n.locale`. Add new locales by creating `public/js/locales/<code>.json` with the same keys as `vi.json`.

#### Ngôn ngữ tóm tắt / Summary language

Dropdown cạnh ô URL cho phép chọn vi hoặc en. Lựa chọn gửi xuống worker qua field `languages[0]`. Server mặc định `vi` nếu frontend không gửi. Preference lưu vào `localStorage` key `app.summaryLanguage`.  
Pick vi or en from the dropdown next to the URL input. The choice is forwarded to the worker as `languages[0]`. The server defaults to `vi` if the frontend omits it. Preference is persisted to `localStorage` as `app.summaryLanguage`.

### Kiểm thử / Tests

```bash
node --experimental-vm-modules node_modules/jest/bin/jest.js
```

Test suite gồm cả server (Supertest) l�n các helper phía client.  
The test suite covers both the server (Supertest) and client-side helpers.

### Triển khai / Deploy

- Một Express server đơn lẻ, không cần database ngoài.  
  A single Express server, no external database required.
- State trên ổ đĩa: `data/jobs.json`, `data/summaries/`, `transcripts/`. Stateless nếu tính riêng app.  
  On-disk state: `data/jobs.json`, `data/summaries/`, `transcripts/`. The app itself is stateless.
- Đặt sau reverse proxy (nginx, Caddy). SSE hoạt động nếu **tắt buffering** ở proxy.  
  Run behind a reverse proxy (nginx, Caddy). SSE works fine as long as **buffering is disabled** at the proxy.
- Tài nguyên thấp; CPU tỉ lệ thuận với số worker slot chạy đồng thời.  
  Low memory footprint; CPU scales with concurrent worker slots.

---

## CLI Python (yt-dlp) — Legacy

> Single-file Python tool. Hữu ích cho scripting, batch ops, hoặc khi không cần web UI.  
> Single-file Python tool. Useful for scripting, batch ops, or when you don't need the web UI.

Lấy transcript (phụ đề) từ video hoặc playlist YouTube, lưu thành file `.txt`.

- Nhận link video lẻ **hoặc** playlist — playlist tự expand ra toàn bộ video
- Đặt tên file theo tiêu đề video, playlist gom vào một thư mục riêng
- Điều tiết tốc độ để tránh bị YouTube chặn IP
- Bị chặn giữa chừng thì dừng sớm; chạy lại tự bỏ qua file đã tải

### Cài đặt

Cần Python 3.9 tr� lên (đang chạy trên 3.14).

```bash
pip install yt-dlp youtube-transcript-api
```

| Thư viện | Vai trò | Bản đã kiểm chứng |
|---|---|---|
| `yt-dlp` | Lấy danh sách video + tiêu đề từ playlist | 2026.7.4 |
| `youtube-transcript-api` | Tải transcript | 1.2.4 |

Kiểm tra:

```bash
python3 -c "import yt_dlp, youtube_transcript_api; print('OK')"
```

### Chạy nhanh

Bỏ link vào `input.txt`, mỗi dòng một link:

```
https://www.youtube.com/playlist?list=PLREQ8S3NPaQs5tLAZSG163pHGKcwDowVA
https://youtu.be/jNQXAC9IVRw
# dòng bắt đầu bằng # bị bỏ qua
```

Rồi chạy:

```bash
python3 run.py
```

Kết quả:

```
transcripts/
├── great-books/                      ← playlist gom thành thư mục
│   ├── 01-great-books-1-secrets-of-the-universe.txt
│   ├── 02-great-books-2-homer-and-the-invention-of-the-human.txt
│   └── ...
└── me-at-the-zoo.txt                 ← video lẻ nằm ngoài
```

### Cách chạy khác

```bash
python3 run.py <url> [<url> ...]   # link trực tiếp, bỏ qua input.txt
python3 run.py -l en               # ưu tiên tiếng Anh (mặc định: vi en)
python3 run.py -t                  # kèm mốc thời gian [00:01]
python3 run.py -d bai-giang        # đ�i thư mục xuất
python3 run.py -f                  # tải lại cả file đã có
python3 run.py --no-playlist       # link có list= thì chỉ lấy đúng video đó
```

Xem hết tham số: `python3 run.py --help`

### Chạy tách 2 bước

Hữu ích khi muốn xem hoặc sửa danh sách video trước khi tải:

```bash
python3 run.py --links-only     # bước 1: input.txt -> video_links.txt
# mở video_links.txt, xóa bớt dòng không cần
python3 run.py --skip-expand    # bước 2: video_links.txt -> transcripts/
```

`video_links.txt` là file TSV, 4 cột:

```
url<TAB>tiêu đề<TAB>tên playlist<TAB>số thứ tự
```

Cột 2-4 để trống cũng được — khi đó file đặt tên theo video ID.

### Khi bị YouTube chặn

YouTube giới hạn số lần lấy phụ đề từ một IP. Chạm ngưỡng thì script d�ng:

```
[42/100] bị chặn — chờ 30s rồi thử lại...
[42/100] vẫn bị chặn — DỪNG

Còn 59 video chưa lấy.
Chờ ít nhất 1 tiếng rồi chạy lại: python3 run.py --skip-expand
(file đã tải sẽ tự động b� qua)
```

Chờ rồi chạy lại đúng lệnh nó gợi ý. Không mất dữ liệu — file đã tải được giữ nguyên và bỏ qua.

**Chặn kéo dài bao lâu?** Đo thực tế trên máy này: sau **1 gi� vẫn chưa hết**. Google không công bố thời gian, không trả header `Retry-After`, và thời gian có thể thay đổi tùy mức độ vi phạm. Đừng chạy lại liên tục — mỗi lần thử khi đang bị chặn có thể kéo dài thêm thời gian.

Muốn tự đo trên máy bạn:

```bash
python3 measure_unblock.py     # poll mỗi 5 phút, ghi unblock_log.txt
```

Nếu hay bị chặn, nghỉ lâu hơn giữa các video:

```bash
python3 run.py --sleep 3 6
```

**Không có cách nào lách được giới hạn này.** Đã kiểm chứng trên cùng một IP, cùng thời điểm:

| Cách | Kết quả |
|---|---|
| `youtube-transcript-api` | `IpBlocked` |
| `yt-dlp --write-auto-subs` | `HTTP Error 429` |

Cả hai gọi cùng một endpoint của YouTube, nên đổi thư viện không giúp ích. Đăng nhập bằng cookie cũng không dùng được — `youtube-transcript-api` 1.2.4 đã vô hiệu hóa tính năng này. Chỉ còn hai lựa chọn: đi chậm lại, hoặc dùng proxy residential xoay vòng (tốn phí, chỉ đáng khi cần tải hàng nghìn video).

Lấy *danh sách* video thì không bị ảnh hưởng — bước 1 vẫn chạy được ngay cả khi đang bị chặn.

### Mã thoát

| Mã | Ý nghĩa |
|---|---|
| 0 | Xong |
| 1 | Lỗi (không lấy được video nào) |
| 2 | Bị chặn — chạy lại sau sẽ lấy được thêm |

Dùng trong script:

```bash
python3 run.py
if [ $? -eq 2 ]; then
    sleep 1800
    python3 run.py --skip-expand
fi
```

### Cấu trúc

| File | Vai trò |
|---|---|
| `run.py` | Chạy cả 2 bước — dùng file này |
| `expand_links.py` | Bước 1: playlist/video → `video_links.txt` |
| `yt_transcript.py` | Bước 2: `video_links.txt` → file transcript (gọi API) |
| `ytcommon.py` | Phân tích URL, chuẩn hóa tên file |
| `measure_unblock.py` | Đo thời gian bị chặn (poll tới khi hết) |
| `test_block_logic.py` | Kiểm thử logic chặn/nghỉ/mã thoát |

Hai script bước 1 và bước 2 chạy độc lập được, tham số riêng: `python3 expand_links.py --help`

### Kiểm thử

```bash
python3 test_block_logic.py
```

Giả lập lỗi nên chạy được không cần mạng, và không bị ảnh hưởng khi IP đang bị chặn.

### Ghi chú

- Link dạng `watch?v=XXX&list=PLxxx` được coi là playlist, lấy toàn bộ video. Dùng `--no-playlist` nếu chỉ muốn một video.
- Playlist tự sinh (`list=RD...` — radio/mix) bị bỏ qua vì dài vô hạn; chỉ lấy đúng video trong link.
- Link trùng nhau giữa các dòng input được lọc tự động.
- Video trùng tiêu đề được thêm hậu tố `-2`, `-3` để không ghi đè nhau.
- Chạy tuần tự, không song song — chạy song song làm tăng nguy cơ bị chặn.
- Tự cache InnerTube API key — **tối ưu hiệu năng, không phải cách tránh bị chặn.** Thư viện vốn tải lại ~1.2 MB HTML cho *mỗi* video chỉ để trích một chuỗi giống hệt nhau. Cache lại giảm 3 → 2 request/video và ~90% băng thông (đo trên 3 video: 3934 KB → 410 KB). Ít request thừa thì giảm xác suất chạm ngưỡng, nhưng không loại bỏ được giới hạn. Tắt bằng `--no-key-cache`.
- Video không có phụ đề, bị xóa, hoặc giới hạn độ tuổi sẽ được ghi nhận và bỏ qua, không làm dừng cả lượt chạy.

Thiết kế chi tiết và các phương án đã cân nhắc: `docs/superpowers/specs/`

---

## Đóng góp / Contributing

- PRs welcome. Dùng test suite làm safety net. / PRs welcome. Use the existing test suite as a safety net.
- Với thay đổi UI, chạy `node --experimental-vm-modules node_modules/jest/bin/jest.js` trước khi commit. / For UI changes, run the Jest suite before committing.
- Thêm locale: copy `public/js/locales/vi.json` sang `<code>.json`, dịch, mở PR. / For new locales, copy `vi.json` to `<code>.json`, translate, then open a PR.
- Thêm AI provider: xem pattern adapter ở `public/js/providers.mjs`. / For new AI providers, follow the adapter pattern in `public/js/providers.mjs`.

## Cảm ơn / Acknowledgments

- `yt-dlp` — video/audio download
- `Whisper` — speech-to-text fallback
- `Gemini` / `OpenRouter` / `Anthropic` — AI summarization providers
- Built with [Claude Code](https://claude.com/claude-code)
