// Unit tests for src/yt/chunkPlan.js — pure function, no setup.
//
// Coverage:
//   - 0s, 30m, 60m (boundary cases — function NOT actually called for ≤ 60m
//     by fetchTranscript, but defined behavior still tested for correctness)
//   - 60m+1s (just above threshold — 4 chunks)
//   - 90m (5 chunks)
//   - 3h, 6h, 12h (extreme long videos — 9, 18, 36 chunks)
//   - Chunk shape invariant: every chunk [s, e] satisfies s ≤ e ≤ duration
//     and e - s ≤ CHUNK_SECONDS.

const { chunkPlan, CHUNK_SECONDS } = require('../src/yt/chunkPlan');

describe('chunkPlan', () => {
  const C = CHUNK_SECONDS;

  test('0s duration returns single chunk [0,0]', () => {
    expect(chunkPlan(0)).toEqual([[0, 0]]);
  });

  test('30 minutes (1800s) returns 2 chunks (last is 10min)', () => {
    expect(chunkPlan(1800)).toEqual([[0, C], [C, 1800]]);
  });

  test('60 minutes exact (3600s) splits evenly into 3 chunks (note: threshold branch in caller handles this case)', () => {
    expect(chunkPlan(3600)).toEqual([[0, C], [C, 2 * C], [2 * C, 3 * C]]);
  });

  test('60m+1s (3601s) returns 4 chunks ending at 3601', () => {
    expect(chunkPlan(3601)).toEqual([
      [0, C],
      [C, 2 * C],
      [2 * C, 3 * C],
      [3 * C, 3601],
    ]);
  });

  test('90 minutes returns 5 chunks', () => {
    const r = chunkPlan(90 * 60);
    expect(r).toHaveLength(5);
    expect(r[0]).toEqual([0, C]);
    expect(r[4]).toEqual([4 * C, 4 * C + 600]); // last chunk is 10 min, not full 20
  });

  test('3 hours returns 9 chunks', () => {
    expect(chunkPlan(3 * 3600)).toHaveLength(9);
  });

  test('6 hours returns 18 chunks', () => {
    expect(chunkPlan(6 * 3600)).toHaveLength(18);
  });

  test('12 hours returns 36 chunks', () => {
    expect(chunkPlan(12 * 3600)).toHaveLength(36);
  });

  test('every chunk is [s, min(s+CHUNK, duration)]', () => {
    const dur = 90 * 60;
    const r = chunkPlan(dur);
    for (const [s, e] of r) {
      expect(e).toBeLessThanOrEqual(dur);
      expect(s).toBeLessThanOrEqual(e);
      expect(e - s).toBeLessThanOrEqual(C);
    }
  });

  test('invalid input (NaN, negative) returns safe single [0,0]', () => {
    expect(chunkPlan(NaN)).toEqual([[0, 0]]);
    expect(chunkPlan(-5)).toEqual([[0, 0]]);
    expect(chunkPlan(undefined)).toEqual([[0, 0]]);
  });

  test('chunks are contiguous and non-overlapping', () => {
    const r = chunkPlan(3 * 3600);
    for (let i = 1; i < r.length; i++) {
      expect(r[i][0]).toBe(r[i - 1][1]); // contiguous
    }
  });
});
