// Tests for the error-message translator in detail.js.
//
// The translator maps raw pipeline-error strings (from yt-dlp / whisper /
// network) into Vietnamese diagnoses + actionable advice. The renderer
// uses this so an error block in the UI doesn't just say "yt-dlp failed:
// HTTP 403" — it explains WHY in human terms and how to recover.
//
// We mirror the function here because detail.js is a `.js` file (Jest's
// experimental ESM support can't parse `export` in `.js`). Keep in
// lockstep — same pattern as the other store-frontend mirrors.

function explainError(rawMsg) {
  const msg = String(rawMsg || '');
  const lower = msg.toLowerCase();
  if (/No captions available|whisper produced no segments/i.test(msg)) {
    return {
      cause: 'Whisper không phiên âm được audio của video này.',
      advice: 'Có thể video không có audio rõ (nhạc thuần, slideshow) hoặc quá ngắn. Thử video khác cùng kênh.',
    };
  }
  if (/HTTP Error 403|unable to download video data/i.test(msg)) {
    return {
      cause: 'YouTube chặn IP server (403).',
      advice: 'Đợi 30s rồi bấm "🔁 Retry", hoặc đổi mạng / dùng VPN nếu vẫn lỗi.',
    };
  }
  if (/429|too many requests/i.test(lower)) {
    return {
      cause: 'YouTube rate-limit (429).',
      advice: 'Đợi 30s rồi bấm "🔁 Retry".',
    };
  }
  if (/private video|sign in if you/i.test(lower)) {
    return {
      cause: 'Video ở chế độ riêng tư.',
      advice: 'Job sẽ bị xóa tự động, không thể tóm tắt video private.',
    };
  }
  if (/sign in to confirm|bot/i.test(lower)) {
    return {
      cause: 'YouTube nghi IP là bot.',
      advice: 'Đổi mạng / dùng VPN, hoặc paste link video khác.',
    };
  }
  if (/unable to extract|truncated_id|incomplete youtube/i.test(lower)) {
    return {
      cause: 'URL không hợp lệ hoặc video đã bị xóa.',
      advice: 'Kiểm tra lại link YouTube — mở trong tab mới để xem có play được không.',
    };
  }
  if (/network|ENOTFOUND|ECONNREFUSED|ETIMEDOUT/i.test(lower)) {
    return {
      cause: 'Mất kết nối mạng tới YouTube.',
      advice: 'Kiểm tra mạng rồi bấm "🔁 Retry".',
    };
  }
  return null;
}

describe('explainError — pipeline error to Vietnamese advice', () => {
  test('No captions available (whisper) → suggestion to try a different video', () => {
    const r = explainError('No captions available (whisper produced no segments)');
    expect(r).not.toBeNull();
    expect(r.cause).toMatch(/Whisper/);
    expect(r.advice).toMatch(/video khác/);
  });

  test('yt-dlp 403 → IP-block + retry advice', () => {
    const r = explainError('yt-dlp failed: ERROR: unable to download video data: HTTP Error 403: Forbidden');
    expect(r).not.toBeNull();
    expect(r.cause).toMatch(/403/);
    expect(r.advice).toMatch(/Retry|VPN/);
  });

  test('429 → rate-limit advice', () => {
    expect(explainError('429 Too Many Requests')).not.toBeNull();
    expect(explainError('HTTP 429')).not.toBeNull();
  });

  test('Private video → auto-delete advice', () => {
    const r = explainError('Sign in if you are not this video owner. Private video');
    expect(r).not.toBeNull();
    expect(r.cause).toMatch(/riêng tư/);
    expect(r.advice).toMatch(/xóa tự động/);
  });

  test('Bot detection → VPN advice', () => {
    expect(explainError("Sign in to confirm you're not a bot")).not.toBeNull();
  });

  test('Truncated ID / invalid URL → link-check advice', () => {
    expect(explainError('Incomplete YouTube ID abc. URL https://youtube.com/watch?v=abc looks truncated')).not.toBeNull();
  });

  test('Network errors → mạng advice', () => {
    expect(explainError('getaddrinfo ENOTFOUND youtube.com')).not.toBeNull();
    expect(explainError('connect ECONNREFUSED')).not.toBeNull();
    expect(explainError('Request timeout ETIMEDOUT')).not.toBeNull();
  });

  test('null/undefined input → null (no translation, renderer shows raw only)', () => {
    expect(explainError(null)).toBeNull();
    expect(explainError(undefined)).toBeNull();
    expect(explainError('')).toBeNull();
  });

  test('Unknown error → null (renderer still shows raw message + retry button)', () => {
    expect(explainError('SomeUnknownError xyz')).toBeNull();
  });
});
