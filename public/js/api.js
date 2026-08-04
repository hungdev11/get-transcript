async function jsonFetch(url, options = {}) {
  const res = await fetch(url, {
    headers: { 'Content-Type': 'application/json' },
    ...options,
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.error || `HTTP ${res.status}`);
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

  downloadUrl: (id, format = 'txt') => `/api/jobs/${id}/download?format=${format}`,

  connectSse(onEvent) {
    const es = new EventSource('/api/events');
    const events = ['snapshot', 'job.created', 'job.updated', 'job.deleted', 'stats.changed'];
    for (const evt of events) {
      es.addEventListener(evt, (e) => {
        try { onEvent(evt, JSON.parse(e.data)); } catch {}
      });
    }
    return es;
  },
};