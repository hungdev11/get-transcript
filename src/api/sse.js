/**
 * Strip the heavy transcript fields (large text) from a job object for SSE
 * broadcast. Detail.js re-fetches the full job via GET /api/jobs/:id
 * when the user opens a row, so the snapshot doesn't need transcriptText.
 *
 * `summaryError` is also stripped — it's a client-only IDB field that's
 * never persisted server-side.
 */
function slimJob(job, summary) {
  if (!job) return job;
  const { transcriptText, transcriptSegments, summaryError, ...rest } = job;
  if (!summary) return rest;
  return {
    ...rest,
    summary: summary.summary || null,
    summaryModel: summary.summaryModel || null,
    summaryPrompt: summary.summaryPrompt || null,
    summarizedAt: summary.summarizedAt || null,
    qaHistory: summary.qaHistory || [],
    suggestedQuestions: summary.suggestedQuestions || [],
  };
}

function attachSse(app, bus, store, getWorker, summaryStore) {
  app.get('/api/events', (req, res) => {
    res.set({
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache',
      'Connection': 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    res.flushHeaders();

    // Gửi snapshot ban đầu (slim — không kèm transcriptText)
    const summaries = summaryStore ? summaryStore.list() : new Map();
    const jobs = store.list().map((j) => slimJob(j, summaries.get(j.id)));
    res.write(`event: snapshot\ndata: ${JSON.stringify({
      jobs,
      stats: computeStats(store),
      paused: getWorker ? getWorker().paused : false,
    })}\n\n`);

    // Subscribe bus
    const unsubscribe = bus.subscribe((event, data) => {
      res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    });

    // Heartbeat
    const heartbeat = setInterval(() => {
      res.write(`: ping\n\n`);
    }, 15000);

    req.on('close', () => {
      clearInterval(heartbeat);
      unsubscribe();
    });
  });
}

function computeStats(store) {
  const counts = { total: 0, queued: 0, expanding: 0, waiting: 0, fetching: 0, done: 0, error: 0, blocked: 0, skipped: 0 };
  for (const job of store.list()) {
    counts.total++;
    counts[job.status] = (counts[job.status] || 0) + 1;
  }
  return counts;
}

module.exports = { attachSse, computeStats, slimJob };
