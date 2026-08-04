# Chống block khi lấy transcript hàng loạt

Ngày: 2026-08-03
Trạng thái: đã duyệt

## Bối cảnh

`yt_transcript.py` bắn request liên tiếp không nghỉ. Sau khoảng 30 lần fetch,
YouTube chặn IP. Lỗi hiện tại đã xác minh trực tiếp:

```
EXC TYPE: IpBlocked
MRO: ['IpBlocked', 'RequestBlocked', 'CouldNotRetrieveTranscript',
      'YouTubeTranscriptApiException', 'Exception']
```

Quy mô sử dụng: vài chục đến vài trăm video, chạy thủ công.

## Những gì đã loại trừ (có kiểm chứng)

**Đổi sang yt-dlp: vô ích.** Cùng IP, cùng video, cùng thời điểm:

| Công cụ | Kết quả |
|---|---|
| youtube-transcript-api | `IpBlocked` |
| yt-dlp `--write-auto-subs` | `HTTP Error 429: Too Many Requests` |

Cả hai gọi cùng endpoint `timedtext`. Lời khuyên phổ biến "chuyển sang yt-dlp
cho đỡ bị chặn" không áp dụng.

**Cookie/đăng nhập: không dùng được.** `youtube-transcript-api` 1.2.4 không có
tham số `cookie_path`; source ghi rõ cookie auth "temporarily disabled".

**Proxy: thừa ở quy mô này.** `WebshareProxyConfig` có sẵn và hoạt động, nhưng
tốn tiền và chỉ đáng khi chạy tự động hàng ngày hoặc hàng nghìn video.

**Bỏ metadata cho video lẻ: không tiết kiệm.** Đo thực tế: `extract_flat=False`
1.00s, `extract_flat='in_playlist'` 1.03s. Ý tưởng này đã bị loại.

## Phát hiện phụ

Khi bị chặn, yt-dlp vẫn liệt kê được metadata và danh sách phụ đề bình thường.
YouTube chỉ chặn riêng endpoint phụ đề, không chặn toàn IP.

Hệ quả: `expand_links.py` vẫn chạy tốt kể cả khi đang bị chặn.

## Thiết kế

Chỉ sửa `yt_transcript.py`. `expand_links.py` và `ytcommon.py` giữ nguyên.

### 1. Điều tiết tốc độ

Nghỉ ngẫu nhiên trong khoảng `[min, max]` giây giữa các lần fetch. Mặc định
1.0–2.0s. Ngẫu nhiên để tránh tạo nhịp đều đặn dễ bị nhận diện.

Không nghỉ khi:
- Trước video đầu tiên và sau video cuối cùng
- File đã tồn tại và bị bỏ qua (không có request nào được bắn đi)
- URL không hợp lệ (không có request nào được bắn đi)

Tham số: `--sleep MIN MAX`. Đặt `--sleep 0 0` để tắt.

### 2. Dừng sớm khi bị chặn

Bắt `RequestBlocked` (lớp cha của `IpBlocked`) và `YouTubeRequestFailed`:

1. Lần đầu gặp: chờ 30s, thử lại đúng video đó một lần
2. Vẫn chặn: dừng ngay, không bắn thêm request nào

Bộ đếm retry là toàn cục cho cả lần chạy, không phải cho từng video — sau khi
đã dùng một lần chờ 30s, lần chặn tiếp theo dừng luôn.

Tham số: `--block-wait 30` (0 = dừng ngay không thử lại).

Thông báo khi dừng:

```
[42/100] bị chặn — chờ 30s rồi thử lại...
[42/100] vẫn bị chặn — DỪNG

Đã xong 41/100, còn 59 video.
Chờ ít nhất 1 tiếng rồi chạy lại: python3 yt_transcript.py
(file đã tải sẽ tự động bỏ qua)
```

### 3. Phân biệt lỗi chặn với lỗi video

Lỗi riêng của một video thì ghi nhận rồi chạy tiếp, không dừng:
`TranscriptsDisabled`, `NoTranscriptFound`, `VideoUnavailable`,
`AgeRestricted`, `PoTokenRequired`, `InvalidVideoId`.

Chỉ `RequestBlocked` (gồm `IpBlocked`) và `YouTubeRequestFailed` mới kích hoạt
dừng sớm.

Phân loại bằng lớp exception, không phải chuỗi thông báo.

### 4. Mã thoát

| Mã | Ý nghĩa |
|---|---|
| 0 | Bình thường (kể cả có vài video lỗi riêng lẻ) |
| 1 | Tất cả đều lỗi |
| 2 | Dừng vì bị chặn, còn video chưa lấy |

Mã 2 để phân biệt "chạy lại sẽ có thêm dữ liệu" với "chạy lại cũng vô ích".

## Ý nghĩa của "tối ưu"

Trong ràng buộc an toàn, tối ưu là *không phí request*, không phải chạy nhanh:

- Skip file đã có — đã hiện thực
- Dừng ngay khi bị chặn thay vì bắn thêm 50 request chắc chắn thất bại

100 video ≈ 3 phút. Chạy song song bị loại vì mâu thuẫn trực tiếp với mục tiêu
không bị chặn.

## Rủi ro

Throttle giảm mạnh nhưng không loại bỏ được rủi ro — YouTube không công bố
ngưỡng, và ngưỡng thay đổi theo thời gian. Khoảng nghỉ 1-2s dựa trên khuyến
nghị cộng đồng, chưa được kiểm chứng độc lập.

Cơ chế dừng sớm + resume đảm bảo bị chặn chỉ gây chậm, không mất dữ liệu.

## Kiểm thử

IP hiện đang bị chặn, nên các phép thử có gọi mạng thật cần chờ. Có thể kiểm
chứng ngay mà không cần mạng:

- Phân loại exception: giả lập từng loại, xác nhận loại nào dừng loại nào tiếp
- Bỏ qua nghỉ: xác nhận không nghỉ khi file đã có
- Mã thoát: xác nhận đúng 0/1/2 theo từng kịch bản
- Retry một lần: xác nhận lần chặn thứ hai dừng luôn

Cần mạng (chờ hết chặn):
- Chạy hết một playlist với throttle bật
- Dừng giữa chừng rồi chạy lại, xác nhận resume đúng
