import { store } from '../store.js';
import { api } from '../api.js';
import { mountTranscript } from './transcript.js';
import { mountPreviewModal } from './previewModal.js';
import * as sc from '../summarize-client.mjs';
import { mountSettingsModal } from './settingsModal.js';
import { mountQaThread } from './qaThread.js';
import { renderMarkdown } from './markdown.js';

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
      const transcript = fullJob.transcriptText || '';
      const charCount = transcript.length;
      const wordCount = transcript.split(/\s+/).filter(Boolean).length;
      const tooShort = charCount < 500;

      // Load prompt list once (cached by browser after first fetch)
      const prompts = await api.listPrompts();
      const cfg = sc.getConfig();
      const activePromptName = fullJob.summaryPrompt || cfg.defaultPrompt;

      const actions = document.createElement('div');
      actions.className = 'detail__actions';

      const promptSelect = document.createElement('select');
      promptSelect.className = 'detail__prompt-select';
      for (const p of prompts) {
        const opt = document.createElement('option');
        opt.value = p.name;
        opt.textContent = `${p.name} — ${p.description.slice(0, 60)}`;
        if (p.name === activePromptName) opt.selected = true;
        promptSelect.appendChild(opt);
      }
      if (fullJob.summary) promptSelect.disabled = true; // locked per spec
      actions.appendChild(promptSelect);

      const sumBtn = document.createElement('button');
      sumBtn.className = 'btn btn--primary';
      sumBtn.textContent = fullJob.summary ? '↻ Tóm tắt lại' : '✨ Tóm tắt';
      if (tooShort && !fullJob.summary) sumBtn.disabled = true;
      sumBtn.addEventListener('click', () => doSummarize(sumBtn, promptSelect));
      actions.appendChild(sumBtn);

      if (fullJob.summary) {
        const previewBtn = document.createElement('button');
        previewBtn.className = 'btn';
        previewBtn.textContent = 'Preview';
        previewBtn.addEventListener('click', () => previewCtl.open(fullJob.summary));
        actions.appendChild(previewBtn);

        const dlBtn = document.createElement('a');
        dlBtn.className = 'btn';
        dlBtn.textContent = '⬇ .md';
        dlBtn.href = api.downloadUrl(fullJob.id, 'md');
        dlBtn.download = '';
        actions.appendChild(dlBtn);
      }
      root.appendChild(actions);

      // Over-summarize guard
      if (tooShort && !fullJob.summary) {
        const warn = document.createElement('div');
        warn.className = 'detail__warn';
        warn.textContent = `⚠ Transcript quá ngắn (${charCount} ký tự, ~${wordCount} từ) — không cần tóm tắt.`;
        root.appendChild(warn);
      }

      // Video embed (existing)
      const playerId = `yt-player-${fullJob.id}`;
      const videoId = fullJob.videoId;
      if (videoId) {
        const playerWrap = document.createElement('div');
        playerWrap.className = 'detail__player';
        playerWrap.innerHTML = `<iframe id="${playerId}" class="detail__player-iframe"
          src="https://www.youtube-nocookie.com/embed/${encodeURIComponent(videoId)}?enablejsapi=1&rel=0"
          title="YouTube video player"
          frameborder="0"
          allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share"
          allowfullscreen></iframe>`;
        root.appendChild(playerWrap);
      }

      // Stale-timestamp warning (existing)
      const hasTimestamps = fullJob.summary && /\]\(t:\d+\)/.test(fullJob.summary);
      if (fullJob.summary && !hasTimestamps) {
        const warn = document.createElement('div');
        warn.className = 'detail__warn';
        warn.textContent = '⚠ Bản tóm tắt này chưa có timestamp. Bấm "↻ Tóm tắt lại" để tạo lại.';
        root.appendChild(warn);
      }

      // Status + body
      if (fullJob.summary) {
        const status = document.createElement('div');
        status.className = 'detail__meta';
        const when = new Date(fullJob.summarizedAt || Date.now()).toLocaleString('vi-VN');
        status.textContent = `Model: ${fullJob.summaryModel} · Prompt: ${fullJob.summaryPrompt} · ${when}`;
        root.appendChild(status);

        const wrap = document.createElement('div');
        wrap.className = 'detail__markdown';
        wrap.innerHTML = renderMarkdown(fullJob.summary);

        // Wire timestamp click-seek (existing)
        wrap.querySelectorAll('a.ts-link').forEach((a) => {
          a.addEventListener('click', (e) => {
            e.preventDefault();
            const sec = parseInt(a.dataset.ts || '0', 10);
            if (!Number.isFinite(sec) || sec < 0) return;
            const iframe = document.getElementById(playerId);
            if (!iframe || !iframe.contentWindow) return;
            iframe.contentWindow.postMessage(
              JSON.stringify({ event: 'command', func: 'seekTo', args: [sec, true] }), '*');
            iframe.contentWindow.postMessage(
              JSON.stringify({ event: 'command', func: 'playVideo', args: [] }), '*');
            iframe.scrollIntoView({ behavior: 'smooth', block: 'start' });
          });
        });
        root.appendChild(wrap);
      } else {
        const status = document.createElement('div');
        status.className = 'detail__meta';
        status.textContent = 'Chưa có bản tóm tắt. Bấm "✨ Tóm tắt" để tạo.';
        root.appendChild(status);
      }

      // Q&A thread (mounts under summary)
      if (fullJob.summary) {
        const qaMount = document.createElement('div');
        qaMount.className = 'detail__qa';
        root.appendChild(qaMount);
        mountQaThread(qaMount, {
          job: fullJob,
          onQuestionsUpdated: (qs) => {
            // Persist to server in background
            api.patchJob(fullJob.id, { suggestedQuestions: qs }).catch(() => {});
          },
        });
      }

      async function doSummarize(btn, selectEl) {
        if (!sc.getKey()) {
          if (confirm('Chưa có Gemini API key. Mở Settings để thêm ngay?')) {
            settingsCtl.open().catch(() => {});
          }
          return;
        }
        const chosenPromptName = selectEl.value;
        // Persist choice for next session
        sc.setConfig({ defaultPrompt: chosenPromptName });

        btn.disabled = true;
        const orig = btn.textContent;
        btn.textContent = 'Đang tóm tắt...';
        // tab visibility handler (existing) preserved
        let tabHidden = false;
        const onVis = () => {
          if (document.visibilityState === 'hidden') {
            tabHidden = true;
            btn.textContent = 'Đang tóm tắt (tab ẩn)...';
          } else if (tabHidden) {
            btn.textContent = 'Đang tóm tắt...';
            store.setState({});
          }
        };
        document.addEventListener('visibilitychange', onVis);
        try {
          const promptsList = await api.listPrompts();
          const promptEntry = promptsList.find(p => p.name === chosenPromptName);
          if (!promptEntry) throw new Error(`Không tìm thấy prompt: ${chosenPromptName}`);

          const { summary, model } = await sc.summarize({
            promptContent: promptEntry.content,
            transcript: transcript,
          });

          // Persist to server
          const updated = await api.patchJob(fullJob.id, {
            summary,
            summaryModel: model,
            summaryPrompt: chosenPromptName,
            summarizedAt: Date.now(),
          });
          Object.assign(fullJob, updated);
          ui.get(fullJob.id).activeTab = 'summary';
          store.setState({});

          // Generate suggested questions in the background
          try {
            const qs = await sc.generateSuggestedQuestions(transcript);
            const u2 = await api.patchJob(fullJob.id, { suggestedQuestions: qs });
            Object.assign(fullJob, u2);
            store.setState({});
          } catch (err) {
            console.warn('Suggested-questions generation failed:', err.message);
          }
        } catch (err) {
          const code = err.code || (err.body && err.body.code);
          if (code === 'NO_API_KEY') {
            if (confirm('Chưa có Gemini API key. Mở Settings để thêm ngay?')) {
              settingsCtl.open().catch(() => {});
            }
          } else if (err.status === 429 || err.status === 403) {
            alert('Gemini đang chặn IP này. Đổi mạng hoặc dùng VPN.');
          } else {
            alert('Lỗi tóm tắt: ' + err.message);
          }
          btn.disabled = false;
          btn.textContent = orig;
        } finally {
          document.removeEventListener('visibilitychange', onVis);
        }
      }
    }
  });
}
