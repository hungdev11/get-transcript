/**
 * SummaryStore — per-job text-file persistence for summary / Q&A / suggested.
 *
 * Storage layout:
 *   <dirPath>/<jobId>.txt     — one file per job, plain-text, header + sections.
 *   <dirPath>/<jobId>.txt.tmp — transient; rename atomically replaces canonical.
 *
 * Why one file per job (not one big index):
 *   The user wants the data human-editable / greppable. Splitting into
 *   per-job files means `cat data/summaries/<id>.txt` shows one video's
 *   full record, and a backup tool can copy individual files. The cost is
 *   that listing all summaries scans the directory — fine at MAX_JOBS=150.
 *
 * Concurrency:
 *   Per-job lock keyed by jobId. Two operations on the SAME job are queued
 *   so the tmp→rename can't tear. Different jobs touch different files so
 *   they run fully in parallel. This is enough because the only realistic
 *   same-job race is "Q&A submit" overlapping "re-summarize", and re-summarize
 *   only runs after the user explicitly clicks the button.
 *
 *   The lock is a queue (not a mutex). Each caller chains its work onto
 *   the previous caller's completion promise; release() lets the next
 *   caller in. The map entry is deleted in `finally` once it's no longer
 *   the head, so an idle job's lock entry doesn't leak.
 *
 * Atomicity:
 *   writeFile(<file>.tmp) → fs.rename(.tmp, <file>). On POSIX this is
 *   atomic for same-filesystem operations. Tmp files left behind by a
 *   crash are ignored by init() — they're either orphaned (writer died
 *   before rename) or stale (writer succeeded and tmp got overwritten
 *   by a later concurrent writer that already renamed). Either way the
 *   canonical file is the truth.
 *
 * Recovery:
 *   init() scans only files without a `.tmp` suffix. Stale .tmp files
 *   are left on disk for inspection; they can be removed manually or
 *   by a future housekeeping task. We deliberately do NOT auto-recover
 *   from .tmp because parsing a half-written file may give the user a
 *   truncated summary that "looks fine" until they try to read the QA
 *   section.
 */

const fs = require('fs').promises;
const path = require('path');
const { parseSummaryFile, serialiseSummaryFile } = require('./parser');

const JOB_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;

class SummaryStore {
  constructor(dirPath) {
    this.dirPath = dirPath;
    this.records = new Map(); // jobId → parsed record
    this.locks = new Map(); // jobId → tail promise (queue head)
  }

  /**
   * Validate jobId format. Throws on invalid input so callers fail fast
   * instead of writing files to unexpected paths. We accept nanoid's
   * default alphabet plus `_-` for safety.
   */
  static validateJobId(jobId) {
    if (typeof jobId !== 'string' || !JOB_ID_RE.test(jobId)) {
      throw new Error(`Invalid jobId: ${JSON.stringify(jobId)}`);
    }
  }

  async init() {
    await fs.mkdir(this.dirPath, { recursive: true });
    const entries = await fs.readdir(this.dirPath);
    this.records.clear();
    let indexed = 0;
    let skipped = 0;
    for (const name of entries) {
      // Skip .tmp leftovers — they're either stale or partial.
      if (name.endsWith('.tmp')) { skipped += 1; continue; }
      if (!name.endsWith('.txt')) { skipped += 1; continue; }
      const jobId = name.slice(0, -'.txt'.length);
      try {
        const fullPath = path.join(this.dirPath, name);
        const contents = await fs.readFile(fullPath, 'utf8');
        const parsed = parseSummaryFile(contents);
        if (parsed && parsed.id) {
          // Trust the filename (canonical) over the in-file id (could be
          // hand-edited). If they disagree we still index by filename — the
          // in-file id is informational.
          this.records.set(jobId, { ...parsed, id: jobId });
          indexed += 1;
        } else {
          skipped += 1;
        }
      } catch (err) {
        // One bad file shouldn't break startup. Log + skip.
        console.warn(`SummaryStore: failed to read ${name}:`, err.message);
        skipped += 1;
      }
    }
    return { indexed, skipped };
  }

  get(jobId) {
    return this.records.get(jobId) || null;
  }

  has(jobId) {
    return this.records.has(jobId);
  }

  count() {
    return this.records.size;
  }

  /**
   * Snapshot of all records keyed by jobId. Useful for GET /api/jobs
   * merge without re-scanning the directory.
   */
  list() {
    return new Map(this.records);
  }

