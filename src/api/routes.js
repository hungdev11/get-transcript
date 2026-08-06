const path = require('path');
const fs = require('fs');
const archiver = require('archiver');
const { parseUrl } = require('../util/parseUrl');
const { segmentsToSrt } = require('../format/srt');
const { computeStats } = require('./sse');
const { listPrompts } = require('../summarize/prompts');

function attachRoutes(app, { store, bus, worker, promptsDir, expand, getVideoMeta, getPlaylistItems }) {
  // Submit URL
  app.post('/api/jobs', async (req, res) => {
    const { url, languages } = req.body || {};
    if (!url || typeof url !== 'string') {
      return res.status(400).json({ error: 'Thiếu URL', code: 'INVALID_URL' });
    }
    const parsed = parseUrl(url);
    if (!parsed) {
      return res.status(400).json({ error: 'URL không hợp lệ (cần youtube.com hoặc youtu.be)', code: 'INVALID_URL' });
    }
    const job = await store.add({
      url,
      videoId: parsed.isMix ? parsed.videoId : (parsed.type === 'video' ? parsed.videoId : null),
      playlistName: parsed.playlistId || null,
      languages: Array.isArray(languages) && languages.length > 0 ? languages : ['en'],
    });

    // Best-effort title prefill so the UI shows a real name instead of a raw ID.
    // Failures are silent — worker will fill the title in if this can't.
    let updated = job;
    try {
      const patch = {};
      if (parsed.type === 'video' && getVideoMeta && job.videoId) {
        // Mix/playlist URLs with v= are treated as single videos (see parseUrl).
        // For real playlists (parsed.type === 'playlist'), skip prefetch to
        // avoid a long yt-dlp call before the worker does the full expand.
        const meta = await getVideoMeta(job.videoId);
        if (meta?.title) patch.title = meta.title;
      } else if (parsed.type === 'playlist' && parsed.playlistId && getPlaylistItems) {
        // Prefetch the first item's title as a stand-in for the playlist.
        const items = await getPlaylistItems(parsed.playlistId, job.videoId);
        if (items.length > 0 && items[0].title) {
          patch.title = items[0].title;
          patch.playlistName = parsed.playlistId;
        }
      }
      if (Object.keys(patch).length > 0) {
        updated = await store.update(job.id, patch);
        bus.emit('job.updated', updated);
      }
    } catch (err) {
      // Non-fatal — the worker will populate title on its own expand pass.
      console.warn('Title prefill failed for', url, err.message);
    }

    bus.emit('job.created', updated);
    bus.emit('stats.changed', computeStats(store));
    res.status(201).json(updated);
  });

  // List jobs
  app.get('/api/jobs', (req, res) => {
    const jobs = store.list().map(({ transcriptText, transcriptSegments, ...rest }) => rest);
    res.json(jobs);
  });

  // Job detail
  app.get('/api/jobs/:id', (req, res) => {
    const job = store.get(req.params.id);
    if (!job) return res.status(404).json({ error: 'Không tìm thấy job', code: 'NOT_FOUND' });
    res.json(job);
  });

  // Retry
  app.post('/api/jobs/:id/retry', async (req, res) => {
    const job = store.get(req.params.id);
    if (!job) return res.status(404).json({ error: 'Không tìm thấy job', code: 'NOT_FOUND' });
    if (['expanding', 'waiting', 'fetching'].includes(job.status)) {
      return res.status(409).json({ error: 'Job đang được xử lý', code: 'IN_PROGRESS' });
    }
    await store.update(job.id, { status: 'queued', error: null, progress: 0 });
    bus.emit('job.updated', store.get(job.id));
    bus.emit('stats.changed', computeStats(store));
    res.json(store.get(job.id));
  });

  // Resume queue
  app.post('/api/jobs/resume', async (req, res) => {
    worker.resume();
    const ids = store.list().filter(j => ['blocked', 'queued'].includes(j.status)).map(j => j.id);
    const resumed = await store.setBlockedResume(ids);
    bus.emit('stats.changed', computeStats(store));
    for (const id of ids) {
      bus.emit('job.updated', store.get(id));
    }
    res.json({ resumed });
  });

  // Delete
  app.delete('/api/jobs/:id', async (req, res) => {
    const job = store.get(req.params.id);
    if (job && job.transcriptPath) {
      try { await fs.promises.unlink(job.transcriptPath); } catch {}
    }
    await store.delete(req.params.id);
    bus.emit('job.deleted', { id: req.params.id });
    bus.emit('stats.changed', computeStats(store));
    res.json({ ok: true });
  });

  // Clear all jobs
  app.delete('/api/jobs', async (req, res) => {
    const all = store.list();
    for (const job of all) {
      if (job.transcriptPath) {
        try { await fs.promises.unlink(job.transcriptPath); } catch {}
      }
    }
    const count = all.length;
    for (const job of all) {
      await store.delete(job.id);
      bus.emit('job.deleted', { id: job.id });
    }
    bus.emit('stats.changed', computeStats(store));
    res.json({ cleared: count });
  });

  // Toggle selection (checkbox) + summary/Q&A fields
  //
  // STUB for client-owned fields: `summary`, `summaryModel`, `summaryPrompt`,
  // `summarizedAt`, `qaHistory`, `suggestedQuestions` are now persisted in the
  // user's IndexedDB (see public/js/db.mjs). The server still accepts PATCH
  // for these fields, but does NOT persist them. The browser sends a sentinel
  // string like '[local-only]' so legacy logs still see the call. Real
  // persistence is the browser's job.
  app.patch('/api/jobs/:id', async (req, res) => {
    const job = store.get(req.params.id);
    if (!job) return res.status(404).json({ error: 'Không tìm thấy job', code: 'NOT_FOUND' });
    const patch = {};
    const b = req.body || {};
    if (typeof b.selected === 'boolean') patch.selected = b.selected;
    // Drop the client-owned fields silently. They're allowed in the request
    // body for backward-compat, but we don't write them to disk.
    const dropped = [];
    for (const k of ['summary', 'summaryModel', 'summaryPrompt', 'summarizedAt', 'qaHistory', 'suggestedQuestions']) {
      if (k in b) dropped.push(k);
    }
    if (Object.keys(patch).length === 0 && dropped.length === 0) {
      // Truly empty body — keep the legacy 400 contract.
      return res.status(400).json({ error: 'Không có trường hợp lệ', code: 'INVALID_PATCH' });
    }
    if (Object.keys(patch).length === 0) {
      // Only client-owned fields were sent. Echo 200; nothing to persist.
      return res.json({ ok: true, ignored: dropped, _ignored: dropped });
    }
    const updated = await store.update(job.id, patch);
    bus.emit('job.updated', updated);
    bus.emit('stats.changed', computeStats(store));
    res.json({ ...updated, ignored: dropped, _ignored: dropped });
  });

  // Worker pause/resume
  app.post('/api/worker/pause', (req, res) => {
    worker.pause();
    bus.emit('worker.paused', { paused: true });
    res.json({ paused: true });
  });

  app.post('/api/worker/resume', async (req, res) => {
    worker.resume();
    // Bump any blocked/queued jobs so the worker picks them up cleanly
    const ids = store.list().filter(j => ['blocked', 'queued'].includes(j.status)).map(j => j.id);
    await store.setBlockedResume(ids);
    bus.emit('worker.paused', { paused: false });
    bus.emit('stats.changed', computeStats(store));
    for (const id of ids) bus.emit('job.updated', store.get(id));
    res.json({ paused: false });
  });

  // Zip download of a playlist's transcripts
  app.get('/api/playlists/:id/download.zip', async (req, res) => {
    const root = store.get(req.params.id);
    if (!root) return res.status(404).json({ error: 'Không tìm thấy playlist', code: 'NOT_FOUND' });
    const children = store.list().filter(j => j.playlistJobId === req.params.id);
    if (children.length === 0) {
      return res.status(400).json({ error: 'Playlist không có video', code: 'EMPTY_PLAYLIST' });
    }
    const zipName = `${(root.playlistName || 'playlist').replace(/[^\w\-]+/g, '_')}.zip`;
    res.set({
      'Content-Type': 'application/zip',
      'Content-Disposition': `attachment; filename="${zipName}"`,
    });
    const archive = archiver('zip', { zlib: { level: 6 } });
    archive.on('warning', (err) => {
      if (err.code !== 'ENOENT') console.warn('archive warning:', err);
    });
    archive.on('error', (err) => {
      console.error('archive error:', err);
      if (!res.headersSent) res.status(500).end();
      else res.end();
    });
    archive.pipe(res);

    // Add each done child's transcript file
    let added = 0;
    for (const child of children) {
      if (!child.transcriptPath) continue;
      try {
        await fs.promises.access(child.transcriptPath);
        const entry = path.basename(child.transcriptPath);
        archive.file(child.transcriptPath, { name: entry });
        added++;
      } catch (err) {
        if (err.code !== 'ENOENT') console.warn('skip missing:', child.transcriptPath, err.message);
      }
    }
    if (added === 0) {
      // No files to send — abort and tell the user
      archive.abort();
      if (!res.headersSent) {
        return res.status(404).json({ error: 'Chưa có transcript nào hoàn thành', code: 'NO_FILES' });
      }
      return res.end();
    }
    await archive.finalize();
  });

  // Download
  app.get('/api/jobs/:id/download', (req, res) => {
    const job = store.get(req.params.id);
    if (!job) {
      return res.status(404).json({ error: 'Không tìm thấy job', code: 'NOT_FOUND' });
    }
    const format = req.query.format || 'txt';
    const baseName = path.basename(job.transcriptPath || '', '.txt');

    if (format === 'srt') {
      if (!job.transcriptSegments || job.transcriptSegments.length === 0) {
        return res.status(400).json({ error: 'SRT yêu cầu transcript có timestamps', code: 'NO_TIMESTAMPS' });
      }
      res.set({
        'Content-Type': 'application/x-subrip; charset=utf-8',
        'Content-Disposition': `attachment; filename="${baseName}.srt"`,
      });
      return res.send(segmentsToSrt(job.transcriptSegments));
    }

    if (format === 'txt') {
      if (job.status !== 'done') {
        return res.status(404).json({ error: 'Transcript chưa sẵn sàng', code: 'NOT_READY' });
      }
      res.set({
        'Content-Type': 'text/plain; charset=utf-8',
        'Content-Disposition': `attachment; filename="${baseName}.txt"`,
      });
      return res.send(job.transcriptText || '');
    }

    if (format === 'md') {
      if (!job.summary) {
        return res.status(404).json({ error: 'Chưa có bản tóm tắt', code: 'NO_SUMMARY' });
      }
      res.set({
        'Content-Type': 'text/markdown; charset=utf-8',
        'Content-Disposition': `attachment; filename="${baseName}.summary.md"`,
      });
      // Strip the seek-link suffix `](t:N)` so the downloaded file is
      // a clean, portable markdown that won't have dead t: links in other viewers.
      // Format: [12:34](t:754) → [12:34]
      const clean = job.summary.replace(/\]\(t:\d+\)/g, ']');
      return res.send(clean);
    }

    res.status(400).json({ error: 'format phải là txt hoặc srt', code: 'INVALID_FORMAT' });
  });

  // Stats
  app.get('/api/stats', (req, res) => {
    res.json(computeStats(store));
  });

  // ---- Summarize (browser-side LLM) ----

  // List available prompt templates (full content for browser-side LLM calls)
  app.get('/api/prompts', async (req, res) => {
    try {
      const all = await listPrompts(promptsDir);
      res.json(all.map(({ name, content, description }) => ({ name, content, description })));
    } catch (err) {
      res.status(500).json({ error: err.message, code: 'PROMPTS_ERROR' });
    }
  });
}

module.exports = { attachRoutes };
