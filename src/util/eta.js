// Pure ETA + progress helpers for the streaming-progress feature.
// Used by src/queue/worker.js to drive setInterval ticks and per-chunk
// transitions. See docs/superpowers/specs/2026-08-05-progress-eta-streaming-design.md.

/**
 * Compute ETA in seconds given the history of chunk durations.
 * @param {number[]} chunkDurations - seconds-per-chunk, oldest first
 * @param {number} chunksTotal - total number of chunks planned
 * @param {number} chunksDone - chunks already finished
 * @returns {number | null} seconds remaining, or null if no data yet
 */
function computeEta(chunkDurations, chunksTotal, chunksDone) {
  if (chunkDurations.length === 0) return null;
  if (chunksDone >= chunksTotal) return 0;
  const remaining = chunksTotal - chunksDone;
  const mean = chunkDurations.reduce((a, b) => a + b, 0) / chunkDurations.length;
  return Math.round(mean * remaining);
}

/**
 * Compute progress percentage (30-90 range) during the "fetching" phase.
 * 30% = fetching started (Whisper about to run)
 * 90% = last chunk finished but job not yet "done"
 * 100% is reserved for the final `done` transition.
 */
function computeProgress({ chunksTotal, chunksDone, chunkDurationMs, audioElapsedMs }) {
  const ct = Math.max(1, chunksTotal);
  const cd = Math.max(0, chunksDone);
  const ae = Math.max(0, audioElapsedMs);
  const dm = Math.max(1, chunkDurationMs);
  const chunkShare = (cd / ct) * 60;
  const intraShare = cd >= ct ? 0 : Math.min(1, ae / dm) * (60 / ct);
  return Math.max(30, Math.min(90, Math.round(30 + chunkShare + intraShare)));
}

module.exports = { computeEta, computeProgress };
