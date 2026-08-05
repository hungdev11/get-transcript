const { computeEta, computeProgress } = require('../src/util/eta');

describe('computeEta', () => {
  test('no chunks done → null', () => {
    expect(computeEta([], 5, 0)).toBeNull();
  });
  test('1 chunk done → exact = chunk[0] * (total - done)', () => {
    expect(computeEta([120], 5, 1)).toBe(120 * 4);
  });
  test('2 chunks done → mean rolling', () => {
    expect(computeEta([100, 120], 5, 2)).toBe(Math.round(((100 + 120) / 2) * 3));
  });
  test('all chunks done → 0', () => {
    expect(computeEta([100, 100, 100], 3, 3)).toBe(0);
  });
  test('single chunk total (chunksTotal=1) → 0 sau khi done, null trước đó', () => {
    expect(computeEta([], 1, 0)).toBeNull();
    expect(computeEta([80], 1, 1)).toBe(0);
  });
});

describe('computeProgress', () => {
  test('chunksDone=0, audioElapsed=0 → 30', () => {
    expect(computeProgress({ chunksTotal: 5, chunksDone: 0, chunkDurationMs: 60000, audioElapsedMs: 0 })).toBe(30);
  });
  test('chunksDone=2 of 5, audioElapsed=30000 of 60000 → 30 + 24 + 6 = 60', () => {
    expect(computeProgress({ chunksTotal: 5, chunksDone: 2, chunkDurationMs: 60000, audioElapsedMs: 30000 })).toBe(60);
  });
  test('chunksDone=5 of 5 → 90', () => {
    expect(computeProgress({ chunksTotal: 5, chunksDone: 5, chunkDurationMs: 60000, audioElapsedMs: 60000 })).toBe(90);
  });
  test('single chunk (chunksTotal=1), audioElapsed=30000 of 60000 → 30 + 0 + 30 = 60', () => {
    expect(computeProgress({ chunksTotal: 1, chunksDone: 0, chunkDurationMs: 60000, audioElapsedMs: 30000 })).toBe(60);
  });
});
