function parseUrl(input) {
  if (!input || typeof input !== 'string') return null;

  let url;
  try {
    url = new URL(input);
  } catch {
    return null;
  }

  const host = url.hostname.replace(/^www\./, '');
  if (host !== 'youtube.com' && host !== 'youtu.be' && host !== 'm.youtube.com') {
    return null;
  }

  let videoId = null;
  let playlistId = null;

  if (host === 'youtu.be') {
    videoId = url.pathname.slice(1).split('/')[0] || null;
  } else if (url.pathname === '/watch') {
    videoId = url.searchParams.get('v');
    playlistId = url.searchParams.get('list');
  } else if (url.pathname === '/playlist') {
    playlistId = url.searchParams.get('list');
  }

  if (!videoId && !playlistId) return null;

  // Auto-generated Mix playlists (RD*, OL*) have no standalone URL — they
  // only exist as ?list= in a watch URL. Keep those as playlist intent.
  // For real user playlists (PL*), drop the list when v= is also present:
  // users typically paste a video URL copied from the address bar (which
  // carries list= from "Up next" context) and expect a single video.
  const isMix = playlistId ? /^(RD|OL)[A-Z0-9]/.test(playlistId) : false;
  if (videoId && playlistId && !isMix) {
    playlistId = null;
  }

  const type = playlistId ? 'playlist' : 'video';

  return { type, videoId, playlistId, isMix };
}

module.exports = { parseUrl };