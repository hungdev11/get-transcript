import { store } from '../store.js';
import { api } from '../api.js';
import { mountTranscript } from './transcript.js';
import { mountPreviewModal } from './previewModal.js';
import * as sc from '../summarize-client.mjs';
import { mountSettingsModal } from './settingsModal.js';
import { mountPromptSettingsModal } from './promptSettingsModal.js';
import { mountQaThread, clearQaThreadCache } from './qaThread.js';
import { renderMarkdown } from './markdown.js';
import { SAMPLE_VIDEO_URL, SAMPLE_VIDEO_LABEL } from '../constants.js';
import { formatEta } from '../util/formatEta.mjs';
import { withButtonLoading } from './loading.js';

const TABS = [
  { id: 'original', label: 'Bản gốc' },
  { id: 'summary', label: 'Bản tóm tắt' },
];

// Render the hero empty state shown when no job is selected. Pure DOM
// (no innerHTML injection) so future i18n / dynamic content is safe.
// Includes a "Thử video mẫu" button that drives the same code path as
// the sidebar's sample button (paste into url-input + submit).
function renderEmptyState(root) {
  root.innerHTML = '';
  const wrap = document.createElement('div');
  wrap.className = 'detail__empty-hero';

  const icon = document.createElement('div');
  icon.className = 'detail__empty-icon';
  icon.textContent = '📺';
  wrap.appendChild(icon);

  const title = document.createElement('h2');
  title.className = 'detail__empty-title';
  title.textContent = 'Tóm tắt YouTube bằng AI';
  wrap.appendChild(title);

  const features = document.createElement('ul');
  features.className = 'detail__empty-features';
  for (const text of [
    'Tóm tắt tự động bằng AI',
    'Click [mm:ss] để nhảy đến đoạn đó trong video',
    'Hỏi đáp về nội dung video',
  ]) {
    const li = document.createElement('li');
    li.textContent = text;
    features.appendChild(li);
  }
  wrap.appendChild(features);

  const sampleBtn = document.createElement('button');
  sampleBtn.type = 'button';
  sampleBtn.className = 'btn btn--primary detail__empty-sample';
  sampleBtn.textContent = '▶ Thử với video mẫu';
  sampleBtn.title = SAMPLE_VIDEO_LABEL;
  sampleBtn.addEventListener('click', () => {
    const input = document.getElementById('url-input');
    const form = document.getElementById('input-form');
    if (!input || !form) return;
    input.value = SAMPLE_VIDEO_URL;
    if (typeof form.requestSubmit === 'function') {
      form.requestSubmit();
    } else {
      form.dispatchEvent(new Event('submit', { cancelable: true }));
    }
  });
  wrap.appendChild(sampleBtn);

  const hint = document.createElement('p');
  hint.className = 'detail__empty-hint';
  hint.textContent = 'Hoặc paste link YouTube bất kỳ vào ô bên trái';
  wrap.appendChild(hint);

  root.appendChild(wrap);
}

