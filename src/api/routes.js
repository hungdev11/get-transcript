const path = require('path');
const fs = require('fs');
const { parseUrl } = require('../util/parseUrl');
const { segmentsToSrt } = require('../format/srt');
const { computeStats } = require('./sse');

function attachRoutes(app, { store, bus, worker }) {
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
      languages: Array.isArray(languages) && languages.length > 0 ? languages : ['en'],
    });
    bus.emit('job.created', job);
    bus.emit('stats.changed', computeStats(store));
    res.status(201).json(job);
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

    res.status(400).json({ error: 'format phải là txt hoặc srt', code: 'INVALID_FORMAT' });
  });

  // Stats
  app.get('/api/stats', (req, res) => {
    res.json(computeStats(store));
  });
}

module.exports = { attachRoutes };
