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

  // Settings are stored in localStorage (browser-side only).
  // Stored fields: model, defaultPrompt, customPrompt, hasApiKey (boolean flag only).
  // The actual API key is kept in localStorage under a separate key to keep edits explicit.
  getConfig: () => {
    const model = localStorage.getItem('cfg.model') || 'gemini-2.5-flash';
    const defaultPrompt = localStorage.getItem('cfg.defaultPrompt') || 'great-books-summarizer';
    const customPrompt = localStorage.getItem('cfg.customPrompt') || '';
    const hasApiKey = !!localStorage.getItem('cfg.apiKey');
    return Promise.resolve({ model, defaultPrompt, customPrompt, hasApiKey });
  },

  saveConfig: (patch) => {
    if (typeof patch.model === 'string') localStorage.setItem('cfg.model', patch.model.trim());
    if (typeof patch.defaultPrompt === 'string') localStorage.setItem('cfg.defaultPrompt', patch.defaultPrompt);
    if (typeof patch.customPrompt === 'string') localStorage.setItem('cfg.customPrompt', patch.customPrompt);
    // Only persist apiKey when user actually typed something (settingsModal already gates this).
    if (typeof patch.apiKey === 'string' && patch.apiKey.trim()) {
      localStorage.setItem('cfg.apiKey', patch.apiKey.trim());
    }
    return Promise.resolve();
  },

  summarize: (id, body = {}) => jsonFetch(`/api/jobs/${id}/summarize`, {
    method: 'POST',
    body: JSON.stringify(body),
  }),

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