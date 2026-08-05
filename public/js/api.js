async function jsonFetch(url, options = {}) {
  const res = await fetch(url, {
    headers: { 'Content-Type': 'application/json' },
    ...options,
  });
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    const err = new Error(body.error || `HTTP ${res.status}`);
    err.code = body.code;
    err.body = body;
    err.status = res.status;
    throw err;
  }
  return res.json();
}

export const api = {
  listJobs: () => jsonFetch('/api/jobs'),

  getJob: (id) => jsonFetch(`/api/jobs/${id}`),

  submitJob: (url, languages) => jsonFetch('/api/jobs', {
    method: 'POST',
    body: JSON.stringify({ url, languages }),
  }),

  retryJob: (id) => jsonFetch(`/api/jobs/${id}/retry`, { method: 'POST' }),

  resumeAll: () => jsonFetch('/api/jobs/resume', { method: 'POST' }),

  deleteJob: (id) => jsonFetch(`/api/jobs/${id}`, { method: 'DELETE' }),

  clearAll: () => jsonFetch('/api/jobs', { method: 'DELETE' }),

  patchJob: (id, patch) => jsonFetch(`/api/jobs/${id}`, {
    method: 'PATCH',
    body: JSON.stringify(patch),
  }),

  pauseWorker: () => jsonFetch('/api/worker/pause', { method: 'POST' }),
  resumeWorker: () => jsonFetch('/api/worker/resume', { method: 'POST' }),

  playlistZipUrl: (id) => `/api/playlists/${id}/download.zip`,

  downloadUrl: (id, format = 'txt') => `/api/jobs/${id}/download?format=${format}`,

  listPrompts: () => jsonFetch('/api/prompts'),

  connectSse(onEvent) {
    const es = new EventSource('/api/events');
    const events = ['snapshot', 'job.created', 'job.updated', 'job.deleted', 'stats.changed', 'worker.paused'];
    for (const evt of events) {
      es.addEventListener(evt, (e) => {
        try { onEvent(evt, JSON.parse(e.data)); } catch {}
      });
    }
    return es;
  },
};