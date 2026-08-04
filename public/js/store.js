class Store {
  constructor() {
    this.state = {
      jobs: new Map(),
      selectedId: null,
      stats: { total: 0, queued: 0, fetching: 0, done: 0, error: 0, blocked: 0 },
      blocked: false,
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
}

export const store = new Store();