# First-Time Onboarding — Design Spec

**Date:** 2026-08-05
**Status:** Approved (pending)
**Author:** persona-10 deep-dive
**Parent spec:** `2026-08-05-browser-side-gemini-qa-design.md`

## Goal

Reduce drop-off for casual users (persona 10 — không biết API key là gì,
chưa từng dùng AI summarize tool) by guiding them through 4 mandatory
setup steps via a dedicated welcome page. Make the API-key setup step
unmissable, the value proposition clear, and the path to first summary
≤ 5 minutes.

## Non-Goals

- No in-app tutorial overlays / coach marks (decided against — too noisy
  for repeat users; banner checklist is enough).
- No demo API key (đã có link hướng dẫn lấy free key).
- No video-tutorial embed on welcome page (user có thể skip page; nếu
  cần hướng dẫn sâu, link ngoài trong FAQ page P2).
- No new backend endpoints (everything is client-side state).

## Persona target

**Mai** (synthetic persona 10): casual viewer, xem video giải trí, thấy
tool hay nhưng không rành AI. Workflow mục tiêu: mở app → setup key →
paste URL → đọc summary. Drop-off hiện tại ước tính ~60% tại step "lấy
API key".

## Architecture

```
First visit                           Repeat visit
    │                                     │
    ▼                                     ▼
GET /              (rewrite rule)     GET /
    │                                     │
    ▼                                     ▼
localStorage.hasSeenOnboarding ?         │
    │                                     │
    ├── false ──► /welcome page     ───► (always serve /welcome on first visit)
    │                                     │
    └── true  ──► existing / (app)        │
                                          │
              ◄────────────────────────────┘
              (after click "Bắt đầu" on /welcome)
              sets localStorage.hasSeenOnboarding = true
```

**Routing**: server-side rewrite. `/welcome` → static `welcome.html`.
`/` → if `Accept: text/html` AND no `?direct=1` query AND localStorage
flag is empty (server cannot read localStorage — see "Limitations") →
**serve `/welcome` instead of `index.html`**.

## Limitations of server-side detection

Server cannot read `localStorage.hasSeenOnboarding`. Two workable
approaches:

**Approach A — always serve `/welcome`, JS redirects to `/` if flag set**:
- Pros: Trivial server change. Welcome page is single source of truth.
- Cons: 1 extra HTTP round-trip on every repeat visit.

**Approach B — serve `/` always, JS at top of `index.html` checks flag
and does `history.replaceState({}, '', '/welcome')` then `location.reload()`**:
- Pros: No extra round-trip for returning users.
- Cons: Visible flash before redirect; messy.

**Decision**: Approach A. The extra round-trip is ~5ms (same-origin
static asset), and the simplicity beats the flash artifact.

## Welcome page

**File**: `public/welcome.html` (new)

### Layout

```
┌─────────────────────────────────────────────────────────┐
│                                                         │
│                  🎬 YouTube Transcript                  │
│                                                         │
│         Tóm tắt video YouTube bằng AI Gemini           │
│                                                         │
│  ┌─────────────────────────────────────────────────┐    │
│  │                                                 │    │
│  │  ▸ Tóm tắt tự động bằng Gemini AI              │    │
│  │  ▸ Click [mm:ss] để nhảy đến đoạn đó           │    │
│  │  ▸ Hỏi đáp về nội dung video                   │    │
│  │                                                 │    │
│  │  Tất cả xử lý trong trình duyệt của bạn.       │    │
│  │  Không qua server của chúng tôi.                │    │
│  │                                                 │    │
│  └─────────────────────────────────────────────────┘    │
│                                                         │
│  ┌── Bước 1: Lấy Gemini API key (miễn phí) ────────┐    │
│  │                                                  │    │
│  │  1. Click nút bên dưới                          │    │
│  │  2. Đăng nhập Google (nếu chưa)                 │    │
│  │  3. Click "Create API key"                      │    │
│  │  4. Copy key (bắt đầu bằng AIza...)             │    │
│  │                                                  │    │
│  │       [🔑 Lấy API key miễn phí]                 │    │
│  │       ↗ mở aistudio.google.com/apikey           │    │
│  └──────────────────────────────────────────────────┘    │
│                                                         │
│  ┌── Bước 2: Dán key vào ô bên dưới ──────────────┐    │
│  │                                                  │    │
│  │  Gemini API key                                  │    │
│  │  ┌────────────────────────────────────────────┐  │    │
│  │  │ AIza...                                   │  │    │
│  │  └────────────────────────────────────────────┘  │    │
│  │  Key chỉ lưu trong trình duyệt của bạn           │    │
│  │  (localStorage). Không gửi lên server.            │    │
│  │                                                  │    │
│  └──────────────────────────────────────────────────┘    │
│                                                         │
│           [💾 Lưu và bắt đầu]   ← disabled cho tới     │
│                                     khi có key           │
│                                                         │
│           Thử transcript trước (không cần key) →       │
│                                                         │
│  ───────────────────────────────────────────────────     │
│                                                         │
│  FAQ:                                                   │
│  • API key có miễn phí không? Có, Google cung cấp       │
│    free tier (15 RPM, 1M TPM). Đủ vài chục video/ngày. │
│  • Key của tôi có an toàn không? Chỉ lưu trong         │
│    trình duyệt của bạn (localStorage).                  │
│  • Tại sao không có sẵn key? Vì app gọi Gemini từ      │
│    trình duyệt của bạn — dùng IP của bạn, tránh        │
│    bị IP-block server.                                  │
│                                                         │
└─────────────────────────────────────────────────────────┘
```

