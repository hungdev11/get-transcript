const path = require('path');
const fs = require('fs');
const { slugify } = require('../util/slugify');
const { sleep: defaultSleep } = require('../util/sleep');
const { getVideoMeta: defaultGetVideoMeta } = require('../yt/expand');
const { computeEta, computeProgress } = require('../util/eta');

class Worker {
  constructor(storeOrDeps, busMaybe, depsMaybe = {}) {
    // Support both call styles:
    //   new Worker(store, bus, deps)   — legacy
    //   new Worker(deps)               — Task 4 streaming-progress shape
    let store, bus, deps;
    if (busMaybe === undefined && storeOrDeps && (storeOrDeps.store || storeOrDeps.bus)) {
      // Single-arg deps shape (Task 4 streaming-progress)
      deps = storeOrDeps;
      store = deps.store;
      bus = deps.bus;
    } else {
      store = storeOrDeps;
      bus = busMaybe;
      deps = depsMaybe;
    }

    this.store = store;
    this.bus = bus;
    this.expand = deps.expand;
    this.fetchTranscript = deps.fetchTranscript;
    this.writeFile = deps.writeFile;
    this.sleep = deps.sleep || defaultSleep;
    this.fetchTitle = deps.fetchTitle || defaultGetVideoMeta;
    this.transcriptsDir = deps.transcriptsDir || path.join(process.cwd(), 'transcripts');
    this.getStats = deps.getStats || null;
    this.tickIntervalMs = deps.tickIntervalMs || 5000;
    this._tickHandle = null;

    // Bounded parallel job pool. Default 1 = current single-job behavior;
    // users opt into parallelism via MAX_PARALLEL_JOBS env var.
    this.maxParallelJobs = Math.max(1, Math.floor(Number(deps.maxParallelJobs) || 1));
    this.activeJobs = new Set(); // job IDs currently being processed (parallel pool)

    this.paused = false;
    this.ticker = null;
  }

  start(intervalMs = 1000) {
    if (this.ticker) return;
    this.ticker = setInterval(() => this._tick(), intervalMs);
  }

  async stop() {
    if (this.ticker) {
      clearInterval(this.ticker);
      this.ticker = null;
    }
  }

  pause() {
    this.paused = true;
  }

  resume() {
    this.paused = false;
  }

  async _tick() {
    if (this.paused) return;
    // Pull one job per free slot. Slots = maxParallelJobs - active count.
    while (this.activeJobs.size < this.maxParallelJobs) {
      const job = this.store.list().find(j => (j.status === 'queued' || j.status === 'blocked') && j.selected !== false);
      if (!job) return;
      if (this.activeJobs.has(job.id)) return;
      this.activeJobs.add(job.id);
      // Fire-and-forget: _processJob manages its own state.
      this._processJob(job)
        .catch((err) => {
          console.error('Worker _tick unexpected error:', err);
        })
        .finally(() => {
          this.activeJobs.delete(job.id);
        });
    }
  }

  _clearTick() {
    if (this._tickHandle) {
      clearInterval(this._tickHandle);
      this._tickHandle = null;
    }
  }

  _startTick(job) {
    this._clearTick();
    job.chunkDurations = job.chunkDurations || [];
    job.chunkTimings = job.chunkTimings || { startedAt: Date.now(), chunksTotal: 1, chunksDone: 0 };
    this._tickHandle = setInterval(() => this._tick(job), this.tickIntervalMs);
  }

  async _progressTick(job) {
    if (!job.chunkTimings) return;
    const { chunksTotal, chunksDone, startedAt } = job.chunkTimings;
    // Estimate current chunk's duration by mean of past chunks, or fallback 20min
    const dur = job.chunkDurations.length > 0
      ? (job.chunkDurations.reduce((a,b)=>a+b,0) / job.chunkDurations.length) * 1000
      : 20 * 60 * 1000;
    const audioElapsedMs = Date.now() - startedAt;
    const progress = computeProgress({ chunksTotal, chunksDone, chunkDurationMs: dur, audioElapsedMs });
    const etaSeconds = computeEta(job.chunkDurations, chunksTotal, chunksDone);
    await this._transition(job, { progress, etaSeconds });
  }

  async processNext() {
    if (this.paused) return null;
    // Refuse to start a new job if the pool is full OR this job is already in flight.
    if (this.activeJobs.size >= this.maxParallelJobs) return null;
    const job = this.store.list().find(j => (j.status === 'queued' || j.status === 'blocked') && j.selected !== false);
    if (!job) return null;
    if (this.activeJobs.has(job.id)) return null;
    this.activeJobs.add(job.id);
    try {
      await this._processJob(job);
    } catch (err) {
      console.error('Worker processNext unexpected error:', err);
    } finally {
      this.activeJobs.delete(job.id);
    }
    return job;
  }

