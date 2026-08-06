import { api } from './api.js';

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
    // SSE snapshot now carries summary / qaHistory / suggestedQuestions from
    // the server (per-job .txt) — those are merged in too. The previous
    // IDB-only approach was replaced because the server is now the source of
    // truth; the in-memory record mirrors it.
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

  // ---- Server-as-truth persistence ----------------------------------------
  // The server is the source of truth for summary + qaHistory +
  // suggestedQuestions (per-job .txt under data/summaries/). IndexedDB is
  // kept as a write-through cache so the UI can paint quickly on cold start
  // before SSE fires the canonical snapshot. The methods below:
  //   1. await api.patchJob (throws on server error)
  //   2. merge the server's response into the in-memory job
  //   3. fire-and-forget an IDB write so cold-start paint stays useful even
  //      if the server is briefly unreachable
  //
  // Errors from the server are re-thrown so callers can surface them (e.g.
  // the JOB_LIMIT_REACHED banner on submit). IDB write failures are
  // swallowed and logged — cache failure must not break the UI.

  async saveSummaryLocal(id, fields) {
    // Server is the source of truth. If it rejects (e.g. SUMMARY_TOO_LARGE,
    // INVALID_PATCH), surface the error to the caller.
    const res = await api.patchJob(id, fields);
    const j = this.state.jobs.get(id);
    if (j && res) Object.assign(j, res);
    this._emit();
    // Best-effort IDB cache write — don't await, don't throw.
    import('./db.mjs').then((mod) => mod.patchJobSummary(id, fields)).catch((err) => {
      console.warn('IDB cache write failed:', err.message);
    });
  }

  async saveQaLocal(id, qaHistory) {
    const res = await api.patchJob(id, { qaHistory });
    const j = this.state.jobs.get(id);
    if (j && res) Object.assign(j, res);
    this._emit();
    import('./db.mjs').then((mod) => mod.patchJobQa(id, { qaHistory })).catch((err) => {
      console.warn('IDB cache write failed:', err.message);
    });
  }

  async saveSuggestedLocal(id, suggestedQuestions) {
    const res = await api.patchJob(id, { suggestedQuestions });
    const j = this.state.jobs.get(id);
    if (j && res) Object.assign(j, res);
    this._emit();
    import('./db.mjs').then((mod) => mod.patchJobSuggested(id, { suggestedQuestions })).catch((err) => {
      console.warn('IDB cache write failed:', err.message);
    });
  }

  // Clear all client-owned cached fields for a job — used when re-summarizing
  // because qaHistory / suggestedQuestions were generated against the OLD
  // summary and would be misleading if kept. Also wipes the IndexedDB row
  // for the same reason so reload doesn't show stale answers.
  async clearClientCache(id) {
    // Server-side: explicitly null each summary-related section so the
    // per-job .txt file is wiped clean (server-side semantics: null = clear).
    // If the server delete leaves the file fully empty, the SummaryStore
    // deletes the .txt entirely.
    const fields = { summary: null, summaryModel: null, summaryPrompt: null, summarizedAt: null, qaHistory: null, suggestedQuestions: null };
    try {
      await api.patchJob(id, fields);
    } catch (err) {
      // Re-throw so callers can react. Clearing the cache must not silently fail.
      throw err;
    }
    const j = this.state.jobs.get(id);
    if (j) {
      for (const k of ['summary', 'summaryModel', 'summaryPrompt', 'summarizedAt', 'summaryError', 'qaHistory', 'suggestedQuestions']) {
        delete j[k];
      }
    }
    // Wipe IDB row entirely — cleaner than field-by-field delete, and
    // avoids holding a stale partial record if the user navigates away
    // mid-clear.
    import('./db.mjs').then((mod) => mod.deleteJob(id)).catch((err) => {
      console.warn('IDB cache clear failed:', err.message);
    });
    this._emit();
  }

  /**
   * Drop the IDB cache row for a deleted job.
   *
   * When the user deletes a video on the server, the server's jobs.json and
   * per-job .txt are both gone — but the IDB row would still hold the
   * last-known summary / qaHistory / suggestedQuestions. On next reload,
   * loadLocalCache() would merge those stale fields back into the freshly
   * loaded (empty) server snapshot, making the deletion look like it didn't
   * take. Deleting the IDB row on the same delete tick closes that gap.
   */
  async removeJobCache(id) {
    try {
      const mod = await import('./db.mjs');
      await mod.deleteJob(id);
    } catch (err) {
      // Best-effort — cache miss on next reload will just skip the IDB row.
      console.warn('IDB cache delete failed:', err.message);
    }
  }

  /** Bootstrap: merge any locally-cached summary/qa/suggested jobs into memory.
   *
   *  Returns the count of jobs enriched. The server is the source of truth,
   *  but `api.listJobs()` already returns server-side summary / qaHistory /
   *  suggestedQuestions — so IDB is only useful as a fallback for fields
   *  that aren't yet on the server (e.g. an in-flight summarize that
   *  committed to IDB but the server PATCH hadn't returned when the page
   *  reloaded). We only copy fields that are missing in-memory, never
   *  overwrite canonical server data with stale cache values. */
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
            // Pure local cache — no server job (deleted, switched browser).
            // Skip; we only enrich existing server-known jobs so the sidebar
            // doesn't show ghost rows.
            continue;
          }
          // Only fill in fields the in-memory copy is missing. The server
          // snapshot from listJobs() may have already populated everything;
          // we don't want to clobber canonical data with stale IDB copies
          // (e.g. an old summary from before the user re-summarized).
          for (const k of ['summary', 'summaryModel', 'summaryPrompt', 'summarizedAt', 'summaryError', 'qaHistory', 'suggestedQuestions']) {
            if (j[k] !== undefined && existing[k] === undefined) existing[k] = j[k];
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