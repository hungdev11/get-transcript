const express = require('express');
const path = require('path');
const { JobStore } = require('./src/queue/store');
const { SseBus } = require('./src/queue/sse-bus');
const { Worker } = require('./src/queue/worker');
const { attachSse } = require('./src/api/sse');
const { attachRoutes } = require('./src/api/routes');
const { expand, getVideoMeta, getPlaylistItems } = require('./src/yt/expand');
const { fetchTranscript } = require('./src/yt/fetchTranscript');
const { computeStats } = require('./src/api/sse');
const { SummaryStore } = require('./src/storage/summaryStore');

const PORT = process.env.PORT || 3367;
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, 'data');
const TRANSCRIPTS_DIR = process.env.TRANSCRIPTS_DIR || path.join(__dirname, 'transcripts');
const PROMPTS_DIR = process.env.PROMPTS_DIR || path.join(__dirname, 'prompts');
const MAX_JOBS = Number(process.env.MAX_JOBS) || 150;

async function main() {
  // 1. Khởi tạo
  const store = new JobStore(path.join(DATA_DIR, 'jobs.json'), { maxJobs: MAX_JOBS });
  await store.init();
  console.log(`  MAX_JOBS: ${MAX_JOBS}`);
  // Summary store holds per-job .txt files. Separate from JobStore so
  // transcript/metadata churn doesn't rewrite the (potentially large) .txt
  // file on every progress tick. Server is the source of truth for
  // summary + Q&A + suggested questions; IndexedDB is just a cache layer.
  const summaryStore = new SummaryStore(path.join(DATA_DIR, 'summaries'));
  const summaryInit = await summaryStore.init();
  console.log(`  Summaries: ${summaryInit.indexed} indexed, ${summaryInit.skipped} skipped`);
  const bus = new SseBus();

  // Bounded parallel job pool. Default 1 = current single-job behavior; users
  // opt into parallelism (recommended 2) via MAX_PARALLEL_JOBS env var.
  const MAX_PARALLEL_JOBS = Number(process.env.MAX_PARALLEL_JOBS) || 1;
  console.log(`  MAX_PARALLEL_JOBS: ${MAX_PARALLEL_JOBS}`);

  const worker = new Worker(store, bus, {
    expand,
    fetchTranscript,
    writeFile: (p, c) => require('fs').promises.writeFile(p, c, 'utf8'),
    transcriptsDir: TRANSCRIPTS_DIR,
    getStats: () => computeStats(store),
    maxParallelJobs: MAX_PARALLEL_JOBS,
  });

  // 2. Express
  const app = express();
  // JSON body limit raised so PATCH /api/jobs/:id can carry a 1MB summary
  // plus a qaHistory up to 5MB. Default is 100kb which trips the bodyparser
  // before our own SUMMARY_TOO_LARGE check runs.
  app.use(express.json({ limit: '10mb' }));
  app.use(express.static(path.join(__dirname, 'public'), {
    etag: false,
    lastModified: false,
    setHeaders: (res) => {
      // Disable caching so users always get the latest frontend code
      res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
      res.setHeader('Pragma', 'no-cache');
    },
  }));

  // Friendly URLs for standalone static pages — accept both with and
  // without the .html extension. Routes are checked BEFORE express.static
  // wouldn't have matched anyway (it requires the file extension), so
  // these are simply additional entry points. /faq is the only true
  // standalone page (other HTML routes are part of the SPA).
  for (const route of ['/faq']) {
    app.get(route, (req, res) => {
      res.sendFile(path.join(__dirname, 'public', `${route}.html`));
    });
  }

  attachSse(app, bus, store, () => worker, summaryStore);
  attachRoutes(app, {
    store, bus, worker,
    summaryStore,
    promptsDir: PROMPTS_DIR,
    expand,
    getVideoMeta,
    getPlaylistItems,
  });

  // 3. Start
  app.listen(PORT, () => {
    console.log(`Server listening on http://localhost:${PORT}`);
    console.log(`  Data: ${DATA_DIR}`);
    console.log(`  Transcripts: ${TRANSCRIPTS_DIR}`);
  });

  // 4. Worker start (sau khi server lắng nghe)
  worker.start(1000);

  // Graceful shutdown
  process.on('SIGINT', async () => {
    console.log('\nShutting down...');
    await worker.stop();
    process.exit(0);
  });
}

main().catch(err => {
  console.error('Failed to start:', err);
  process.exit(1);
});
