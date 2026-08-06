# Cat Loader — Loading States cho mọi Async Action

**Ngày:** 2026-08-06
**Trạng thái:** Approved

## Mục tiêu

Thay thế các chỗ hiện đang hiển thị loading một cách không nhất quán (text `"Đang xử lý..."`, plain `disabled`, hoặc không có gì) bằng một component loading dùng ảnh GIF con mèo (`Xuw0.gif`) cho mọi async action trong app.

Hai kiểu loading:
1. **Inline tại nút** — ảnh GIF nhỏ (1em) hiển thị cạnh/đè lên label của button đang xử lý
2. **Overlay toàn trang** — backdrop mờ + GIF lớn (96px) ở giữa, dùng cho thao tác lớn ảnh hưởng toàn queue

## Asset

- Di chuyển `Xuw0.gif` → `public/loading/cat-loader.gif`
- Serve qua `express.static('public')` đã có — URL: `/loading/cat-loader.gif`
- File 471KB, không optimize

## Phạm vi

### Trong phạm vi

- Tạo component helper `public/js/components/loading.js`
- CSS cho `.btn-loader` và `#app-loader-overlay` trong `style.css`
- Áp dụng cho tất cả async actions ở sidebar, detail, qaThread, settingsModal, playlistGroup, jobItem

### Ngoài phạm vi (YAGNI)

- Không đổi logic timeout/abort hiện tại
- Không đổi text tiếng Việt "Đang xử lý..."
- Không optimize GIF
- Không thêm dark mode

## Thiết kế component

### `public/js/components/loading.js`

Export 2 helper:

```js
// 1. Inline button loading
// btn: HTMLButtonElement
// asyncFn: () => Promise<T>
// opts: { label?: string = 'Đang xử lý...', keepText?: bool = false }
//   - keepText: true = không đổi label, chỉ thêm GIF đầu (cho các nơi đã có
//     label riêng như 'Đang tóm tắt (tab ẩn)...', 'Đang hỏi...', 'Đang tạo gợi ý...')
// Returns: Promise<T> (rethrow để caller xử lý error)
export async function withButtonLoading(btn, asyncFn, opts = {})

// 2. Page overlay
// counter-based: showOverlay increments, hideOverlay decrements; DOM chỉ
// remove khi counter về 0. Tránh race khi 2+ thao tác đồng thời.
export function showOverlay(label = 'Đang xử lý...')
export function hideOverlay()
```

`withButtonLoading`:
- Lưu `btn.dataset.origLabel = btn.textContent` nếu chưa có
- `btn.disabled = true`
- Nếu `!keepText`: set `btn.innerHTML = '<img src="/loading/cat-loader.gif" class="btn-loader">' + (opts.label || 'Đang xử lý...')`
- Nếu `keepText`: prepend GIF vào trước text hiện tại
- `try { return await asyncFn() } finally { restore }`

Restore:
- `btn.disabled = false`
- `btn.textContent = btn.dataset.origLabel || ''`
- `delete btn.dataset.origLabel`

`showOverlay`:
- Counter ++ (module scope)
- Nếu DOM đã tồn tại: chỉ update label, return
- Nếu chưa: tạo `<div id="app-loader-overlay" aria-live="polite">` với backdrop + `<img>` + label, append body
- Click backdrop KHÔNG đóng (modal mode)
- `ESC` chỉ đóng nếu `opts.dismissable === true` (không dùng ở MVP)

`hideOverlay`:
- Counter --
- Nếu counter > 0: return
- Nếu counter <= 0: remove DOM

### `public/css/style.css` — 3 rule mới (append cuối file)

```css
.btn-loader {
  width: 1em;
  height: 1em;
  vertical-align: -0.15em;
  margin-right: 4px;
}

#app-loader-overlay {
  position: fixed;
  inset: 0;
  background: rgba(0, 0, 0, 0.4);
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 12px;
  z-index: 9999;
  color: white;
  font-size: 14px;
}

#app-loader-overlay img {
  width: 96px;
  height: 96px;
}
```

Spinner hiện tại (`.spinner`) giữ nguyên — vẫn dùng cho ping panel trong settings modal (GIF to quá).

