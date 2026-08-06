// Pure UI helper. Vietnamese ETA labels for the download UI.
//
// Conventions:
//   - Always in minutes (≥60s) so the label is compact and scannable.
//   - < 60s → seconds (short-lived states only).
//   - No "còn lại" suffix — the surrounding line already says "Đang tải…".
//   - Returns null/undefined for still-calculating — caller renders a
//     spinner + "Đang ước lượng..." in its place.
//
// Used by public/js/components/detail.js and jobItem.js.

const MIN = 60;
const HOUR = 3600;

/**
 * Format seconds as a Vietnamese ETA label.
 * @param {number | null | undefined} seconds
 * @returns {string}
 */
export function formatEta(seconds) {
  if (seconds === null || seconds === undefined) return 'Đang ước lượng...';
  if (seconds < 30) return `<1 phút`;
  if (seconds < HOUR) return `~${Math.round(seconds / MIN)} phút`;
  const h = Math.floor(seconds / HOUR);
  const m = Math.round((seconds % HOUR) / MIN);
  if (m === 0) return `~${h} giờ`;
  return `~${h}h ${m}m`;
}

