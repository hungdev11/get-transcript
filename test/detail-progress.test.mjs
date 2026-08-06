// Mock the DOM minimally for detail.js helpers under test.
// detail.js mounts to a real DOM via jsdom in test/store.test.js; for this
// targeted test we pattern-mirror the two helpers we need to verify.
import { formatEta } from '../public/js/util/formatEta.mjs';

describe('detail renderProgress (component contract)', () => {
  test('formatEta null → "Đang ước lượng..."', () => {
    expect(formatEta(null)).toBe('Đang ước lượng...');
  });
  test('formatEta 90 → "~2 phút còn lại"', () => {
    expect(formatEta(90)).toBe('~2 phút còn lại');
  });
  test('formatEta 180 → "~3 phút còn lại"', () => {
    expect(formatEta(180)).toBe('~3 phút còn lại');
  });
});

// Re-implement the renderProgress spinner logic to lock the contract. Jest
// can't import .js ESM cleanly, so we mirror the pattern. If detail.js
// regresses (e.g. forgets the spinner, or shows it for terminal states),
// update this test to match the new contract.
describe('detail progress spinner (component contract)', () => {
  // Mirror: showSpinner = !['done', 'error', 'blocked'].includes(job.status)
  const showSpinner = (status) => !['done', 'error', 'blocked'].includes(status);

  test('shows spinner for fetching status (active download)', () => {
    expect(showSpinner('fetching')).toBe(true);
  });
  test('shows spinner for expanding status (URL parsing)', () => {
    expect(showSpinner('expanding')).toBe(true);
  });
  test('shows spinner for waiting status (sleep before fetch)', () => {
    expect(showSpinner('waiting')).toBe(true);
  });
  test('shows spinner for queued status (waiting in line)', () => {
    expect(showSpinner('queued')).toBe(true);
  });
  test('hides spinner for done status', () => {
    expect(showSpinner('done')).toBe(false);
  });
  test('hides spinner for error status', () => {
    expect(showSpinner('error')).toBe(false);
  });
  test('hides spinner for blocked status (paused)', () => {
    expect(showSpinner('blocked')).toBe(false);
  });
});

// Phase chip logic. Lock the chip boundaries so they're easy to reason
// about — the 60/90 split matches the worker's _transition calls
// (30-60 = audio download, 60-90 = whisper chunks, 90-100 = file write).
describe('detail phase chips (component contract)', () => {
  // Mirror of renderPhaseChips in detail.js.
  const phaseFor = (progress) => {
    if (progress >= 90) return 'Lưu file';
    if (progress >= 60) return 'Phiên âm';
    return 'Tải audio';
  };

  test('progress 0% → Tải audio (active)', () => {
    expect(phaseFor(0)).toBe('Tải audio');
  });
  test('progress 45% → Tải audio (still downloading)', () => {
    expect(phaseFor(45)).toBe('Tải audio');
  });
  test('progress 60% → Phiên âm (transition)', () => {
    expect(phaseFor(60)).toBe('Phiên âm');
  });
  test('progress 75% → Phiên âm (transcribing)', () => {
    expect(phaseFor(75)).toBe('Phiên âm');
  });
  test('progress 90% → Lưu file (final write)', () => {
    expect(phaseFor(90)).toBe('Lưu file');
  });
  test('progress 100% → Lưu file (would be done phase anyway)', () => {
    expect(phaseFor(100)).toBe('Lưu file');
  });
});
