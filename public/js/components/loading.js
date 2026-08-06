// Loading indicators — cat-loader GIF inline at buttons + page overlay.
//
// Two patterns:
//   1. withButtonLoading(btn, asyncFn, opts) — wrap a button click handler
//      so the button shows a tiny GIF + disabled state while asyncFn runs.
//   2. showOverlay/hideOverlay — full-page backdrop with big GIF + label.
//      Counter-based so concurrent overlays stack and only the LAST
//      hideOverlay removes the DOM.
//
// All paths must restore state in `finally` so a throw / abort doesn't
// leave the UI stuck. The original button label is stored in
// `btn.dataset.origLabel`.

const GIF_URL = '/loading/cat-loader.gif';

let overlayCount = 0;
let overlayEl = null;
let overlayLabelEl = null;

function ensureOverlay() {
  if (overlayEl) return;
  const doc = globalThis.document;
  overlayEl = doc.createElement('div');
  overlayEl.id = 'app-loader-overlay';
  overlayEl.setAttribute('aria-live', 'polite');

  const img = doc.createElement('img');
  img.src = GIF_URL;
  img.alt = '';
  overlayEl.appendChild(img);

  overlayLabelEl = doc.createElement('div');
  overlayEl.appendChild(overlayLabelEl);

  doc.body.appendChild(overlayEl);
}

export function showOverlay(label) {
  overlayCount += 1;
  ensureOverlay();
  overlayLabelEl.textContent = label || 'Đang xử lý...';
}

export function hideOverlay() {
  overlayCount = Math.max(0, overlayCount - 1);
  if (overlayCount === 0 && overlayEl) {
    const doc = globalThis.document;
    doc.body.removeChild(overlayEl);
    overlayEl = null;
    overlayLabelEl = null;
  }
}