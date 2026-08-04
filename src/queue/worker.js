const path = require('path');
const { slugify } = require('../util/slugify');
const { sleep: defaultSleep } = require('../util/sleep');

class Worker {
  constructor(store, bus, deps = {}) {
    this.store = store;
    this.bus = bus;
    this.expand = deps.expand;
    this.fetchTranscript = deps.fetchTranscript;
    this.writeFile = deps.writeFile;
    this.sleep = deps.sleep || defaultSleep;
    this.transcriptsDir = deps.transcriptsDir || path.join(process.cwd(), 'transcripts');
    this.getStats = deps.getStats || null;

    this.paused = false;
    this.busy = false;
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
    if (this.paused || this.busy) return;
    await this.processNext();
  }

  async processNext() {
    if (this.paused || this.busy) return null;
    const job = this.store.list().find(j => j.status === 'queued' || j.status === 'blocked');
    if (!job) return null;
    this.busy = true;
    try {
      await this._processJob(job);
    } catch (err) {
      console.error('Worker processNext unexpected error:', err);
    } finally {
      this.busy = false;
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
          });
          job.videoId = result.items[0].videoId;
          job.title = result.items[0].title;
        } else {
          // Tạo job con cho từng item
          await this.store.update(job.id, { status: 'done', progress: 100, error: null });
          this.bus.emit('job.updated', { ...job, status: 'done' });
          for (let i = 0; i < result.items.length; i++) {
            const item = result.items[i];
            await this.store.add({
              url: `https://youtu.be/${item.videoId}`,
              videoId: item.videoId,
              title: item.title,
              playlistName: item.playlistName,
              playlistOrder: item.playlistOrder,
              languages: job.languages,
            });
          }
          return;
        }
      }

      // 2. Waiting (sleep)
      await this._transition(job, { status: 'waiting', progress: 10 });
      await this.sleep(1000 + Math.random() * 1000);

      // 3. Fetching (có thể retry 1 lần nếu block)
      await this._transition(job, { status: 'fetching', progress: 30, step: 'Đang chuẩn bị...' });
      let result;
      try {
        result = await this.fetchTranscript(job.videoId, job.languages, (step) => {
          // Sub-step updated live (audio download, transcribe, etc.)
          this._transition(job, { step }).catch(() => {});
        });
      } catch (err) {
        if (err.message && err.message.includes('429')) {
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
      }

      // 4. Lưu file
      const filename = job.playlistOrder
        ? `${String(job.playlistOrder).padStart(2, '0')}-${slugify(job.title || job.videoId)}.txt`
        : `${slugify(job.title || job.videoId)}.txt`;
      const dir = job.playlistName
        ? path.join(this.transcriptsDir, job.playlistName)
        : this.transcriptsDir;
      const fullPath = path.join(dir, filename);
      await this.writeFile(fullPath, result.text);

      // 5. Done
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
