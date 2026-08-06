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
    // Merge new fields onto the existing record instead of replacing.
    // The server's snapshot doesn't include client-owned fields (summary,
    // qaHistory, suggestedQuestions) — those live in IndexedDB. Without
    // merging, every SSE 'snapshot' / 'job.updated' wiped the locally
    // cached summary back to null, breaking the "Tóm tắt vẫn còn sau
    // reload" promise.
    const existing = this.state.jobs.get(job.id);
    if (existing) {
      this.state.jobs.set(job.id, { ...existing, ...job });
    } else {
      this.state.jobs.set(job.id, job);
    }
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

  // ---- Local-first persistence ----------------------------------------------
  // Summary + qaHistory + suggestedQuestions live in the user's IndexedDB, not
  // on the server. The methods below write to IDB and patch the in-memory
  // job record so subscribers re-render. Errors are swallowed and logged —
  // persistence failure must not break the UI.

  async saveSummaryLocal(id, fields) {
    try {
      const mod = await import('./db.mjs');
      const merged = await mod.patchJobSummary(id, fields);
      const j = this.state.jobs.get(id);
      if (j) Object.assign(j, merged);
      this._emit();
    } catch (err) {
      console.warn('Local saveSummary failed:', err.message);
    }
  }

  async saveQaLocal(id, qaHistory) {
    try {
      const mod = await import('./db.mjs');
      const merged = await mod.patchJobQa(id, { qaHistory });
      const j = this.state.jobs.get(id);
      if (j) Object.assign(j, merged);
      this._emit();
    } catch (err) {
      console.warn('Local saveQa failed:', err.message);
    }
  }

  async saveSuggestedLocal(id, suggestedQuestions) {
    try {
      const mod = await import('./db.mjs');
      const merged = await mod.patchJobSuggested(id, { suggestedQuestions });
      const j = this.state.jobs.get(id);
      if (j) Object.assign(j, merged);
      this._emit();
    } catch (err) {
      console.warn('Local saveSuggested failed:', err.message);
    }
  }

  // Clear all client-owned cached fields for a job — used when re-summarizing
  // because qaHistory / suggestedQuestions were generated against the OLD
  // summary and would be misleading if kept. Also wipes the IndexedDB row
  // for the same reason so reload doesn't show stale answers.
  async clearClientCache(id) {
    const fields = ['summary', 'summaryModel', 'summaryPrompt', 'summarizedAt', 'summaryError', 'qaHistory', 'suggestedQuestions'];
    const j = this.state.jobs.get(id);
    if (j) {
      for (const k of fields) delete j[k];
    }
    try {
      const mod = await import('./db.mjs');
      // Re-write the record with only the still-relevant fields so IDB
      // doesn't keep a stale summary around. Use a single transaction so
      // the get + put are atomic — otherwise another tab could write
      // between our get and our put and clobber the cleaned fields.
      const result = await mod.cleanJob(id, fields);
      if (result) {
        // Nothing to do — the in-memory job already lost the fields.
      }
    } catch (err) {
      console.warn('Local clearCache failed:', err.message);
    }
    this._emit();
  }

  /** Bootstrap: load any locally-cached summary/qa/suggested jobs into memory.
   *
   *  Returns the count of jobs enriched. Failures are surfaced (not silently
   *  swallowed) because the detail panel's on-demand IDB fallback uses the
   *  same `db.mjs` instance — if this throws, that fallback also fails and
   *  the user sees an empty summary tab. We log loudly so the developer (and
   *  the user inspecting DevTools) knows to dig in. One retry covers the
   *  common "blocked by another tab opening the same DB" case; the second
   *  attempt usually resolves within milliseconds after the other tab
   *  settles the version-mismatch transaction. */
  async loadLocalCache() {
    let lastErr = null;
    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        const mod = await import('./db.mjs');
        const jobs = await mod.listJobs();
        let enriched = 0;
        for (const j of jobs) {
          const existing = this.state.jobs.get(j.id);
          if (!existing) {
            // Pure local cache — no server job. Skip; we only enrich existing
            // server-known jobs so the sidebar doesn't show ghost rows.
            continue;
          }
          // Merge only the locally-owned fields. Never overwrite URL/status/etc.
          for (const k of ['summary', 'summaryModel', 'summaryPrompt', 'summarizedAt', 'summaryError', 'qaHistory', 'suggestedQuestions']) {
            if (j[k] !== undefined) existing[k] = j[k];
          }
          enriched += 1;
        }
        this._emit();
        return enriched;
      } catch (err) {
        lastErr = err;
        // Brief pause before the second attempt lets an outstanding
        // versionchange transaction (blocked-by-other-tab) clear out.
        if (attempt === 0) await new Promise((r) => setTimeout(r, 50));
      }
    }
    // Surface loudly instead of console.warn — the detail panel's on-demand
    // fallback may also fail if this does, which would leave the user with
    // an empty summary tab. The deeper-than-warn log makes it obvious in
    // DevTools.
    console.error('Local cache load failed after 2 attempts:', lastErr && lastErr.message);
    return 0;
  }
}

export const store = new Store();