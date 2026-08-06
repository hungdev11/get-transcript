/**
 * Q&A thread component.
 *
 * Mounts under the Summary tab. Contract:
 *   mountQaThread(rootEl, { job, onQuestionsUpdated })
 *   - reads `job.suggestedQuestions` to render the suggestion row
 *   - calls `onQuestionsUpdated(questions)` when the suggestion list changes so
 *     the caller can persist it via PATCH /api/jobs/:id
 *   - chat thread is held in a module-level `qnaThreads` Map (per-jobId) so it
 *     survives re-renders triggered by tab switches / store updates.
 *
 * The chat history itself is persisted via PATCH { qaHistory } on submit so it
 * survives a page reload.
 */

import * as sc from '../summarize-client.mjs';
import { renderMarkdown } from './markdown.js';
import { api } from '../api.js';
import { store } from '../store.js';
import { withButtonLoading } from './loading.js';

// jobId -> array of {role: 'user'|'model', text, ts}
const qnaThreads = new Map();

// jobId -> array of 3 suggested questions (avoids re-fetching the LLM when the
// Summary tab is re-mounted repeatedly while the user toggles tabs).
const qnaSuggestions = new Map();

/**
 * Drop in-memory caches for a job. Used when re-summarizing so the next
 * mount of the Q&A thread restarts from the freshly cleared IDB state
 * instead of replaying the old chat from this session's Map.
 * Without this, clicking "Tóm tắt lại" wipes IDB but the chat bubbles
 * stay on screen because qnaThreads.set was called on the previous mount.
 */
export function clearQaThreadCache(jobId) {
  qnaThreads.delete(jobId);
  qnaSuggestions.delete(jobId);
}

