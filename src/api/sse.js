function attachSse(app, bus, store, getWorker) {
  app.get('/api/events', (req, res) => {
    res.set({
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache',
      'Connection': 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    res.flushHeaders();

    // Gửi snapshot ban đầu
    res.write(`event: snapshot\ndata: ${JSON.stringify({
      jobs: store.list(),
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

module.exports = { attachSse, computeStats };