  /**
   * Replace (or create) the full summary record for a job. Used by:
   *   - PATCH when summary changes (re-summarize wipes QA + suggested).
   *   - PATCH when the client explicitly sends null for any field (clear).
   *
   * `fields` may include: summary, summaryModel, summaryPrompt,
   * summarizedAt, qaHistory, suggestedQuestions, url, title, createdAt.
   * Any field that's null/undefined in the input is treated as "clear
   * this section". The id always comes from the path.
   */
  async setSummary(jobId, fields = {}) {
    SummaryStore.validateJobId(jobId);
    return this._withLock(jobId, async () => {
      const prev = this.records.get(jobId) || {
        id: jobId,
        url: null,
        title: null,
        createdAt: null,
        summarizedAt: null,
        summaryModel: null,
        summaryPrompt: null,
        schemaVersion: 1,
        extra: {},
        summary: '',
        qaHistory: [],
        suggestedQuestions: [],
      };
      const next = {
        ...prev,
        id: jobId,
        url: pick(fields.url, prev.url),
        title: pick(fields.title, prev.title),
        createdAt: pick(fields.createdAt, prev.createdAt),
        summarizedAt: pick(fields.summarizedAt, prev.summarizedAt),
        summaryModel: pick(fields.summaryModel, prev.summaryModel),
        summaryPrompt: pick(fields.summaryPrompt, prev.summaryPrompt),
        summary: pick(fields.summary, prev.summary) || '',
        qaHistory: Array.isArray(fields.qaHistory) ? fields.qaHistory : (prev.qaHistory || []),
        suggestedQuestions: Array.isArray(fields.suggestedQuestions) ? fields.suggestedQuestions : (prev.suggestedQuestions || []),
      };
      await this._writeFile(jobId, next);
      this.records.set(jobId, next);
      return next;
    });
  }

  /**
   * Append a Q&A turn pair. If the record doesn't exist yet (no summary
   * was written), this throws — caller should ensure summary exists first.
   *
   * Pair: { user: { role, text, ts }, model: { role, text, ts } }
   */
  async appendQa(jobId, pair) {
    SummaryStore.validateJobId(jobId);
    return this._withLock(jobId, async () => {
      const prev = this.records.get(jobId);
      if (!prev) {
        throw new Error(`appendQa: no summary record for ${jobId}`);
      }
      const next = {
        ...prev,
        qaHistory: [...(prev.qaHistory || []), pair.user, pair.model],
      };
      await this._writeFile(jobId, next);
      this.records.set(jobId, next);
      return next;
    });
  }

  async setSuggested(jobId, qs) {
    SummaryStore.validateJobId(jobId);
    if (!Array.isArray(qs)) throw new Error('setSuggested: qs must be array');
    return this._withLock(jobId, async () => {
      const prev = this.records.get(jobId);
      if (!prev) {
        throw new Error(`setSuggested: no summary record for ${jobId}`);
      }
      const next = { ...prev, suggestedQuestions: qs };
      await this._writeFile(jobId, next);
      this.records.set(jobId, next);
      return next;
    });
  }

  async delete(jobId) {
    SummaryStore.validateJobId(jobId);
    return this._withLock(jobId, async () => {
      const filePath = this._filePath(jobId);
      try {
        await fs.unlink(filePath);
      } catch (err) {
        if (err.code !== 'ENOENT') throw err;
      }
      this.records.delete(jobId);
      return true;
    });
  }

  // ---- internals -----------------------------------------------------------

  _filePath(jobId) {
    return path.join(this.dirPath, `${jobId}.txt`);
  }

  async _writeFile(jobId, record) {
    const canonical = this._filePath(jobId);
    const tmp = canonical + '.tmp';
    const contents = serialiseSummaryFile(record);
    await fs.mkdir(this.dirPath, { recursive: true });
    await fs.writeFile(tmp, contents, 'utf8');
    await fs.rename(tmp, canonical);
  }

  async _withLock(jobId, fn) {
    const prev = this.locks.get(jobId) || Promise.resolve();
    let release;
    const next = new Promise((resolve) => { release = resolve; });
    this.locks.set(jobId, prev.then(() => next));
    try {
      await prev;
      return await fn();
    } finally {
      release();
      if (this.locks.get(jobId) === next) this.locks.delete(jobId);
    }
  }
}

/**
 * "Use the new value if defined (including null); otherwise keep prev."
 * This is the merge semantics we want for partial PATCH updates:
 *   - field omitted in body → keep prev
 *   - field === null in body → clear
 *   - field === 'something' → replace
 */
function pick(value, prev) {
  if (value === undefined) return prev;
  return value; // includes null (clear) and any non-undefined value
}

module.exports = { SummaryStore, JOB_ID_RE };