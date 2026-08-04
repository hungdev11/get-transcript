# get_transcript

Lấy transcript (phụ đề) từ video hoặc playlist YouTube, lưu thành file `.txt`.

- Nhận link video lẻ **hoặc** playlist — playlist tự expand ra toàn bộ video
- Đặt tên file theo tiêu đề video, playlist gom vào một thư mục riêng
- Điều tiết tốc độ để tránh bị YouTube chặn IP
- Bị chặn giữa chừng thì dừng sớm; chạy lại tự bỏ qua file đã tải

## Cài đặt

Cần Python 3.9 trở lên (đang chạy trên 3.14).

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

## Chạy nhanh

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

## Cách chạy khác

```bash
python3 run.py <url> [<url> ...]   # link trực tiếp, bỏ qua input.txt
python3 run.py -l en               # ưu tiên tiếng Anh (mặc định: vi en)
python3 run.py -t                  # kèm mốc thời gian [00:01]
python3 run.py -d bai-giang        # đổi thư mục xuất
python3 run.py -f                  # tải lại cả file đã có
python3 run.py --no-playlist       # link có list= thì chỉ lấy đúng video đó
```

Xem hết tham số: `python3 run.py --help`

## Chạy tách 2 bước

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

## Khi bị YouTube chặn

YouTube giới hạn số lần lấy phụ đề từ một IP. Chạm ngưỡng thì script dừng:

```
[42/100] bị chặn — chờ 30s rồi thử lại...
[42/100] vẫn bị chặn — DỪNG

Còn 59 video chưa lấy.
Chờ ít nhất 1 tiếng rồi chạy lại: python3 run.py --skip-expand
(file đã tải sẽ tự động bỏ qua)
```

Chờ rồi chạy lại đúng lệnh nó gợi ý. Không mất dữ liệu — file đã tải được giữ nguyên và bỏ qua.

**Chặn kéo dài bao lâu?** Đo thực tế trên máy này: sau **1 giờ vẫn chưa hết**. Google không công bố thời gian, không trả header `Retry-After`, và thời gian có thể thay đổi tùy mức độ vi phạm. Đừng chạy lại liên tục — mỗi lần thử khi đang bị chặn có thể kéo dài thêm thời gian.

Muốn tự đo trên máy bạn:

```bash
python3 measure_unblock.py     # poll mỗi 5 phút, ghi unblock_log.txt
```

Nếu hay bị chặn, nghỉ lâu hơn giữa c��c video:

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

### InnerTube không loại bỏ được nhu cầu gọi `/api/timedtext`

`youtube-transcript-api` đã dùng InnerTube (`youtubei/v1/player`) sẵn rồi. Đo trên IP đang bị chặn:

| Request | Kết quả |
|---|---|
| `GET /watch` | 200 OK |
| `POST youtubei/v1/player` (InnerTube) | 200 OK |
| `GET /api/timedtext` | **429** |

InnerTube vẫn làm tốt việc của nó: trả về metadata, danh sách caption track, ngôn ngữ, thời lượng. Nó chỉ **không trả về nội dung transcript** — muốn có chữ vẫn phải GET `timedtext`, và đó mới là chỗ bị giới hạn.

### Đã loại trừ những gì (có đo)

Tất cả thử nghiệm dưới đây chạy trên cùng một IP đang bị chặn, cùng thời điểm. Không cái nào đổi được kết quả 429:

| Giả thuyết | Đã thử | Kết quả |
|---|---|---|
| Chỉ phụ đề auto-generated bị chặn | `kind=asr` và creator-upload | Cả hai đều 429 |
| Client khác trả URL dùng được | ANDROID, WEB, MWEB, TVHTML5, IOS, ANDROID_CREATOR, ANDROID_MUSIC | Chỉ ANDROID/IOS có caption tracks; URL khác nhau nhưng **đều 429**. Các client còn lại: `LOGIN_REQUIRED` hoặc `UNPLAYABLE` |
| Thiếu cookie / sai User-Agent | Session mới không cookie; UA Chrome; kèm `Referer`+`Origin` | Đều 429 |
| Định dạng phụ đề | `fmt=json3`, `fmt=srv3`, không `fmt` | Đều 429 |
| Tầng giao thức (Python vs trình duyệt) | `curl --http2`, `curl --http1.1` | Đều 429 |

Nội dung trả về là trang chặn "Sorry..." của Google: *"automated queries. To protect our users, we can't process your request right now."* — không kèm `Retry-After` hay header rate-limit nào.

**Kết luận:** giới hạn áp ở tầng IP/hạ tầng, không phải ở đặc điểm request. Tối ưu phía client chỉ giảm số lần chạm ngưỡng, không loại bỏ được nó.

### URL timedtext có thể cache

URL trả về từ InnerTube được ký, `expire` sau **~7 giờ**, và tham số `ip` là `0.0.0.0` (không khóa vào IP). Nghĩa là URL cache lại và dùng sau vẫn hợp lệ.

Nhưng cache URL **không giúp lách 429** — đã thử gọi lại chính URL đã ký từ session sạch, vẫn 429. Cache chỉ giúp bớt một lần gọi InnerTube khi retry.

## Mã thoát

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

## Cấu trúc

| File | Vai trò |
|---|---|
| `run.py` | Chạy cả 2 bước — dùng file này |
| `expand_links.py` | Bước 1: playlist/video → `video_links.txt` |
| `yt_transcript.py` | Bước 2: `video_links.txt` → file transcript (gọi API) |
| `ytcommon.py` | Phân tích URL, chuẩn hóa tên file |
| `measure_unblock.py` | Đo thời gian bị chặn (poll tới khi hết) |
| `test_block_logic.py` | Kiểm thử logic chặn/nghỉ/mã thoát |

Hai script bước 1 và bước 2 chạy độc lập được, tham số riêng: `python3 expand_links.py --help`

## Kiểm thử

```bash
python3 test_block_logic.py
```

Giả lập lỗi nên chạy được không cần mạng, và không bị ảnh hưởng khi IP đang bị chặn.

## Ghi chú

- Link dạng `watch?v=XXX&list=PLxxx` được coi là playlist, lấy toàn bộ video. Dùng `--no-playlist` nếu chỉ muốn một video.
- Playlist tự sinh (`list=RD...` — radio/mix) bị bỏ qua vì dài vô hạn; chỉ lấy đúng video trong link.
- Link trùng nhau giữa các dòng input được lọc tự động.
- Video trùng tiêu đề được thêm hậu tố `-2`, `-3` để không ghi đè nhau.
- Chạy tuần tự, không song song — chạy song song làm tăng nguy cơ bị chặn.
- Tự cache InnerTube API key — **tối ưu hiệu năng, không phải cách tránh bị chặn.** Thư viện vốn tải lại ~1.2 MB HTML cho *mỗi* video chỉ để trích một chuỗi giống hệt nhau. Cache lại giảm 3 → 2 request/video và ~90% băng thông (đo trên 3 video: 3934 KB → 410 KB). Ít request thừa thì giảm xác suất chạm ngưỡng, nhưng không loại bỏ được giới hạn. Tắt bằng `--no-key-cache`.
- Video không có phụ đề, bị xóa, hoặc giới hạn độ tuổi sẽ được ghi nhận và bỏ qua, không làm dừng cả lượt chạy.

Thiết kế chi tiết và các phương án đã cân nhắc: `docs/superpowers/specs/`
