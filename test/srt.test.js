const { formatSrtTime, segmentsToSrt } = require('../src/format/srt');

describe('formatSrtTime', () => {
  test('0 giây', () => {
    expect(formatSrtTime(0)).toBe('00:00:00,000');
  });

  test('dưới 1 giây', () => {
    expect(formatSrtTime(0.5)).toBe('00:00:00,500');
  });

  test('phút và giây', () => {
    expect(formatSrtTime(125.25)).toBe('00:02:05,250');
  });

  test('giờ', () => {
    expect(formatSrtTime(3661.123)).toBe('01:01:01,123');
  });
});

describe('segmentsToSrt', () => {
  test('convert segments thành SRT string', () => {
    const segments = [
      { start: 0, duration: 2, text: 'Hello' },
      { start: 2, duration: 3, text: 'World' }
    ];
    const srt = segmentsToSrt(segments);
    expect(srt).toContain('1\n00:00:00,000 --> 00:00:02,000\nHello');
    expect(srt).toContain('2\n00:00:02,000 --> 00:00:05,000\nWorld');
  });

  test('escape ký tự đặc biệt', () => {
    const segments = [{ start: 0, duration: 1, text: 'a & b < c' }];
    const srt = segmentsToSrt(segments);
    expect(srt).toContain('a &amp; b &lt; c');
  });

  test('mảng rỗng trả về chuỗi rỗng', () => {
    expect(segmentsToSrt([])).toBe('');
  });
});