export function mountQaThread(rootEl, { job, onQuestionsUpdated } = {}) {
  rootEl.innerHTML = '';
  rootEl.className = 'detail__qa';

  const transcript = job.transcriptText || '';
  const summary = job.summary || '';

  // ----- Suggestion row -----------------------------------------------------
  const sugWrap = document.createElement('div');
  sugWrap.className = 'qa__suggestions';
  rootEl.appendChild(sugWrap);

  const renderSuggestions = (questions) => {
    sugWrap.innerHTML = '';
    if (!questions || !questions.length) return;
    const label = document.createElement('div');
    label.className = 'qa__label';
    label.textContent = '💡 Câu hỏi gợi ý:';
    sugWrap.appendChild(label);
    const row = document.createElement('div');
    row.className = 'qa__suggestion-row';
    for (const q of questions) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'qa__suggestion';
      b.textContent = q;
      b.addEventListener('click', () => {
        askInput.value = q;
        askInput.focus();
      });
      row.appendChild(b);
    }
    sugWrap.appendChild(row);
  };

  const renderRegenerateBtn = () => {
    // Remove existing regenerate btn if any (so we don't stack duplicates)
    const old = sugWrap.querySelector('.qa__regen');
    if (old) old.remove();
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'qa__regen';
    btn.textContent = '↻ Gợi ý câu hỏi khác';
    btn.addEventListener('click', async () => {
      await withButtonLoading(btn, async () => {
        try {
          const qs = await sc.generateSuggestedQuestions({ summary });
          qnaSuggestions.set(job.id, qs);
          // Persist to the server (source of truth). Store awaits
          // api.patchJob and throws on error.
          await store.saveSuggestedLocal(job.id, qs);
          job.suggestedQuestions = qs;
          renderSuggestions(qs);
          if (onQuestionsUpdated) onQuestionsUpdated(qs);
          // re-mount btn so it's a fresh element (text restored)
          renderRegenerateBtn();
        } catch (err) {
          alert('Không tạo được gợi ý: ' + err.message);
        }
      }, { label: 'Đang tạo gợi ý...', keepText: false });
    });
    sugWrap.appendChild(btn);
  };

  // Pull from server (job) -> module cache -> lazy-generate
  const initialQs = Array.isArray(job.suggestedQuestions) && job.suggestedQuestions.length
    ? job.suggestedQuestions
    : (qnaSuggestions.get(job.id) || []);
  renderSuggestions(initialQs);
  renderRegenerateBtn();

  // ----- Chat thread --------------------------------------------------------
  const thread = document.createElement('div');
  thread.className = 'qa__thread';
  rootEl.appendChild(thread);

  const stored = qnaThreads.get(job.id) || (Array.isArray(job.qaHistory) ? job.qaHistory : []);
  qnaThreads.set(job.id, stored);

  // Hash of the history we last rendered. SSE updates + tab switches re-run
  // mountQaThread — without this guard, innerHTML wipes + re-renders every
  // time, flickering the bubbles and stealing scroll position. Hashing skips
  // the no-op re-render so the DOM stays put.
  let lastRenderedHash = '';
  const hashItems = (items) => items.map((i) => `${i.role}:${i.text.length}`).join('|');

  const renderThread = () => {
    const items = qnaThreads.get(job.id) || [];
    const newHash = hashItems(items);
    if (newHash === lastRenderedHash) return; // no-op re-render, skip
    lastRenderedHash = newHash;
    // Smart scroll: only auto-scroll to bottom if the user is already near
    // the bottom (they were reading the latest answer) or if the count grew
    // (a new bubble just arrived). If the user scrolled up to read history,
    // leave them there — yanking them back to the bottom on every SSE
    // re-render is infuriating.
    const wasAtBottom = thread.scrollHeight - thread.scrollTop - thread.clientHeight < 80;
    const prevCount = thread.children.length;
    thread.innerHTML = '';
    if (!items.length) {
      const empty = document.createElement('div');
      empty.className = 'qa__empty';
      empty.textContent = 'Chưa có câu hỏi nào. Hỏi AI về nội dung video ở dưới.';
      thread.appendChild(empty);
      return;
    }
    for (const item of items) {
      const bubble = document.createElement('div');
      const refused = item.role === 'model' && sc.isRefusal(item.text || '');
      bubble.className = `qa__bubble qa__bubble--${item.role}` +
        (refused ? ' qa__bubble--refused' : '');
      const head = document.createElement('div');
      head.className = 'qa__bubble-head';
      head.textContent = item.role === 'user' ? '❓ Bạn' : `🤖 ${(sc.PROVIDERS[sc.getConfig().provider] || sc.PROVIDERS.gemini).label.split(' ')[0]}`;
      if (refused) {
        const tag = document.createElement('span');
        tag.className = 'qa__bubble-tag';
        tag.textContent = '🚫 Không liên quan';
        head.appendChild(tag);
      }
      const body = document.createElement('div');
      body.className = 'qa__bubble-body';
      // Refusal body is plain text (no markdown) so the user sees the
      // canonical refusal sentence unaltered. Normal answers use markdown.
      if (refused) {
        body.textContent = item.text || '';
      } else {
        body.innerHTML = renderMarkdown(item.text || '');
      }
      bubble.appendChild(head);
      bubble.appendChild(body);
      thread.appendChild(bubble);
    }
    // Restore scroll position. Two cases:
    //   a) New bubble arrived (count grew) → snap to bottom.
    //   b) Re-render for an unrelated reason (SSE update) → keep the user's
    //      place. Only nudge if they were already near the bottom.
    const grew = items.length > prevCount;
    if (grew || wasAtBottom) {
      thread.scrollTop = thread.scrollHeight;
    } else if (prevCount === 0) {
      // First render after mount — start at the bottom so the latest
      // answer is visible.
      thread.scrollTop = thread.scrollHeight;
    }
  };
  renderThread();

  // ----- Ask box ------------------------------------------------------------
  const form = document.createElement('form');
  form.className = 'qa__form';
  rootEl.appendChild(form);

  const askInput = document.createElement('textarea');
  askInput.className = 'qa__input';
  askInput.rows = 2;
  askInput.placeholder = 'Hỏi thêm về video này... (Enter để gửi, Shift+Enter để xuống dòng)';
  form.appendChild(askInput);

  // Enter submits the question (most chat UX users expect). Shift+Enter
  // inserts a newline so multi-line questions still work. The form's submit
  // handler is the single source of truth for sending.
  askInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
      e.preventDefault();
      form.requestSubmit();
    }
  });

  const submitBtn = document.createElement('button');
  submitBtn.type = 'submit';
  submitBtn.className = 'btn btn--primary';
  submitBtn.textContent = 'Hỏi';
  form.appendChild(submitBtn);

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const question = askInput.value.trim();
    if (!question) return;
    if (!summary) {
      alert('Cần tóm tắt video trước khi hỏi.');
      return;
    }
    submitBtn.disabled = true;
    submitBtn.innerHTML = `<img src="/loading/cat-loader.gif" class="btn-loader" alt="">Đang hỏi...`;
    const history = qnaThreads.get(job.id) || [];
    try {
      const { answer, history: newHistory } = await sc.askQuestion({
        transcript,
        summary,
        question,
        history,
      });
      qnaThreads.set(job.id, newHistory);
      askInput.value = '';
      job.qaHistory = newHistory;
      renderThread();
      // Persist chat history to the server (source of truth). Store awaits
      // api.patchJob and throws on error.
      await store.saveQaLocal(job.id, newHistory);
    } catch (err) {
      const code = err.code || (err.body && err.body.code);
      if (code === 'NO_API_KEY') {
        alert('Chưa có API key. Mở Settings để thêm.');
      } else if (err.status === 429 || err.status === 403) {
        alert('Provider đang chặn IP này. Đổi mạng hoặc dùng VPN.');
      } else {
        alert('Lỗi hỏi: ' + err.message);
      }
    } finally {
      submitBtn.disabled = false;
      submitBtn.innerHTML = '';
      submitBtn.textContent = 'Hỏi';
    }
  });
}
