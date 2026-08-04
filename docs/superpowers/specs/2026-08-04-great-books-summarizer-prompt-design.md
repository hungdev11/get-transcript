# Great Books Summarizer Prompt — Design Spec

**Ngày tạo:** 2026-08-04
**Phiên bản:** 1.0
**Trạng thái:** Đã phê duyệt

## Mục đích

Tạo một prompt tái sử dụng để tóm tắt transcript video bài giảng triết học theo phong cách **Great Books** (một bộ môn Đại học Mỹ đọc các tác phẩm kinh điển Homer → Dante → Kant). Prompt phải:

- Tái dùng được cho **mọi bài** trong chuỗi Great Books (không cứng hóa theo bài 01)
- Có **ví dụ mẫu** để AI hiểu format (few-shot, tùy chọn)
- Sinh output **tiếng Việt**, giữ thuật ngữ gốc (Noumenon, Monad...)
- Output **đầy đủ cấu trúc** như `summarize_template.md` (~540 dòng, gồm 18 phần)
- Prompt phải **gọn** (mục tiêu: < 200 dòng cho phần `[PROMPT]`)

## Tài liệu tham chiếu

- `origin_template.md` — transcript gốc tiếng Anh, bài giảng "What is a great book?" (~60 phút)
- `summarize_template.md` — bản tóm tắt tiếng Việt có cấu trúc, 548 dòng

## Vị trí file

- Spec: `docs/superpowers/specs/2026-08-04-great-books-summarizer-prompt-design.md`
- Prompt thực tế: `prompts/great-books-summarizer.md`

## Cấu trúc file prompt

```
prompts/great-books-summarizer.md
├── [METADATA]           — tên, version, ngày, mô tả 1 dòng
├── [PROMPT]             — phần chính copy-paste vào AI
│   ├── Vai trò          — 2-3 câu định danh
│   ├── Nguyên tắc       — 6 quy tắc cứng (đánh số)
│   ├── Schema output    — 18 phần theo thứ tự
│   └── Quy tắc chất lượng — yêu cầu cho từng phần
├── [EXAMPLE-INPUT]      — trích ~10 dòng từ origin_template.md
├── [EXAMPLE-OUTPUT]     — bản rút gọn ~60 dòng từ summarize_template.md
└── [USAGE]              — 3 bước sử dụng
```

## Schema output (18 phần, đúng thứ tự template gốc)

| # | Phần | Mô tả ngắn |
|---|------|------------|
| 1 | `# Chủ đề` | 1 câu chứa insight cốt lõi |
| 2 | Metadata blockquote | Bài mấy / Tác phẩm / Nhóm / Thời lượng |
| 3 | Mục lục nhanh | Links Markdown |
| 4 | Câu hỏi trung tâm | Câu hỏi lớn của bài |
| 5 | Thông điệp cốt lõi | 1 đoạn |
| 6 | Kết luận cuối | 1 đoạn |
| 7 | Luận điểm 1..N | Giải thích / Lập luận / Ví dụ / Kết luận nhỏ + P0 bổ sung nếu then chốt |
| 8 | Định nghĩa & Khái niệm | Glossary |
| 9 | Framework / Mô hình tư duy | Models |
| 10 | Quy trình / Công thức | Procedures |
| 11 | Nguyên nhân → Kết quả | Causal chains |
| 12 | Cảnh báo / Điều kiện | Pitfalls |
| 13 | Phân loại luận điểm | 4 emoji |
| 14 | Knowledge Graph | Mermaid hoặc ASCII |
| 15 | Executive Summary | 5-10 câu |
| 16 | Mental Model | ASCII box diagram |
| 17 | Actionable Insights | Cần nhớ / Cần làm / Cần tránh |
| 18 | Self-test + Final Takeaways | 10 Q&A + 5 ý / 3 sai / 3 đáng nhớ |

## Nguyên tắc then chốt (6 quy tắc cứng)

1. Trung thành 100% với transcript — không thêm thông tin ngoài lề, không bịa
2. Giữ thuật ngữ gốc — Noumenon, Monad, Eudaimonia... không dịch
3. Phân loại luận điểm bắt buộc — 4 emoji ✅/🟡/🔵/🟣
4. P0 then chốt phải tách bạch — không gộp vào luận điểm chính
5. Output tiếng Việt, kèm thuật ngữ gốc khi cần
6. Ghi rõ `(góc nhìn người nói)` cho phần diễn giải chủ quan

## Quy tắc chất lượng

- Mỗi luận điểm: có 1 ví dụ cụ thể + 1 kết luận nhỏ
- Mỗi P0 bổ sung: tách bạch cơ chế, không lặp ý
- Mental Model + Knowledge Graph: cover đủ nhánh lớn
- Self-test: câu hỏi khái quát, đáp án 1-2 câu ngắn
- Final Takeaways: 5 ý chính / 3 hiểu sai / 3 câu đáng nhớ

## Hai chế độ sử dụng

1. **Chế độ tổng quát** — copy phần `[PROMPT]` rồi dán transcript vào
2. **Chế độ few-shot** — copy cả file, bao gồm `[EXAMPLE-INPUT]` + `[EXAMPLE-OUTPUT]`, cho output ổn định hơn

## Self-review checklist

- [x] Không có placeholder (TBD/TODO)
- [x] Internal consistency: schema 18 phần khớp với `summarize_template.md`
- [x] Scope: 1 file prompt + 1 file spec, đủ nhỏ cho 1 implementation cycle
- [x] Ambiguity: mỗi phần có mô tả ngắn rõ ràng; ví dụ minh họa cụ thể