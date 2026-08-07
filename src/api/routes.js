const path = require('path');
const fs = require('fs');
const archiver = require('archiver');
const { parseUrl } = require('../util/parseUrl');
const { segmentsToSrt } = require('../format/srt');
const { computeStats, slimJob } = require('./sse');
const { listPrompts } = require('../summarize/prompts');
const { JobLimitReachedError } = require('../queue/store');

/**
 * Merge a summary record (from per-job .txt files) into a job object. The
 * summary record carries summary / qaHistory / suggestedQuestions /
 * summaryModel / summaryPrompt / summarizedAt. Stripped fields are
 * `summaryError` (client-only IDB field, never persisted to file).
 */
function withSummary(job, summaryRec) {
  if (!summaryRec) return job;
  return {
    ...job,
    summary: summaryRec.summary || null,
    summaryModel: summaryRec.summaryModel || null,
    summaryPrompt: summaryRec.summaryPrompt || null,
    summarizedAt: summaryRec.summarizedAt || null,
    qaHistory: summaryRec.qaHistory || [],
    suggestedQuestions: summaryRec.suggestedQuestions || [],
  };
}

function attachRoutes(app, { store, bus, worker, summaryStore, promptsDir, expand, getVideoMeta, getPlaylistItems }) {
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
    let job;
    try {
      job = await store.add({
        url,
        videoId: parsed.isMix ? parsed.videoId : (parsed.type === 'video' ? parsed.videoId : null),
        playlistName: parsed.playlistId || null,
        languages: Array.isArray(languages) && languages.length > 0 ? languages : ['en'],
      });
    } catch (err) {
      if (err instanceof JobLimitReachedError) {
        return res.status(409).json({
          error: `Đã đạt giới hạn ${err.limit} video. Hãy xóa video cũ để thêm mới.`,
          code: err.code,
          limit: err.limit,
          current: err.current,
        });
      }
      throw err;
    }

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
        bus.emit('job.updated', slimJob(updated, summaryStore?.get(updated.id)));
      }
    } catch (err) {
      // Non-fatal — the worker will populate title on its own expand pass.
      console.warn('Title prefill failed for', url, err.message);
    }

    bus.emit('job.created', slimJob(updated, summaryStore?.get(updated.id)));
    bus.emit('stats.changed', computeStats(store));
    res.status(201).json(updated);
  });

  // List jobs
  app.get('/api/jobs', (req, res) => {
    const summaries = summaryStore ? summaryStore.list() : new Map();
    const jobs = store.list().map(({ transcriptText, transcriptSegments, ...rest }) => {
      const merged = withSummary(rest, summaries.get(rest.id));
      return merged;
    });
    res.json(jobs);
  });

  // Job detail
  app.get('/api/jobs/:id', async (req, res) => {
    const job = store.get(req.params.id);
    if (!job) return res.status(404).json({ error: 'Không tìm thấy job', code: 'NOT_FOUND' });
    const summary = summaryStore ? summaryStore.get(req.params.id) : null;
    const merged = withSummary(job, summary);
    // Best-effort backfill of transcriptText from the on-disk file. The
    // worker writes transcripts/<slug>.txt on completion, but JobStore strips
    // transcriptText from jobs.json (RAM-only cache). After a server restart
    // transcriptText is null even though the file is still on disk. Read it
    // back here so the Bản gốc tab works without a separate fetch endpoint.
    //
    // ENOENT is tolerated: the file may have been deleted out from under us
    // (manual cleanup, move) — return the job with transcriptText=null and
    // let the UI show "(trống)" instead of 500ing.
    if (job.transcriptText == null && job.transcriptPath) {
      try {
        const text = await fs.promises.readFile(job.transcriptPath, 'utf8');
        merged.transcriptText = text;
      } catch (err) {
        if (err.code !== 'ENOENT') {
          console.warn(`GET /api/jobs/:id readFile(${job.transcriptPath}) failed:`, err.message);
        }
      }
    }
    res.json(merged);
  });

  // Retry
  app.post('/api/jobs/:id/retry', async (req, res) => {
    const job = store.get(req.params.id);
    if (!job) return res.status(404).json({ error: 'Không tìm thấy job', code: 'NOT_FOUND' });
    if (['expanding', 'waiting', 'fetching'].includes(job.status)) {
      return res.status(409).json({ error: 'Job đang được xử lý', code: 'IN_PROGRESS' });
    }
    await store.update(job.id, { status: 'queued', error: null, progress: 0 });
    const fresh = store.get(job.id);
    bus.emit('job.updated', slimJob(fresh, summaryStore?.get(fresh.id)));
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
      const j = store.get(id);
      bus.emit('job.updated', slimJob(j, summaryStore?.get(j.id)));
    }
    res.json({ resumed });
  });

  // Delete
  app.delete('/api/jobs/:id', async (req, res) => {
    const job = store.get(req.params.id);
    if (job && job.transcriptPath) {
      try { await fs.promises.unlink(job.transcriptPath); } catch {}
    }
    if (summaryStore) {
      try { await summaryStore.delete(req.params.id); } catch {}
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
      if (summaryStore) {
        try { await summaryStore.delete(job.id); } catch {}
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

  // PATCH /api/jobs/:id — accept both metadata (selected) and summary fields
  // (summary, summaryModel, summaryPrompt, summarizedAt, qaHistory,
  // suggestedQuestions). Summary fields persist to per-job .txt via
  // SummaryStore; metadata fields persist to jobs.json via JobStore.
  //
  // Validation:
  //   - `summary` (string) <= 1MB UTF-8; if present, `summaryModel` and
  //     `summaryPrompt` are required (else 400 INVALID_PATCH).
  //   - `qaHistory` array <= 5MB serialized.
  //   - `suggestedQuestions` <= 50 items, each <= 500 chars.
  //   - Unknown fields → 400 INVALID_PATCH.
  //   - `summaryError` accepted but not persisted (client-only IDB field).
  //
  // Clear semantics: explicit null for any of summary / qaHistory /
  // suggestedQuestions wipes that section. Used by clearClientCache
  // before re-summarize.
  app.patch('/api/jobs/:id', async (req, res) => {
    const job = store.get(req.params.id);
    if (!job) return res.status(404).json({ error: 'Không tìm thấy job', code: 'NOT_FOUND' });
    const b = req.body || {};

    const ALLOWED = new Set(['selected', 'summary', 'summaryModel', 'summaryPrompt', 'summarizedAt', 'qaHistory', 'suggestedQuestions', 'summaryError']);
    const unknown = Object.keys(b).filter((k) => !ALLOWED.has(k));
    if (unknown.length > 0) {
      return res.status(400).json({ error: `Trường không hợp lệ: ${unknown.join(', ')}`, code: 'INVALID_PATCH' });
    }

    // ----- Metadata (jobs.json) -----
    const metaPatch = {};
    if (typeof b.selected === 'boolean') metaPatch.selected = b.selected;
    // `summaryError` is acknowledged but not persisted (client-side cache).

    // ----- Summary (per-job .txt) -----
    let summaryFields = null;
    const written = [];
    if ('summary' in b || 'summaryModel' in b || 'summaryPrompt' in b ||
        'summarizedAt' in b || 'qaHistory' in b || 'suggestedQuestions' in b) {
      summaryFields = {};
      // Re-summarize side-effect: a new `summary` wipes stale QA + suggested
      // (the old answers refer to the old summary). Client may also pass new
      // qaHistory/suggestedQuestions — server honors the new ones.
      const isReSummarize = 'summary' in b && b.summary !== null;
      if ('summary' in b) {
        if (b.summary !== null && typeof b.summary !== 'string') {
          return res.status(400).json({ error: 'summary phải là string hoặc null', code: 'INVALID_PATCH' });
        }
        if (typeof b.summary === 'string') {
          const bytes = Buffer.byteLength(b.summary, 'utf8');
          if (bytes > 1_048_576) {
            return res.status(400).json({ error: 'summary quá lớn (>1MB)', code: 'SUMMARY_TOO_LARGE' });
          }
        }
        if (b.summary !== null) {
          if (!b.summaryModel || !b.summaryPrompt) {
            return res.status(400).json({ error: 'summaryModel và summaryPrompt bắt buộc khi gửi summary', code: 'INVALID_PATCH' });
          }
        }
        summaryFields.summary = b.summary;
        written.push('summary');
      }
      if ('summaryModel' in b) { summaryFields.summaryModel = b.summaryModel; written.push('summaryModel'); }
      if ('summaryPrompt' in b) { summaryFields.summaryPrompt = b.summaryPrompt; written.push('summaryPrompt'); }
      if ('summarizedAt' in b) {
        summaryFields.summarizedAt = typeof b.summarizedAt === 'number' ? b.summarizedAt : Date.now();
        written.push('summarizedAt');
      } else if (isReSummarize) {
        summaryFields.summarizedAt = Date.now();
        written.push('summarizedAt');
      }
      if ('qaHistory' in b) {
        if (b.qaHistory !== null && !Array.isArray(b.qaHistory)) {
          return res.status(400).json({ error: 'qaHistory phải là array hoặc null', code: 'INVALID_PATCH' });
        }
        if (Array.isArray(b.qaHistory)) {
          const bytes = Buffer.byteLength(JSON.stringify(b.qaHistory), 'utf8');
          if (bytes > 5 * 1_048_576) {
            return res.status(400).json({ error: 'qaHistory quá lớn (>5MB)', code: 'QA_HISTORY_TOO_LARGE' });
          }
        }
        summaryFields.qaHistory = b.qaHistory || [];
        written.push('qaHistory');
      } else if (isReSummarize) {
        summaryFields.qaHistory = [];
        written.push('qaHistory');
      }
      if ('suggestedQuestions' in b) {
        if (b.suggestedQuestions !== null && !Array.isArray(b.suggestedQuestions)) {
          return res.status(400).json({ error: 'suggestedQuestions phải là array hoặc null', code: 'INVALID_PATCH' });
        }
        if (Array.isArray(b.suggestedQuestions)) {
          if (b.suggestedQuestions.length > 50) {
            return res.status(400).json({ error: 'suggestedQuestions tối đa 50 câu', code: 'SUGGESTED_TOO_LARGE' });
          }
          for (const q of b.suggestedQuestions) {
            if (typeof q !== 'string' || q.length > 500) {
              return res.status(400).json({ error: 'Mỗi câu hỏi tối đa 500 ký tự', code: 'SUGGESTED_TOO_LARGE' });
            }
          }
        }
        summaryFields.suggestedQuestions = b.suggestedQuestions || [];
        written.push('suggestedQuestions');
      } else if (isReSummarize) {
        summaryFields.suggestedQuestions = [];
        written.push('suggestedQuestions');
      }
    }

    if (Object.keys(metaPatch).length === 0 && !summaryFields) {
      // Empty / only summaryError. Echo 200 with nothing written, returning
      // the current job so the client can read back any prior state.
      const mergedEmpty = withSummary(job, summaryStore?.get(job.id));
      return res.json({ ...mergedEmpty, _written: [] });
    }

    // Apply metadata patch first (cheap), then summary.
    let updated = job;
    if (Object.keys(metaPatch).length > 0) {
      updated = await store.update(job.id, metaPatch);
    }
    if (summaryFields && summaryStore) {
      // url + title come from the job record so the .txt header stays in sync.
      summaryFields.url = updated.url;
      summaryFields.title = updated.title;
      summaryFields.createdAt = updated.createdAt;
      await summaryStore.setSummary(job.id, summaryFields);
      // If user cleared summary (null) and nothing else, also delete the file.
      if (summaryFields.summary === null && summaryFields.qaHistory.length === 0 && summaryFields.suggestedQuestions.length === 0 &&
          summaryFields.summaryModel === null && summaryFields.summaryPrompt === null && summaryFields.summarizedAt === null) {
        await summaryStore.delete(job.id);
      }
    }

    const merged = summaryStore ? withSummary(updated, summaryStore.get(job.id)) : updated;
    bus.emit('job.updated', slimJob(merged, summaryStore?.get(merged.id)));
    bus.emit('stats.changed', computeStats(store));
    // Return the merged job directly so callers can read .selected /
    // .summary / .qaHistory off the body — with a `_written` array
    // tucked in to report which fields were persisted (useful for
    // debugging partial updates).
    res.json({ ...merged, _written: written });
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
    for (const id of ids) {
      const j = store.get(id);
      bus.emit('job.updated', slimJob(j, summaryStore?.get(j.id)));
    }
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
      // Read the summary from the per-job .txt (server source of truth).
      // Falls back to job.summary for legacy jobs whose data lives only in RAM.
      const summaryRec = summaryStore ? summaryStore.get(job.id) : null;
      const summaryText = (summaryRec && summaryRec.summary) || job.summary;
      if (!summaryText) {
        return res.status(404).json({ error: 'Chưa có bản tóm tắt', code: 'NO_SUMMARY' });
      }
      res.set({
        'Content-Type': 'text/markdown; charset=utf-8',
        'Content-Disposition': `attachment; filename="${baseName}.summary.md"`,
      });
      // Strip the seek-link suffix `](t:N)` so the downloaded file is
      // a clean, portable markdown that won't have dead t: links in other viewers.
      // Format: [12:34](t:754) → [12:34]
      const clean = summaryText.replace(/\]\(t:\d+\)/g, ']');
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
