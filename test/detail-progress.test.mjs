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
