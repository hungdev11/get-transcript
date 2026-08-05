import { formatEta } from '../public/js/util/formatEta.mjs';

describe('formatEta', () => {
  test('null → "Đang ước lượng..."', () => {
    expect(formatEta(null)).toBe('Đang ước lượng...');
  });
  test('undefined → "Đang ước lượng..."', () => {
    expect(formatEta(undefined)).toBe('Đang ước lượng...');
  });
  test('0 → "0 giây còn lại"', () => {
    expect(formatEta(0)).toBe('0 giây còn lại');
  });
  test('45 → "~45 giây còn lại"', () => {
    expect(formatEta(45)).toBe('~45 giây còn lại');
  });
  test('60 → "~1 phút còn lại"', () => {
    expect(formatEta(60)).toBe('~1 phút còn lại');
  });
  test('180 → "~3 phút còn lại"', () => {
    expect(formatEta(180)).toBe('~3 phút còn lại');
  });
  test('3600 → "~1h 0m còn lại"', () => {
    expect(formatEta(3600)).toBe('~1h 0m còn lại');
  });
  test('5400 → "~1h 30m còn lại"', () => {
    expect(formatEta(5400)).toBe('~1h 30m còn lại');
  });
});
