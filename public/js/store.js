class Store {
  constructor() {
    this.state = {
      jobs: new Map(),
      selectedId: null,
      stats: { total: 0, queued: 0, fetching: 0, done: 0, error: 0, blocked: 0 },
      blocked: false,
      paused: false,
      // Track the in-flight summarize call so the UI can show a stable
      // "Đang tóm tắt..." banner across tab switches. Only one video can be
      // summarized at a time (single user, single browser).
      summarizingJobId: null,
    };
    this.listeners = new Set();
  }

  subscribe(fn) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  _emit() {
    for (const fn of this.listeners) fn(this.state);
  }

  setState(patch) {
    Object.assign(this.state, patch);
    this._emit();
  }

  upsertJob(job) {
    this.state.jobs.set(job.id, job);
    this._emit();
  }

  /** Mark which job is currently being summarized (or clear with null). */
  setSummarizing(jobId) {
    if (this.state.summarizingJobId === jobId) return;
    this.state.summarizingJobId = jobId;
    this._emit();
  }

  removeJob(id) {
    this.state.jobs.delete(id);
    if (this.state.selectedId === id) this.state.selectedId = null;
    this._emit();
  }

  setSelectedId(id) {
    this.state.selectedId = id;
    this._emit();
  }

  getJob(id) {
    return this.state.jobs.get(id);
  }

  /** Returns the parent (root) job IDs: jobs that have children OR have no parent. */
  getRoots() {
    const all = Array.from(this.state.jobs.values());
    // A job is a root iff it has no parent (no playlistJobId pointing to another job).
    return all.filter(j => !j.playlistJobId);
  }

  getChildren(rootId) {
    return Array.from(this.state.jobs.values())
      .filter(j => j.playlistJobId === rootId)
      .sort((a, b) => (a.playlistOrder || 0) - (b.playlistOrder || 0));
  }
}

export const store = new Store();