import { store } from '../store.js';
import { api } from '../api.js';
import { mountTranscript } from './transcript.js';
import { mountPreviewModal } from './previewModal.js';
import { mountSettingsModal } from './settingsModal.js';
import { renderMarkdown } from './markdown.js';
import { summarize as callSummarize, getConfig as readSummarizeCfg } from '../summarize-client.mjs';

const TABS = [
  { id: 'original', label: 'Bản gốc' },
  { id: 'summary', label: 'Bản tóm tắt' },
];

export function mountDetail() {
  const root = document.getElementById('detail');
  const transcriptCtl = mountTranscript();
  const previewCtl = mountPreviewModal();
  const settingsCtl = mountSettingsModal();

  // Per-job UI state lives outside the store so re-renders keep current tab.
  const ui = new Map(); // jobId -> { activeTab }

  store.subscribe(async (state) => {
    const job = state.selectedId ? state.jobs.get(state.selectedId) : null;
    if (!job) {
      root.innerHTML = '<div class="detail__empty"><p>← Chọn một video để xem transcript</p></div>';
      return;
    }

    // Lazily load full transcript + summary if missing
    let fullJob = job;
    if (job.status === 'done' && (!job.transcriptText || (!job.summary && !job.summaryError))) {
      try { fullJob = await api.getJob(job.id); } catch {}
    }

    if (!ui.has(fullJob.id)) ui.set(fullJob.id, { activeTab: 'original' });
    const state2 = ui.get(fullJob.id);

    root.innerHTML = '';

    // Title + meta
    const h2 = document.createElement('h2');
    h2.className = 'detail__title';
    h2.textContent = fullJob.title || fullJob.url;
    root.appendChild(h2);

    const meta = document.createElement('div');
    meta.className = 'detail__meta';
    meta.textContent = `Trạng thái: ${fullJob.status} · ${fullJob.progress || 0}%` +
      (fullJob.playlistName ? ` · Playlist: ${fullJob.playlistName}` : '');
    root.appendChild(meta);

    // Show a stable "Đang tóm tắt..." banner on every tab while a
    // summarize call is in flight for this job. Driven off the store so
    // it survives tab switches / re-renders.
    const summarizingSelf = state.summarizingJobId === fullJob.id;
    if (summarizingSelf) {
      const banner = document.createElement('div');
      banner.className = 'detail__banner detail__banner--summarizing';
      banner.textContent = '⏳ Đang tóm tắt video này... (chuyển tab được, bản tóm tắt sẽ hiện khi xong)';
      root.appendChild(banner);
    }

    // Playlist roots have children — they represent a whole playlist, not a single
    // video, so detail panel shouldn't show "(trống)" transcript.
    const isPlaylistRoot = !fullJob.playlistJobId && state.jobs.size > 0 &&
      Array.from(state.jobs.values()).some(j => j.playlistJobId === fullJob.id);

    if (fullJob.status === 'done') {
      if (isPlaylistRoot) {
        renderPlaylistRoot();
        return;
      }
      // Tabs
      const tabBar = document.createElement('div');
      tabBar.className = 'detail__tabs';
      for (const t of TABS) {
        const tab = document.createElement('button');
        tab.className = 'detail__tab' + (state2.activeTab === t.id ? ' detail__tab--active' : '');
        tab.textContent = t.label;
        if (t.id === 'summary' && fullJob.summary) tab.textContent += ' ✓';
        tab.addEventListener('click', () => {
          state2.activeTab = t.id;
          render();
        });
        tabBar.appendChild(tab);
      }
      root.appendChild(tabBar);

      if (state2.activeTab === 'original') {
        renderOriginal();
      } else {
        renderSummary();
      }
    } else if (fullJob.status === 'error') {
      const err = document.createElement('div');
      err.className = 'detail__meta';
      err.style.color = 'var(--error)';
      err.textContent = `Lỗi: ${fullJob.error || 'không rõ'}`;
      root.appendChild(err);
    } else {
      const p = document.createElement('p');
      p.textContent = 'Đang xử lý...';
      root.appendChild(p);
    }

    function render() {
      // Re-trigger this subscription to pick up the new activeTab
      store.setState({});
    }

    function renderPlaylistRoot() {
      const children = Array.from(state.jobs.values())
        .filter(j => j.playlistJobId === fullJob.id);
      const doneCount = children.filter(c => c.status === 'done').length;

      const info = document.createElement('div');
      info.className = 'detail__meta';
      info.textContent = `Playlist gồm ${children.length} video · ${doneCount} hoàn thành. Chọn một video bên sidebar để xem transcript.`;
      root.appendChild(info);

      const dlBtn = document.createElement('a');
      dlBtn.className = 'btn btn--primary';
      dlBtn.textContent = '⤓ Tải cả playlist (ZIP)';
      dlBtn.href = api.playlistZipUrl(fullJob.id);
      dlBtn.download = '';
      root.appendChild(dlBtn);
    }

    function renderOriginal() {
      const actions = document.createElement('div');
      actions.className = 'detail__actions';

      const copyBtn = document.createElement('button');
      copyBtn.className = 'btn';
      copyBtn.textContent = 'Copy';
      transcriptCtl.showCopyButton(copyBtn, fullJob.transcriptText || '');
      actions.appendChild(copyBtn);

      const previewBtn = document.createElement('button');
      previewBtn.className = 'btn';
      previewBtn.textContent = 'Preview';
      previewBtn.addEventListener('click', () => previewCtl.open(fullJob.transcriptText || ''));
      actions.appendChild(previewBtn);

      const dlBtn = document.createElement('a');
      dlBtn.className = 'btn btn--primary';
      dlBtn.textContent = '⬇ .txt';
      dlBtn.href = api.downloadUrl(fullJob.id, 'txt');
      dlBtn.download = '';
      actions.appendChild(dlBtn);

      root.appendChild(actions);

      const pre = document.createElement('pre');
      pre.className = 'transcript';
      pre.textContent = fullJob.transcriptText || '(trống)';
      root.appendChild(pre);
    }

    async function renderSummary() {
      const actions = document.createElement('div');
      actions.className = 'detail__actions';

      // Over-summarize heuristic: a transcript that's too short doesn't need
      // an AI summary. Mirror the server-side check so we can warn up front
      // and disable the button. The server still validates, so this is a UX hint.
      const transcript = fullJob.transcriptText || '';
      const charCount = transcript.length;
      const wordCount = transcript.split(/\s+/).filter(Boolean).length;
      const tooShort = charCount < 500;

      // Tóm tắt button — drives off store.summarizingJobId so the label
      // remains "Đang tóm tắt..." even after the user switches tabs (the
      // DOM is re-rendered each render(), so the original `btn` reference
      // is gone, but the store value is not).
      const isSummarizing = state.summarizingJobId === fullJob.id;
      const sumBtn = document.createElement('button');
      sumBtn.className = 'btn btn--primary';
      sumBtn.textContent = isSummarizing
        ? 'Đang tóm tắt...'
        : (fullJob.summary ? '↻ Tóm tắt lại' : '✨ Tóm tắt');
      sumBtn.disabled = isSummarizing || (tooShort && !fullJob.summary);
      sumBtn.addEventListener('click', () => doSummarize(sumBtn));
      actions.appendChild(sumBtn);

      // Preview markdown
      if (fullJob.summary) {
        const previewBtn = document.createElement('button');
        previewBtn.className = 'btn';
        previewBtn.textContent = 'Preview';
        previewBtn.addEventListener('click', () => previewCtl.open(fullJob.summary));
        actions.appendChild(previewBtn);

        // Download .md
        const dlBtn = document.createElement('a');
        dlBtn.className = 'btn';
        dlBtn.textContent = '⬇ .md';
        dlBtn.href = api.downloadUrl(fullJob.id, 'md');
        dlBtn.download = '';
        actions.appendChild(dlBtn);
      }

      root.appendChild(actions);

      // Video embed (YouTube iframe) — full width of tab, above summary
      const playerId = `yt-player-${fullJob.id}`;
      const videoId = fullJob.videoId;
      if (videoId) {
        const playerWrap = document.createElement('div');
        playerWrap.className = 'detail__player';
        // Use youtube-nocookie + enablejsapi=1 so we can seek from outside via postMessage
        playerWrap.innerHTML = `<iframe id="${playerId}" class="detail__player-iframe"
          src="https://www.youtube-nocookie.com/embed/${encodeURIComponent(videoId)}?enablejsapi=1&rel=0"
          title="YouTube video player"
          frameborder="0"
          allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share"
          allowfullscreen></iframe>`;
        root.appendChild(playerWrap);
      }

      // Status line
      const status = document.createElement('div');
      status.className = 'detail__meta';
      // Detect summaries created before the t: timestamp feature existed
      const hasTimestamps = fullJob.summary && /\]\(t:\d+\)/.test(fullJob.summary);
      if (fullJob.summary && !hasTimestamps) {
        const warn = document.createElement('div');
        warn.className = 'detail__warn';
        warn.textContent = '⚠ Bản tóm tắt này chưa có timestamp. Bấm "↻ Tóm tắt lại" để tạo lại với prompt mới.';
        root.appendChild(warn);
      }
      // Over-summarize warning: very short transcripts don't justify an AI summary.
      if (tooShort && !fullJob.summary) {
        const warn = document.createElement('div');
        warn.className = 'detail__warn';
        warn.textContent = `⚠ Transcript quá ngắn (${charCount} ký tự, ~${wordCount} từ) — không cần tóm tắt.`;
        root.appendChild(warn);
      }
      if (fullJob.summary) {
        const when = new Date(fullJob.summarizedAt || Date.now()).toLocaleString('vi-VN');
        status.textContent = `Model: ${fullJob.summaryModel} · Prompt: ${fullJob.summaryPrompt} · ${when}`;
      } else {
        status.textContent = 'Chưa có bản tóm tắt. Bấm "✨ Tóm tắt" để tạo.';
      }
      root.appendChild(status);

      // Body: render markdown
      if (fullJob.summary) {
        const wrap = document.createElement('div');
        wrap.className = 'detail__markdown';
        wrap.innerHTML = renderMarkdown(fullJob.summary);

        // Wire timestamp links to seek the YouTube player
        wrap.querySelectorAll('a.ts-link').forEach((a) => {
          a.addEventListener('click', (e) => {
            e.preventDefault();
            const sec = parseInt(a.dataset.ts || '0', 10);
            if (!Number.isFinite(sec) || sec < 0) return;
            const iframe = document.getElementById(playerId);
            if (!iframe || !iframe.contentWindow) return;
            // YouTube IFrame Player API: postMessage with seekTo command
            iframe.contentWindow.postMessage(
              JSON.stringify({
                event: 'command',
                func: 'seekTo',
                args: [sec, true],
              }),
              '*'
            );
            // Also start playback if paused
            iframe.contentWindow.postMessage(
              JSON.stringify({ event: 'command', func: 'playVideo', args: [] }),
              '*'
            );
            // Scroll player into view if not visible
            iframe.scrollIntoView({ behavior: 'smooth', block: 'start' });
          });
        });

        root.appendChild(wrap);
      }

      async function doSummarize(btn) {
        // Verify API key first (kept in localStorage by Settings modal)
        if (!localStorage.getItem('geminiKey')) {
          if (confirm('Chưa có Gemini API key. Mở Settings để thêm ngay?')) {
            settingsCtl.open().catch(err => alert(err.message));
          }
          return;
        }
        // Over-summarize guard — mirror server-side check (kept here as UX hint).
        if (tooShort) {
          alert(`Transcript quá ngắn (${charCount} ký tự, ~${wordCount} từ) — không cần tóm tắt.`);
          return;
        }
        // Mark in-flight in the store so the banner persists across tab switches.
        // UI re-renders based on `state.summarizingJobId`, not local DOM state.
        store.setSummarizing(fullJob.id);
        try {
          // Client-side summarize: fetch the chosen prompt template, then call Gemini.
          const cfg = readSummarizeCfg();
          const prompts = await api.listPrompts();
          const chosen = prompts.find(p => p.name === cfg.defaultPrompt) || prompts[0];
          if (!chosen) {
            throw new Error('Không tìm thấy prompt template nào trong /api/prompts');
          }
          const { summary, model, promptName } = await callSummarize({
            promptContent: chosen.content,
            transcript: fullJob.transcriptText || '',
          });
          // Mutate the job object held in the store; UI re-renders via setState.
          fullJob.summary = summary;
          fullJob.summaryModel = model;
          fullJob.summaryPrompt = promptName;
          fullJob.summarizedAt = Date.now();
          fullJob.summaryError = null;
          ui.get(fullJob.id).activeTab = 'summary';
          store.upsertJob(fullJob);
        } catch (err) {
          alert('Lỗi tóm tắt: ' + err.message);
        } finally {
          store.setSummarizing(null);
        }
      }
    }
  });
}