export function mountDetail() {
  const root = document.getElementById('detail');
  const transcriptCtl = mountTranscript();
  const previewCtl = mountPreviewModal();
  const settingsCtl = mountSettingsModal();
  const promptSettingsCtl = mountPromptSettingsModal();

  // Per-job UI state lives outside the store so re-renders keep current tab.
  const ui = new Map(); // jobId -> { activeTab }

  // Signature of the last full render. SSE updates + tab clicks re-run
  // renderState, which would otherwise wipe root.innerHTML and rebuild every
  // bubble / transcription / iframe — yanking focus, scroll, and selection.
  // Hash the fields that actually drive the DOM and skip the wipe when
  // nothing changed. New actions (summarize, ask, suggest) explicitly
  // bump the job's summary/qaHistory/suggestedQuestions, so they're picked
  // up by the hash as expected.
  let lastRenderKey = '';

  // In-flight summarize call per job. The DOM button is wiped on every
  // re-render, so we keep the controller + state in the closure outside
  // renderState. Cancellation, timeout, and store.setSummarizing() driven
  // banner survive tab switches / job switches because the closure outlives
  // the DOM nodes.
  const inFlight = new Map(); // jobId -> AbortController

  // Re-entry guard + RAF coalesce. The previous code ran the async body
  // directly inside `store.subscribe`. Two emits close together would interleave
  // at the `await api.getJob(...)` yield and both render — causing duplicated
  // tab content + iframe. We:
  //   1. Coalesce emits within the same frame via requestAnimationFrame.
  //   2. Set `rendering = true` synchronously inside the RAF; bail if still set
  //      so a second frame can't start before the first finished.
  //   3. Expose teardown so callers can unmount cleanly (kills the listener +
  //      cancels any pending RAF).
  let rendering = false;
  let rafId = null;
  const renderJob = async (state) => {
    if (rendering) return;
    rendering = true;
    try {
      await renderState(state);
    } finally {
      rendering = false;
    }
  };
  const onSubscribe = (state) => {
    if (rafId !== null) cancelAnimationFrame(rafId);
    rafId = requestAnimationFrame(() => {
      rafId = null;
      renderJob(state);
    });
  };
  const unsub = store.subscribe(onSubscribe);

  // When the user saves the prompt settings modal, the active config
  // changes but the detail panel's job data hasn't (it's still the same
  // job). Re-render the current tab so the prompt label and (on next
  // summarize) the chosen prompt reflect the new config.
  const onPromptConfigChanged = () => onSubscribe(store.state);
  window.addEventListener('prompt-config-changed', onPromptConfigChanged);

  async function renderState(state) {
    const job = state.selectedId ? state.jobs.get(state.selectedId) : null;
    if (!job) {
      renderEmptyState(root);
      lastRenderKey = '';
      return;
    }

    // Lazily load full transcript if missing. Merge instead of replace, and
    // explicitly DROP the server's client-owned fields (summary, qaHistory,
    // suggestedQuestions, ...) from the merge so the IDB-enriched copy is
    // preserved. The server's `/api/jobs/:id` returns these as `null` because
    // they're now client-owned; without the filter, picking the only done job
    // on reload would wipe the locally cached summary back to empty.
    //
    // Fall back to IndexedDB for any client-owned fields that didn't make it
    // into the in-memory job (e.g. when `loadLocalCache` failed at startup
    // because of an IDB transaction race, blocked-by-another-tab error, or
    // a tab being opened in private mode where opening succeeds but reads
    // throw). Without this fallback the user reloads, sees the job in the
    // sidebar, clicks it, and "lost" the summary — even though the IDB
    // record is right there.
    const CLIENT_OWNED = ['summary', 'summaryModel', 'summaryPrompt', 'summarizedAt', 'summaryError', 'qaHistory', 'suggestedQuestions'];
    let fullJob = job;
    const needsServerSide = job.status === 'done' && !job.transcriptText;
    const needsClientSide = CLIENT_OWNED.some((k) => job[k] === undefined);
    if (needsServerSide || needsClientSide) {
      try {
        const fresh = needsServerSide ? await api.getJob(job.id) : null;
        const cleaned = fresh ? { ...fresh } : {};
        for (const k of CLIENT_OWNED) delete cleaned[k];
        // Always check IDB for client-owned fields — covers the case where
        // loadLocalCache failed at startup (race / blocked / private mode).
        let idbRecord = null;
        if (needsClientSide) {
          try {
            const idb = await import('../db.mjs');
            idbRecord = await idb.getJob(job.id);
          } catch {}
        }
        if (idbRecord) {
          for (const k of CLIENT_OWNED) {
            if (idbRecord[k] !== undefined && job[k] === undefined) {
              cleaned[k] = idbRecord[k];
            }
          }
        }
        if (Object.keys(cleaned).length) {
          fullJob = { ...job, ...cleaned };
          // Sync server-side + recovered-client-side fields into the store
          // so the next render doesn't re-fetch. LoadLocalCache already runs
          // at startup, so this is only a recovery path for failed start-ups.
          Object.assign(job, cleaned);
        }
      } catch {}
    }

    if (!ui.has(fullJob.id)) ui.set(fullJob.id, { activeTab: 'original' });
    const state2 = ui.get(fullJob.id);

    // Skip the wholesale DOM rebuild when nothing driving the render changed.
    // activeTab is part of the key so tab clicks still re-render. qaThread
    // has its own internal hash, so SSE updates that don't change job fields
    // become fully no-op. step is included so download-progress text refreshes
    // during the audio-fetch phase (the throttled step callback updates
    // ~once per 2s; without this, the detail's step text would go stale
    // whenever the throttled emit happens to land between progress changes).
    const renderKey = `${fullJob.id}|${fullJob.status}|${fullJob.progress || 0}|${fullJob.etaSeconds ?? 'null'}|${fullJob.step || ''}|${(fullJob.transcriptText || '').length}|${fullJob.transcriptPath || ''}|${fullJob.title || ''}|${fullJob.summary || ''}|${fullJob.summaryError || ''}|${state2.activeTab}|${state.summarizingJobId || 'null'}`;
    if (renderKey === lastRenderKey) return;
    lastRenderKey = renderKey;

    root.innerHTML = '';

    // Title + meta
    const titleRow = document.createElement('div');
    titleRow.className = 'detail__title-row';
    const h2 = document.createElement('h2');
    h2.className = 'detail__title';
    h2.textContent = fullJob.title || fullJob.url;
    titleRow.appendChild(h2);
    // Copy URL button. Only show when we have a URL (always for video jobs).
    if (fullJob.url) {
      const copyBtn = document.createElement('button');
      copyBtn.className = 'detail__copy-url';
      copyBtn.textContent = '📋 Copy link';
      copyBtn.title = 'Sao chép liên kết YouTube';
      copyBtn.addEventListener('click', async () => {
        try {
          await navigator.clipboard.writeText(fullJob.url);
          copyBtn.textContent = '✓ Đã copy';
          copyBtn.classList.add('detail__copy-url--done');
          setTimeout(() => {
            copyBtn.textContent = '📋 Copy link';
            copyBtn.classList.remove('detail__copy-url--done');
          }, 1500);
        } catch (err) {
          copyBtn.textContent = '✗ Lỗi';
          setTimeout(() => { copyBtn.textContent = '📋 Copy link'; }, 1500);
        }
      });
      titleRow.appendChild(copyBtn);
    }
    root.appendChild(titleRow);

    const progressBlock = renderProgress(fullJob);
    const meta = progressBlock || `<div class="detail__meta">Trạng thái: ${escapeHtml(fullJob.status)} · ${fullJob.progress || 0}%${fullJob.playlistName ? ` · ${escapeHtml(fullJob.playlistName)}` : ''}</div>`;
    root.insertAdjacentHTML('beforeend', meta);

    // Show a stable "Đang tóm tắt..." banner on every tab while a
    // summarize call is in flight for this job. Driven off the store so
    // it survives tab switches / re-renders.
    const summarizingSelf = state.summarizingJobId === fullJob.id;
    if (summarizingSelf) {
      const banner = document.createElement('div');
      banner.className = 'detail__banner detail__banner--summarizing';
      banner.innerHTML = `<img class="detail__banner-loader" src="/loading/cat-loader.gif" alt=""> Đang tóm tắt video này... (chuyển tab được, bản tóm tắt sẽ hiện khi xong)`;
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
      renderJobError(root, fullJob);
    } else if (fullJob.status === 'blocked') {
      renderJobBlocked(root, fullJob);
    } else {
      const p = document.createElement('p');
      p.className = 'detail__processing';
      p.innerHTML = '<img class="detail__processing-loader" src="/loading/cat-loader.gif" alt=""> Đang xử lý...';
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
      // Per-job lock: once a summary exists, keep using the prompt that
      // produced it. Otherwise use the user's current Settings (defaultPrompt
      // from the dropdown, or customPrompt from the textarea).
      const activePromptName = fullJob.summaryPrompt || cfg.defaultPrompt;

      const actions = document.createElement('div');
      actions.className = 'detail__actions';

      // Read-only badge: prompt choice lives in the dedicated prompt modal
      // (mounted via `promptSettingsCtl` in mountDetail). The link below
      // opens THAT modal — not the AI settings modal — so users land in
      // the right place.
      const promptLabel = document.createElement('span');
      promptLabel.className = 'detail__prompt-label';
      const isCustom = (cfg.customPrompt || '').trim().length > 0;
      promptLabel.innerHTML = `Prompt: <strong>${escapeHtml(isCustom ? '(custom từ prompt modal)' : activePromptName)}</strong>` +
        (fullJob.summary ? '' : ' · <a href="#" class="detail__prompt-edit">đổi trong Cấu hình prompt</a>');
      actions.appendChild(promptLabel);
      const editLink = promptLabel.querySelector('.detail__prompt-edit');
      if (editLink) {
        editLink.addEventListener('click', (e) => {
          e.preventDefault();
          promptSettingsCtl.open().catch(() => {});
        });
      }

      const sumBtn = document.createElement('button');
      sumBtn.className = 'btn btn--primary';
      sumBtn.textContent = fullJob.summary ? '↻ Tóm tắt lại' : '✨ Tóm tắt';
      if (tooShort && !fullJob.summary) sumBtn.disabled = true;
      sumBtn.addEventListener('click', () => doSummarize(sumBtn));
      actions.appendChild(sumBtn);

      if (fullJob.summary) {
        const previewBtn = document.createElement('button');
        previewBtn.className = 'btn';
        previewBtn.textContent = 'Preview';
        previewBtn.addEventListener('click', () => previewCtl.open(fullJob.summary, { format: 'markdown' }));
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
          // qaThread now persists suggested questions locally via store.saveSuggestedLocal
        });
      }

      async function doSummarize(btn) {
        if (!sc.getKey()) {
          // No API key — show 2-step guidance instead of a bare confirm.
          // Persona 10: users don't know what an "API key" is.
          const cfg = sc.getConfig();
          const preset = sc.PROVIDERS[cfg.provider] || sc.PROVIDERS.gemini;
          const goGetKey = confirm(
            'Bạn chưa có API key cho AI tóm tắt.\n\n' +
            'Bước 1: Lấy key miễn phí tại:\n' +
            preset.keyURL + '\n\n' +
            'Bước 2: Mở Settings để dán key.\n\n' +
            'Mở Settings ngay?'
          );
          if (goGetKey) {
            settingsCtl.open().catch(() => {});
          }
          return;
        }
        // Re-summarize: clear stale summary + qaHistory + suggestedQuestions
        // BEFORE the new call. Otherwise the user sees the old summary until
        // the new one lands, and old Q&A pairs stay attached to a summary
        // they no longer relate to. In-memory + IDB both get wiped so a
        // reload mid-summarize doesn't show ghost state.
        const isResummarize = Boolean(fullJob.summary);
        if (isResummarize) {
          await store.clearClientCache(fullJob.id);
          // Also drop the in-memory Q&A cache so the next mount of the
          // qaThread doesn't replay the old chat from this session's Map.
          clearQaThreadCache(fullJob.id);
          // Bump renderKey so the next renderState actually rebuilds the DOM
          // with the cleared fields (the user already sees the spinner; they
          // should not also see a stale summary).
          lastRenderKey = '';
        }

        // Prompt choice lives in Settings (defaultPrompt or customPrompt) —
        // sc.summarize() handles the customPrompt-vs-promptContent priority.
        const currentCfg = sc.getConfig();
        const isCustom = (currentCfg.customPrompt || '').trim().length > 0;
        const chosenPromptName = isCustom ? '__custom__' : currentCfg.defaultPrompt;

        // Banner state: drives the "Đang tóm tắt…" banner across tab switches.
        // Set BEFORE the await so a re-render mid-call shows the banner.
        store.setSummarizing(fullJob.id);
        const controller = new AbortController();
        inFlight.set(fullJob.id, controller);
        // 90s timeout — long enough for the slowest providers, short enough
        // that a hung connection doesn't trap the UI.
        const timer = setTimeout(() => controller.abort(new Error('timeout')), 90_000);
        btn.disabled = true;
        const orig = btn.textContent;
        btn.textContent = 'Đang tóm tắt...';
        btn.innerHTML = `<img src="/loading/cat-loader.gif" class="btn-loader" alt="">${btn.textContent}`;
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
          let promptContent = '';
          if (!isCustom) {
            const promptsList = await api.listPrompts();
            const promptEntry = promptsList.find(p => p.name === chosenPromptName);
            if (!promptEntry) throw new Error(`Không tìm thấy prompt: ${chosenPromptName}`);
            promptContent = promptEntry.content;
          }

          const { summary, model } = await sc.summarize({
            promptContent,
            transcript: transcript,
            signal: controller.signal,
          });

          // Persist summary locally (IDB). The server PATCH endpoint is a
          // stub for these fields — we don't await it.
          Object.assign(fullJob, {
            summary,
            summaryModel: model,
            summaryPrompt: chosenPromptName,
            summarizedAt: Date.now(),
          });
          ui.get(fullJob.id).activeTab = 'summary';
          store.saveSummaryLocal(fullJob.id, {
            summary,
            summaryModel: model,
            summaryPrompt: chosenPromptName,
            summarizedAt: fullJob.summarizedAt,
          });
          // Also poke the server stub so legacy logs show the write happened.
          api.patchJob(fullJob.id, {
            summary: '[local-only]',
            summaryModel: model,
            summaryPrompt: chosenPromptName,
            summarizedAt: fullJob.summarizedAt,
          }).catch(() => {});

          // Generate suggested questions in the background
          try {
            const qs = await sc.generateSuggestedQuestions({ summary });
            fullJob.suggestedQuestions = qs;
            store.saveSuggestedLocal(fullJob.id, qs);
            api.patchJob(fullJob.id, { suggestedQuestions: '[local-only]' }).catch(() => {});
          } catch (err) {
            console.warn('Suggested-questions generation failed:', err.message);
          }
        } catch (err) {
          const code = err.code || (err.body && err.body.code);
          if (code === 'NO_API_KEY') {
            if (confirm('Chưa có API key cho AI tóm tắt. Mở Settings để thêm ngay?')) {
              settingsCtl.open().catch(() => {});
            }
          } else if (err.status === 429 || err.status === 403) {
            alert('Provider đang chặn IP này. Đổi mạng hoặc dùng VPN.');
          } else if (err.status === 400 || err.status === 401) {
            // Bad / expired / revoked key. Surface the real provider message
            // so the user can act on it, and offer to reopen settings.
            const open = confirm(
              'API key bị provider từ chối:\n\n' +
              (err.message || 'Bad request') + '\n\n' +
              'Mở Settings để dán key khác?'
            );
            if (open) settingsCtl.open().catch(() => {});
          } else {
            alert('Lỗi tóm tắt: ' + err.message);
          }
          btn.disabled = false;
          btn.innerHTML = '';
          btn.textContent = orig;
        } finally {
          clearTimeout(timer);
          document.removeEventListener('visibilitychange', onVis);
          inFlight.delete(fullJob.id);
          store.setSummarizing(null);
        }
      }
    }
  }

  return {
    teardown() {
      unsub();
      window.removeEventListener('prompt-config-changed', onPromptConfigChanged);
      if (rafId !== null) cancelAnimationFrame(rafId);
    },
  };
}

