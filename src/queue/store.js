const fs = require('fs').promises;
const path = require('path');
const { nanoid } = require('nanoid');

class JobLimitReachedError extends Error {
  constructor(limit, current) {
    super(`Job limit reached: ${current}/${limit}`);
    this.code = 'JOB_LIMIT_REACHED';
    this.limit = limit;
    this.current = current;
  }
}

class JobStore {
  constructor(filePath, { maxJobs } = {}) {
    this.filePath = filePath;
    this.jobs = new Map();
    this.maxJobs = typeof maxJobs === 'number' && maxJobs > 0 ? maxJobs : Infinity;
    // Serialize all _save() calls. Without this, two concurrent updates
    // (e.g. progress tick + onChunkDone during chunked Whisper) can race
    // writeFile→rename and the second rename fails with ENOENT because
    // the first rename already moved the tmp file away.
    this._saveChain = Promise.resolve();
  }

  async init() {
    try {
      const content = await fs.readFile(this.filePath, 'utf8');
      // Empty file = no jobs yet. Treat the same as a missing file
      // (JSON.parse('') throws "Unexpected end of JSON input"). Guard
      // here so the store can recover from a half-written file too.
      const arr = content ? JSON.parse(content) : [];
      for (const job of arr) {
        // Job đang xử lý dở khi crash -> đưa về queued
        if (['expanding', 'fetching', 'waiting'].includes(job.status)) {
          job.status = 'queued';
        }
        // Skipped status on startup is fine (private videos etc.)
        // Job done nhưng file transcript thiếu (cleanup, restart, ...): revert về error
        if (job.status === 'done' && job.transcriptPath) {
          try {
            await fs.access(job.transcriptPath);
          } catch {
            job.status = 'error';
            job.error = 'File transcript đã bị mất (đã xảy ra cleanup hoặc restart). Bấm Retry để tải lại.';
            job.transcriptPath = null;
            job.transcriptText = null;
            job.transcriptSegments = null;
            job.progress = 0;
          }
        }
        this.jobs.set(job.id, job);
      }
      // Oversized state on init just warns — caller is responsible for cleanup.
      // We never auto-evict old jobs on boot.
      if (this.jobs.size > this.maxJobs) {
        console.warn(
          `[JobStore] Loaded ${this.jobs.size} jobs but MAX_JOBS=${this.maxJobs}. ` +
          `New jobs will be rejected until the count is reduced.`
        );
      }
      await this._save();
    } catch (err) {
      if (err.code !== 'ENOENT') throw err;
      // file chưa tồn tại -> khởi tạo rỗng
    }
  }

  async _save() {
    // Chain onto the previous _save to serialize concurrent writes.
    // Captures only the error so one failure doesn't poison the chain.
    const next = this._saveChain.then(() => this._saveNow(), () => this._saveNow());
    this._saveChain = next.catch(() => {});
    return next;
  }

  async _saveNow() {
    // transcriptText cache trong RAM, không persist xuống đĩa (xem spec line 131)
    const arr = Array.from(this.jobs.values()).map(({ transcriptText, ...rest }) => rest);
    const tmp = this.filePath + '.tmp';
    await fs.mkdir(path.dirname(this.filePath), { recursive: true });
    await fs.writeFile(tmp, JSON.stringify(arr, null, 2), 'utf8');
    await fs.rename(tmp, this.filePath);
  }

  async add(partial) {
    if (this.jobs.size >= this.maxJobs) {
      throw new JobLimitReachedError(this.maxJobs, this.jobs.size);
    }
    const now = Date.now();
    const job = {
      id: nanoid(8),
      status: 'queued',
      progress: 0,
      etaSeconds: null,
      error: null,
      transcriptPath: null,
      transcriptText: null,
      transcriptSegments: null,
      title: null,
      playlistName: null,
      playlistOrder: null,
      videoId: null,
      languages: ['en'],
      step: null,
      selected: true,
      playlistJobId: null,
      // summary / qaHistory / suggestedQuestions live in per-job .txt files
      // (server is source of truth; see src/storage/summaryStore.js). The
      // JobStore still carries `summary: null` so legacy PATCH/GET callers
      // see a consistent shape; real values come via withSummary() merge.
      summary: null,
      summaryModel: null,
      summaryPrompt: null,
      summarizedAt: null,
      createdAt: now,
      updatedAt: now,
      ...partial,
    };
    this.jobs.set(job.id, job);
    await this._save();
    return job;
  }

  /** Returns the set of fields that are no longer persisted by this server.
   *  Used by the PATCH handler to silently drop them. */
  static get CLIENT_OWNED_FIELDS() {
    return new Set(['summary', 'summaryModel', 'summaryPrompt', 'summarizedAt', 'qaHistory', 'suggestedQuestions']);
  }

  async update(id, patch) {
    const job = this.jobs.get(id);
    if (!job) return null;
    Object.assign(job, patch, { updatedAt: Date.now() });
    await this._save();
    return job;
  }

  get(id) {
    return this.jobs.get(id);
  }

  list() {
    return Array.from(this.jobs.values());
  }

  async delete(id) {
    const existed = this.jobs.delete(id);
    if (existed) await this._save();
    return existed;
  }

  async setBlockedResume(ids) {
    let count = 0;
    for (const id of ids) {
      const job = this.jobs.get(id);
      if (job && ['blocked', 'queued'].includes(job.status)) {
        job.status = 'queued';
        job.error = null;
        job.updatedAt = Date.now();
        count++;
      }
    }
    if (count > 0) await this._save();
    return count;
  }
}

module.exports = { JobStore, JobLimitReachedError };
