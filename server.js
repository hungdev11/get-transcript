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

const PORT = process.env.PORT || 3000;
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, 'data');
const TRANSCRIPTS_DIR = process.env.TRANSCRIPTS_DIR || path.join(__dirname, 'transcripts');
const PROMPTS_DIR = process.env.PROMPTS_DIR || path.join(__dirname, 'prompts');

async function main() {
  // 1. Khởi tạo
  const store = new JobStore(path.join(DATA_DIR, 'jobs.json'));
  await store.init();
  const bus = new SseBus();

  const worker = new Worker(store, bus, {
    expand,
    fetchTranscript,
    writeFile: (p, c) => require('fs').promises.writeFile(p, c, 'utf8'),
    transcriptsDir: TRANSCRIPTS_DIR,
    getStats: () => computeStats(store),
  });

  // 2. Express
  const app = express();
  app.use(express.json());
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
  // these are simply additional entry points. /welcome and /faq are the
  // only true standalone pages (other HTML routes are part of the SPA).
  for (const route of ['/welcome', '/faq']) {
    app.get(route, (req, res) => {
      res.sendFile(path.join(__dirname, 'public', `${route}.html`));
    });
  }

  attachSse(app, bus, store, () => worker);
  attachRoutes(app, {
    store, bus, worker,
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
