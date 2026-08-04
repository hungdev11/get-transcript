const { slugify } = require('../src/util/slugify');

describe('slugify', () => {
  test('chuyển chữ thường và thay space bằng dash', () => {
    expect(slugify('Homer and the Invention')).toBe('homer-and-the-invention');
  });

  test('bỏ ký tự đặc biệt', () => {
    expect(slugify('Hello! World? @#$')).toBe('hello-world');
  });

  test('bỏ dấu tiếng Việt', () => {
    expect(slugify('Bài giảng số 1')).toBe('bai-giang-so-1');
  });

  test('gộp nhiều dash liên tiếp thành 1', () => {
    expect(slugify('foo   ---  bar')).toBe('foo-bar');
  });

  test('cắt dash ở đầu/cuối', () => {
    expect(slugify('---hello---')).toBe('hello');
  });

  test('trả về "untitled" khi input rỗng', () => {
    expect(slugify('')).toBe('untitled');
    expect(slugify('!!!')).toBe('untitled');
  });

  test('giới hạn độ dài 100 ký tự', () => {
    const long = 'a'.repeat(200);
    expect(slugify(long).length).toBeLessThanOrEqual(100);
  });
});
