// chunkPlan: pure function that splits a video duration into fixed-size
// chunks for sequential Whisper transcription.
//
// Inputs:  duration in seconds (non-negative finite number)
// Outputs: array of [start_sec, end_sec] pairs, each ≤ CHUNK_SECONDS.
//          Empty / invalid input → [[0, 0]].
//
// Used by src/yt/fetchTranscript.js to drive the long-audio case (videos
// > 60 minutes). Mirrors the threshold behavior described in
// docs/superpowers/specs/2026-08-05-whisper-chunked-transcript-design.md.

const CHUNK_SECONDS = 20 * 60;

function chunkPlan(durationSec) {
  if (!Number.isFinite(durationSec) || durationSec < 0) {
    return [[0, 0]];
  }
  const out = [];
  for (let s = 0; s < durationSec; s += CHUNK_SECONDS) {
    const e = Math.min(s + CHUNK_SECONDS, durationSec);
    out.push([s, e]);
  }
  // Always at least one chunk for the case where duration is 0.
  if (out.length === 0) out.push([0, 0]);
  return out;
}

module.exports = { chunkPlan, CHUNK_SECONDS };