## Application points

| File | Vị trí | Loại |
|---|---|---|
| `public/js/components/sidebar.js` | submit form | overlay + disable form |
| `public/js/components/sidebar.js` | resume all button | overlay |
| `public/js/components/sidebar.js` | clear all button | overlay |
| `public/js/components/sidebar.js` | `onDelete` (per-job) | button inline |
| `public/js/components/sidebar.js` | `onRetry` (per-job) | button inline |
| `public/js/components/sidebar.js` | `onReload` (per-job) | button inline |
| `public/js/components/playlistGroup.js` | delete playlist | button inline |
| `public/js/components/playlistGroup.js` | ZIP download | không — `<a>` tải file |
| `public/js/components/jobItem.js` | reload (↻) button | button inline (truyền qua helpers.onReload) |
| `public/js/components/playlistGroup.js` | delete children calls | button inline (pass-through) |
| `public/js/components/detail.js` | summarize / re-summarize button | button inline, `keepText: true` (giữ label riêng) |
| `public/js/components/detail.js` | `renderJobError` retry button | button inline |
| `public/js/components/detail.js` | `renderJobBlocked` resume button | button inline |
| `public/js/components/qaThread.js` | ask submit button | button inline, `keepText: true` |
| `public/js/components/qaThread.js` | regenerate suggestions button | button inline, `keepText: true` |
| `public/js/components/settingsModal.js` | save (ping) | giữ spinner hiện tại, **không** đổi |
| `public/js/components/settingsModal.js` | refresh models button | button inline |
| `public/js/components/settingsModal.js` | clear key button | giữ (instant toast) |
| `public/js/components/promptSettingsModal.js` | save | không — setConfig sync localStorage |
| `public/js/components/transcript.js` | copy | toast đã có, instant |
| `public/js/components/previewModal.js` | open | không — synchronous DOM |

## Edge cases

- **Tab visibility change**: helper detect `document.visibilityState`; nếu `keepText: false` và tab ẩn, set label = `'Đang xử lý (tab ẩn)...'` (giống pattern hiện tại ở detail.js). Khi tab hiện lại, restore.
- **Abort/timeout**: `finally` đảm bảo restore dù throw
- **Multiple in-flight buttons**: mỗi `withButtonLoading` quản lý `btn.dataset.origLabel` riêng — không xung đột
- **Overlay stacking**: counter; `hideOverlay` chỉ remove DOM khi về 0
- **Dedupe GIF**: 1 request cached bởi browser
- **Failure path**: button inline restore label gốc trong `finally` — hiển thị error qua `alert()`/`showToast()` như hiện tại
- **SettingsModal ping**: đang dùng spinner nhỏ 12px trong panel — không đổi. Lý do: panel hiển thị text thông báo kèm spinner, GIF to sẽ phá layout.

## Testing

Manual:
- Submit 1 job hợp lệ → overlay xuất hiện ngay khi gọi `api.submitJob`, biến mất khi response
- Clear all khi queue rỗng → button disabled, không gọi API
- Tóm tắt video → GIF xuất hiện trong nút, label đổi "Đang tóm tắt..."
- Ẩn tab khi đang tóm tắt → label thành "Đang tóm tắt (tab ẩn)..."
- Hỏi AI → GIF trong nút "Đang hỏi..."
- 2 thao tác đồng thời (vd: resume + tóm tắt khác job) → overlay tăng counter, chỉ ẩn khi cả 2 xong

## Risks

- **471KB GIF**: assets lớn cho mỗi nút. Nếu user mở app nhiều tab → cache chia sẻ nên OK, nhưng lần đầu load có thể chậm ~0.5s. *Mitigation*: pre-load `<link rel="preload">` trong `index.html`.
- **Z-index 9999 đụng modal**: `#preview-modal`, `#settings-modal`, `#prompt-settings-modal` không set z-index cao hơn → không xung đột. *Verify*: nếu modal có z-index ≥ 9999, overlay sẽ nằm dưới modal — sẽ check.
- **Visibility change override label**: nếu user đang dùng `keepText: true` (giữ label custom), visibility change không override. Đây là chủ ý — caller đã kiểm soát label.