function escapeHtml(str) {
  return String(str == null ? '' : str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

// Render a small row of phase chips: Tải xuống / Phiên âm / Hoàn thành.
// The active phase is highlighted. Helps the user understand WHICH step is
// running during long videos (where the progress bar alone is abstract).
function renderPhaseChips(job) {
  const progress = Math.max(0, Math.min(100, Number(job.progress || 0)));
  // Phase boundaries, matching the worker's _transition calls:
  //   0-30:  pre-fetch (expand + wait + fetchinit)
  //   30-60: download audio (yt-dlp)
  //   60-90: transcribe chunks (whisper)
  //   90-100: write file
  // We use 4 chips with simple labels.
  const phases = [
    { name: 'Tải audio', range: [0, 60] },
    { name: 'Phiên âm', range: [60, 90] },
    { name: 'Lưu file', range: [90, 100] },
  ];
  const chips = phases.map((p) => {
    const active = progress >= p.range[0] && progress < p.range[1];
    const done = progress >= p.range[1];
    const cls = done ? 'detail__phase detail__phase--done' :
      active ? 'detail__phase detail__phase--active' :
      'detail__phase';
    return `<span class="${cls}">${p.name}</span>`;
  }).join('<span class="detail__phase-sep">›</span>');
  return `<div class="detail__phases">${chips}</div>`;
}

function renderProgress(job) {
  // Returns inner HTML for the progress + ETA block when job is in-progress.
  // Returns null when status is terminal (done/error/blocked) — caller renders the appropriate terminal block instead.
  if (job.status === 'done') return null;
  if (job.status === 'error') return null;
  if (job.status === 'blocked') return null;
  const step = escapeHtml(job.step || 'Đang xử lý...');
  const progress = Math.max(0, Math.min(100, Number(job.progress || 0)));
  const eta = escapeHtml(formatEta(job.etaSeconds));
  // Spinner on the right side during the download + whisper phases. Hides
  // when the job is done / error / blocked (terminal states render their
  // own block).
  const showSpinner = !['done', 'error', 'blocked'].includes(job.status);
  // Inline cat-loader GIF — same asset used by the page overlay + button loader.
  const spinner = showSpinner ? '<img class="detail__progress-spinner" src="/loading/cat-loader.gif" alt="Đang xử lý">' : '';
  // Phase indicators: small chips showing which pipeline stage the job is in.
  // These are visual cues only — the underlying bar reflects actual progress.
  const phaseHtml = renderPhaseChips(job);
  const partial = job.transcriptText
    ? `<pre class="detail__partial-text">${escapeHtml(job.transcriptText)}</pre>`
    : `<div class="detail__partial-empty"><img class="detail__partial-empty-loader" src="/loading/cat-loader.gif" alt=""><div class="detail__partial-empty-text">Đang chờ dữ liệu...</div></div>`;
  // Progress is now shown via stage label + ETA + phase chips. The bar was
  // removed per feedback — the animated GIF + phase chips already convey
  // ongoing progress, and the bar competes for attention with the empty
  // state below.
  return `
    <div class="detail__progress">
      <div class="detail__progress-label"><span class="detail__progress-text">${step}</span>${spinner}</div>
      <div class="detail__progress-eta">${eta}</div>
      ${phaseHtml}
    </div>
    <div class="detail__partial">${partial}</div>
  `;
}

// Translate a raw server-side error string (typically the yt-dlp / whisper
// pipeline error) into user-facing Vietnamese advice. We DON'T mutate the
// original message — we show it in monospace so the user can copy-paste it
// when reporting bugs — but prepend a human-readable diagnosis with the
// most likely cause and the recommended action. Errors fall through to
// the raw message with no translation when nothing matches.
function explainError(rawMsg) {
  const msg = String(rawMsg || '');
  const lower = msg.toLowerCase();
  if (/No captions available|whisper produced no segments/i.test(msg)) {
    return {
      cause: 'Whisper không phiên âm được audio của video này.',
      advice: 'Có thể video không có audio rõ (nhạc thuần, slideshow) hoặc quá ngắn. Thử video khác cùng kênh.',
    };
  }
  if (/HTTP Error 403|unable to download video data/i.test(msg)) {
    return {
      cause: 'YouTube chặn IP server (403).',
      advice: 'Đợi 30s rồi bấm "🔁 Retry", hoặc đổi mạng / dùng VPN nếu vẫn lỗi.',
    };
  }
  if (/429|too many requests/i.test(lower)) {
    return {
      cause: 'YouTube rate-limit (429).',
      advice: 'Đợi 30s rồi bấm "🔁 Retry".',
    };
  }
  if (/private video|sign in if you/i.test(lower)) {
    return {
      cause: 'Video ở chế độ riêng tư.',
      advice: 'Job sẽ bị xóa tự động, không thể tóm tắt video private.',
    };
  }
  if (/sign in to confirm|bot/i.test(lower)) {
    return {
      cause: 'YouTube nghi IP là bot.',
      advice: 'Đổi mạng / dùng VPN, hoặc paste link video khác.',
    };
  }
  if (/unable to extract|truncated_id|incomplete youtube/i.test(lower)) {
    return {
      cause: 'URL không hợp lệ hoặc video đã bị xóa.',
      advice: 'Kiểm tra lại link YouTube — mở trong tab mới để xem có play được không.',
    };
  }
  if (/network|ENOTFOUND|ECONNREFUSED|ETIMEDOUT/i.test(lower)) {
    return {
      cause: 'Mất kết nối mạng tới YouTube.',
      advice: 'Kiểm tra mạng rồi bấm "🔁 Retry".',
    };
  }
  return null;
}

function renderJobError(root, fullJob) {
  const wrap = document.createElement('div');
  wrap.className = 'detail__error';

  const head = document.createElement('div');
  head.className = 'detail__error-head';
  head.textContent = `❌ Lỗi: ${fullJob.error || 'không rõ'}`;
  wrap.appendChild(head);

  const translation = explainError(fullJob.error);
  if (translation) {
    const cause = document.createElement('div');
    cause.className = 'detail__error-cause';
    cause.textContent = '🔍 ' + translation.cause;
    wrap.appendChild(cause);
    const advice = document.createElement('div');
    advice.className = 'detail__error-advice';
    advice.textContent = '💡 ' + translation.advice;
    wrap.appendChild(advice);
  }

  // Always offer retry — even for "private video" the user may have
  // un-listed the video between attempts.
  const retry = document.createElement('button');
  retry.className = 'btn detail__error-retry';
  retry.textContent = '🔁 Retry job này';
  retry.addEventListener('click', async () => {
    try {
      await withButtonLoading(retry, async () => {
        await api.retryJob(fullJob.id);
      }, { label: 'Đang xếp lại...' });
    } catch (err) {
      retry.textContent = '⚠ ' + (err.message || 'lỗi');
      retry.disabled = false;
    }
  });
  wrap.appendChild(retry);

  // Raw message in monospace so devs can copy-paste when bug-bashing.
  const raw = document.createElement('pre');
  raw.className = 'detail__error-raw';
  raw.textContent = fullJob.error || '(no detail)';
  wrap.appendChild(raw);

  root.appendChild(wrap);
}

function renderJobBlocked(root, fullJob) {
  const wrap = document.createElement('div');
  wrap.className = 'detail__blocked';
  const msg = document.createElement('div');
  msg.className = 'detail__meta';
  msg.textContent = '⏸ ' + (fullJob.error || 'YouTube đang chặn IP, đợi ~30s...');
  wrap.appendChild(msg);

  const retry = document.createElement('button');
  retry.className = 'btn';
  retry.textContent = '▶ Resume queue ngay';
  retry.addEventListener('click', async () => {
    try {
      await withButtonLoading(retry, async () => {
        await api.resumeAll();
      }, { label: 'Đang resume...' });
    } catch (err) {
      retry.textContent = '⚠ ' + (err.message || 'lỗi');
      retry.disabled = false;
    }
  });
  wrap.appendChild(retry);

  root.appendChild(wrap);
}
