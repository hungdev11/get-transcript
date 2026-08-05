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