### Behavior

- **Skip**: button "Thử transcript trước (không cần key)" → sets
  `localStorage.hasSeenOnboarding = true` → redirect to `/`.
- **Save**: button "💾 Lưu và bắt đầu" → calls `setKey(value)` →
  `localStorage.hasSeenOnboarding = true` → redirect to `/`.
- **Auto-focus**: input field auto-focused on page load (skip if
  user is mid-tab-switch).
- **Input validation**: lightweight — only check non-empty + minimum
  length 20 chars (Gemini keys are ~39 chars). No format regex (don't
  want to over-engineer).
- **Error UX**: if user clicks Save with invalid key, inline error
  appears below input: "Key quá ngắn — Gemini key thường dài ~39 ký tự".
- **FAQ section**: inline at bottom, NOT a separate page. Keeps first-
  visit self-contained.

## Routing change (server.js)

### Required change

Add Express route to serve `welcome.html` for `/welcome` and rewrite
`/` → `/welcome` on first visit.

**Implementation sketch** (CJS, matching existing `server.js` style):

```js
// At top of server.js, near other static middleware:
app.get(['/', '/welcome'], (req, res, next) => {
  // Skip API calls, asset requests, and ?direct=1 override
  if (req.query.direct === '1') return next();
  // Skip if user has JS disabled (unlikely, but defensive)
  // — we always serve welcome.html; the page's own JS decides whether
  // to redirect away.
  res.sendFile(path.join(__dirname, 'public', 'welcome.html'));
});

// Existing static middleware unchanged
app.use(express.static(path.join(__dirname, 'public')));

// But /welcome now conflicts with static — handle above
```

Wait — `express.static` would already serve `welcome.html` if file
exists. So no routing change is needed in `server.js` if we go with
Approach A modified:

### Revised approach (cleanest)

- Rename current `public/index.html` → `public/welcome.html`.
- Add new `public/index.html` (auto-redirect to `/welcome` if not
  seen, else render the existing app).

This keeps `server.js` untouched. The new `index.html` is a tiny
client-side router:

```html
<!DOCTYPE html>
<html>
<head><meta charset="utf-8"><title>YouTube Transcript</title>
<script>
  if (localStorage.getItem('hasSeenOnboarding') !== 'true') {
    location.replace('/welcome');
  }
</script>
</head>
<body>
<!-- existing app HTML -->
</body>
</html>
```

