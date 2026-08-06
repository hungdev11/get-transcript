const { parseUrl } = require('../src/util/parseUrl');

describe('parseUrl', () => {
  test('link youtu.be đơn giản', () => {
    expect(parseUrl('https://youtu.be/jNQXAC9IVRw')).toEqual({
      type: 'video', videoId: 'jNQXAC9IVRw', playlistId: null, isMix: false
    });
  });

  test('link watch với videoId', () => {
    expect(parseUrl('https://www.youtube.com/watch?v=jNQXAC9IVRw')).toEqual({
      type: 'video', videoId: 'jNQXAC9IVRw', playlistId: null, isMix: false
    });
  });

  test('link watch kèm playlist → coi như 1 video (bỏ list)', () => {
    // URLs copied from the address bar often carry ?list= from the "Up next"
    // context. We treat v+list as a single video, not the full playlist.
    expect(parseUrl('https://www.youtube.com/watch?v=ABC&list=PL123')).toEqual({
      type: 'video', videoId: 'ABC', playlistId: null, isMix: false
    });
  });

  test('link playlist độc lập', () => {
    expect(parseUrl('https://www.youtube.com/playlist?list=PL123')).toEqual({
      type: 'playlist', videoId: null, playlistId: 'PL123', isMix: false
    });
  });

  test('playlist tự sinh (RD/OL) bị đánh dấu isMix', () => {
    expect(parseUrl('https://www.youtube.com/watch?v=ABC&list=RDMM')).toMatchObject({
      isMix: true
    });
  });

  test('trả null khi không phải YouTube URL', () => {
    expect(parseUrl('https://example.com/video')).toBeNull();
    expect(parseUrl('not a url')).toBeNull();
  });
});