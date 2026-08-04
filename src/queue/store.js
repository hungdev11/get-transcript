const fs = require('fs').promises;
const path = require('path');
const { nanoid } = require('nanoid');

class JobStore {
  constructor(filePath) {
    this.filePath = filePath;
    this.jobs = new Map();
  }

  async init() {
    try {
      const content = await fs.readFile(this.filePath, 'utf8');
      const arr = JSON.parse(content);
      for (const job of arr) {
        // Job đang xử lý dở khi crash -> đưa về queued
        if (['expanding', 'fetching', 'waiting'].includes(job.status)) {
          job.status = 'queued';
        }
        this.jobs.set(job.id, job);
      }
    } catch (err) {
      if (err.code !== 'ENOENT') throw err;
      // file chưa tồn tại -> khởi tạo rỗng
    }
  }

  async _save() {
    // transcriptText cache trong RAM, không persist xuống đĩa (xem spec line 131)
    const arr = Array.from(this.jobs.values()).map(({ transcriptText, ...rest }) => rest);
    const tmp = this.filePath + '.tmp';
    await fs.mkdir(path.dirname(this.filePath), { recursive: true });
    await fs.writeFile(tmp, JSON.stringify(arr, null, 2), 'utf8');
    await fs.rename(tmp, this.filePath);
  }

  async add(partial) {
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
      createdAt: now,
      updatedAt: now,
      ...partial,
    };
    this.jobs.set(job.id, job);
    await this._save();
    return job;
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

module.exports = { JobStore };