  async _processJob(job) {
    try {
      // 1. Expand (nếu chưa có videoId riêng)
      if (!job.videoId) {
        await this._transition(job, { status: 'expanding', progress: 5 });
        const { parseUrl } = require('../util/parseUrl');
        const parsed = parseUrl(job.url);
        if (!parsed) throw new Error('Invalid URL');
        const result = await this.expand(parsed);
        // Nếu chỉ 1 item -> xử lý chính job này
        if (result.items.length === 1) {
          await this.store.update(job.id, {
            videoId: result.items[0].videoId,
            title: result.items[0].title,
            playlistName: result.items[0].playlistName,
          });
          job.videoId = result.items[0].videoId;
          job.title = result.items[0].title;
          job.playlistName = result.items[0].playlistName;
        } else {
          // Tạo job con cho từng item + set playlistName ở parent để group hiển thị
          const playlistName = result.items[0]?.playlistName || parsed.playlistId || null;
          await this.store.update(job.id, {
            status: 'done',
            progress: 100,
            error: null,
            playlistName,
          });
          this.bus.emit('job.updated', { ...job, status: 'done', playlistName });
          for (let i = 0; i < result.items.length; i++) {
            const item = result.items[i];
            await this.store.add({
              url: `https://youtu.be/${item.videoId}`,
              videoId: item.videoId,
              title: item.title,
              playlistName: item.playlistName,
              playlistOrder: item.playlistOrder,
              playlistJobId: job.id,
              languages: job.languages,
            });
          }
          return;
        }
      }

      // 2. Fetch real title if missing (single-video URLs skip expand)
      if (!job.title && job.videoId) {
        try {
          const meta = await this.fetchTitle(job.videoId);
          if (meta.title) {
            await this._transition(job, { title: meta.title });
          }
        } catch (err) {
          // Title fetch is best-effort; don't fail the job
          console.warn(`Worker: title fetch failed for ${job.videoId}:`, err.message);
        }
      }

      // 3. Waiting (sleep)
      await this._transition(job, { status: 'waiting', progress: 10 });
      await this.sleep(1000 + Math.random() * 1000);

      // 4. Fetching (có thể retry 1 lần nếu block)
      await this._transition(job, { status: 'fetching', progress: 30, step: 'Đang chuẩn bị...' });
      // Start progress tick interval BEFORE fetchTranscript so the UI sees
      // progress + ETA updates while chunks are being transcribed.
      this._startTick(job);
      let result;
      try {
        const fetchResult = await this.fetchTranscript(
          job.videoId,
          job.languages || ['en'],
          // Step callback may be a string (legacy) or an object { step,
          // progress?, etaSeconds? } (e.g. yt-dlp download progress).
          // Translate object into the right job fields so the UI sees ETA.
          (step) => {
            if (typeof step === 'object' && step !== null) {
              const patch = {};
              if (step.step) patch.step = step.step;
              if (typeof step.progress === 'number') {
                // Map download progress to 30-60% band (chunks start at 30+).
                patch.progress = Math.round(30 + (step.progress / 100) * 30);
              }
              if (typeof step.etaSeconds === 'number') patch.etaSeconds = step.etaSeconds;
              return this._transition(job, patch);
            }
            return this._transition(job, { step });
          },
          {
            onChunkDone: async (chunkIdx, chunkResult, totalChunks) => {
              // First chunk callback — initialize tracking
              if (!job.chunkTimings) {
                job.chunkTimings = { startedAt: Date.now() - chunkResult.durationMs, chunksTotal: totalChunks, chunksDone: 0 };
              }
              job.chunkDurations.push(Math.round(chunkResult.durationMs / 1000));
              job.chunkTimings.chunksDone += 1;
              job.chunkTimings.startedAt = Date.now(); // reset for next chunk
              const chunkShare = (job.chunkTimings.chunksDone / totalChunks) * 60;
              job.transcriptText = (job.transcriptText || '') + chunkResult.text;
              await this._transition(job, {
                progress: Math.round(30 + chunkShare),
                transcriptText: job.transcriptText,
                transcriptSegments: (job.transcriptSegments || []).concat(chunkResult.segments),
              });
            },
          },
        );
        result = fetchResult;
      } catch (err) {
        this._clearTick();
        const msg = err.message || String(err);
        // Private video: xóa khỏi store luôn (không phải lỗi user, không cần retry)
        if (/private video|sign in if you/i.test(msg)) {
          await this.store.delete(job.id);
          this.bus.emit('job.deleted', { id: job.id });
          if (this.getStats) this.bus.emit('stats.changed', this.getStats());
          return;
        }
        if (msg.includes('429')) {
          // Nếu đã bị block trước đó (error chứa "đợi 30s") -> chuyển sang error
          if (job.error && job.error.includes('đợi 30s')) {
            await this._transition(job, { status: 'error', error: 'YouTube blocked IP (sau retry)' });
            this.pause();
            return;
          }
          // Lần đầu bị block: set blocked + pause, retry sẽ ở processNext kế tiếp
          await this._transition(job, { status: 'blocked', error: 'YouTube blocked IP, đợi 30s...' });
          this.pause();
          return;
        } else {
          throw err;
        }
      } finally {
        // Always clear the tick — done, error, blocked all need to stop updates.
        this._clearTick();
      }

      // 5. Lưu file
      const filename = job.playlistOrder
        ? `${String(job.playlistOrder).padStart(2, '0')}-${slugify(job.title || job.videoId)}.txt`
        : `${slugify(job.title || job.videoId)}.txt`;
      const dir = job.playlistName
        ? path.join(this.transcriptsDir, job.playlistName)
        : this.transcriptsDir;
      const fullPath = path.join(dir, filename);
      try {
        await fs.promises.mkdir(dir, { recursive: true });
        await this.writeFile(fullPath, result.text);
      } catch (err) {
        if (err.code === 'ENOENT') {
          // File path issue (e.g. directory not created) — revert về queued để retry
          await this._transition(job, {
            status: 'queued',
            progress: 0,
            error: `Lỗi ghi file (ENOENT), sẽ retry: ${err.message}`,
          });
          return;
        }
        throw err;
      }

      // 6. Done
      await this._transition(job, {
        status: 'done',
        progress: 100,
        transcriptText: result.text,
        transcriptSegments: result.segments,
        transcriptPath: fullPath,
      });
    } catch (err) {
      await this._transition(job, { status: 'error', error: err.message || String(err) });
    }
  }

  async _transition(job, patch) {
    await this.store.update(job.id, patch);
    Object.assign(job, patch);
    this.bus.emit('job.updated', { ...job });
    if (this.getStats) this.bus.emit('stats.changed', this.getStats());
  }
}

module.exports = { Worker };