**Decision**: Use the revised approach. Zero server change, and the
flash-on-redirect concern from Approach B is mitigated by `location.replace`
(which doesn't add to history) — most users won't perceive it.

But: `index.html` currently contains the full app shell (sidebar, header,
modals, script tag). Splitting the JS-from-HTML router from the app
shell would mean duplicating most of the page. Simpler: **inject a
small `<script>` at the top of existing `index.html`**.

### Final decision: same approach as A

1. Create `public/welcome.html` (new).
2. In `public/index.html`, prepend a `<script>` tag that redirects to
   `/welcome` if `localStorage.hasSeenOnboarding !== 'true'`.
3. Server unchanged.

## localStorage state

| Key | Type | Set when | Read when |
|---|---|---|---|
| `hasSeenOnboarding` | `'true'` | User clicks "Lưu và bắt đầu" OR "Thử transcript trước" | On every page load of `index.html` |
| `geminiKey` | string | User pastes key + clicks Save | By `summarize-client.getKey()` |

These two keys are independent. User can clear `geminiKey` later
(rotate, etc.) without affecting `hasSeenOnboarding`.

## Mobile responsive

`welcome.html` must work on mobile (320px width minimum).

- Single column layout, no horizontal scroll.
- FAQ section collapsed by default behind `<details>` element on mobile.
- Buttons stack vertically.

## Edge cases

| Case | Handling |
|---|---|
| User has JS disabled | `index.html` redirect doesn't fire → user sees app shell, can still use transcript features (only summarize breaks) |
| User clears `localStorage` after onboarding | Redirect to `/welcome` again — acceptable, intentional re-onboarding |
| User clicks Save with empty key | Inline error "Vui lòng dán API key trước" |
| User pastes whitespace-only key | Inline error "Key không được để trống" |
| User pastes extremely long string (>500 chars) | Inline error "Key quá dài — key Gemini ~39 ký tự" |
| `localStorage` quota exceeded | Try/catch around `setItem`, show inline error "Trình duyệt không lưu được — kiểm tra cài đặt private/incognito" |
| Two tabs open | Each tab reads `localStorage` on its own — both will redirect on first load, but if user already onboarded in tab 1, tab 2 will see `hasSeenOnboarding = 'true'` after tab 1 saves |
| User clicks "Lấy API key" → key opens new tab → user comes back → tab is same | Welcome page state preserved; input still focused |
| User clicks "Lấy API key" → opens tab → closes original welcome tab → works in new tab | New tab is empty, just shows Google AI Studio. No state loss, but user must come back manually. Acceptable. |

## Testing

### Unit / integration

- No new backend endpoints, no new module exports. Skip backend tests.
- Manual smoke checklist in this spec (Section below).

### Manual smoke

1. **First visit (clean localStorage)**:
   - Open `http://localhost:3999` → redirects to `/welcome`.
   - Verify layout matches spec.
   - Verify "Lưu và bắt đầu" is disabled when key empty.
   - Paste a fake 40-char string → button enables.
   - Click Save → redirects to `/`, app shell loads, `getKey()` returns the pasted value.

2. **Skip path**:
   - Clear `localStorage.hasSeenOnboarding` (DevTools).
   - Reload → redirects to `/welcome`.
   - Click "Thử transcript trước" → redirects to `/`.
   - Verify app loads, summarize button shows confirm dialog (no key).

3. **Returning user**:
   - Reload `/` with `hasSeenOnboarding = 'true'` → app loads directly, no flash.

4. **Clear only key, keep onboarding flag**:
   - In DevTools: `localStorage.removeItem('geminiKey')`.
   - Reload → app loads directly (onboarding skipped), but summarize
     prompts for key (expected).

5. **Mobile**:
   - Open DevTools responsive mode at 375px width.
   - Verify welcome page stacks vertically, FAQ collapsed.

6. **Sample video end-to-end**:
   - Clear `localStorage`, open app → welcome.
   - Get real Gemini key, paste, save → app loads.
   - Paste URL: `https://www.youtube.com/watch?v=gQPlhycLmMk` (Peter
     Thiel, Stanford CS183B).
   - Wait for transcript (~2-3 min for 42-min video).
   - Switch to Summary tab, click "✨ Tóm tắt".
   - Verify summary renders with timestamps within ~30s.
   - Click a `[mm:ss]` link → verify video player seeks to that time.

## Files to create / modify

**Create**:
- `public/welcome.html` (~150 lines: layout + inline CSS + inline JS)

**Modify**:
- `public/index.html` — prepend redirect `<script>` (5 lines added)

**No changes**:
- `server.js`
- `public/js/summarize-client.mjs` — already has `setKey` / `getKey`
- `public/css/style.css` — welcome.html uses inline CSS (kept self-
  contained, no global styles needed)

## Sample URL

**Confirmed by user**: `https://www.youtube.com/watch?v=gQPlhycLmMk`
(Peter Thiel — "Competition Is For Losers", Stanford CS183B, 2014).

- 42 min 13 sec — long but has high-quality ASR captions
- Auto-generated EN captions only (no manual upload)
- Speaks clearly, technical content, good for demo

## Open questions

None at spec level. Implementation questions handled inline.
