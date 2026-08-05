// Pure UI helper. Vietnamese labels for ETA display.
// Used by public/js/components/detail.js and jobItem.js.
// See docs/superpowers/specs/2026-08-05-progress-eta-streaming-design.md.

/**
 * Format seconds as a Vietnamese ETA label.
 * @param {number | null | undefined} seconds
 * @returns {string}
 */
export function formatEta(seconds) {
  if (seconds === null || seconds === undefined) return 'Đang ước lượng...';
  if (seconds === 0) return '0 giây còn lại';
  if (seconds < 60) return `~${Math.round(seconds)} giây còn lại`;
  if (seconds < 3600) return `~${Math.round(seconds / 60)} phút còn lại`;
  const h = Math.floor(seconds / 3600);
  const m = Math.round((seconds % 3600) / 60);
  return `~${h}h ${m}m còn lại`;
}
