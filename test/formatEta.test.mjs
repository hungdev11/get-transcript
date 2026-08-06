import { formatEta } from '../public/js/util/formatEta.mjs';

describe('formatEta', () => {
  test('null → "Đang ước lượng..."', () => {
    expect(formatEta(null)).toBe('Đang ước lượng...');
  });
  test('undefined → "Đang ước lượng..."', () => {
    expect(formatEta(undefined)).toBe('Đang ước lượng...');
  });
  test('0 → "<1 phút"', () => {
    expect(formatEta(0)).toBe('<1 phút');
  });
  test('15 → "<1 phút"', () => {
    expect(formatEta(15)).toBe('<1 phút');
  });
  test('60 → "~1 phút"', () => {
    expect(formatEta(60)).toBe('~1 phút');
  });
  test('180 → "~3 phút"', () => {
    expect(formatEta(180)).toBe('~3 phút');
  });
  test('3600 → "~1 giờ"', () => {
    expect(formatEta(3600)).toBe('~1 giờ');
  });
  test('5400 → "~1h 30m"', () => {
    expect(formatEta(5400)).toBe('~1h 30m');
  });
  test('7200 → "~2 giờ"', () => {
    expect(formatEta(7200)).toBe('~2 giờ');
  });
});

