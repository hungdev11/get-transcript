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

// jobId -> array of {role: 'user'|'model', text, ts}
const qnaThreads = new Map();

// jobId -> array of 3 suggested questions (avoids re-fetching the LLM when the
// Summary tab is re-mounted repeatedly while the user toggles tabs).
const qnaSuggestions = new Map();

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
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'qa__regen';
    btn.textContent = '↻ Gợi ý câu hỏi khác';
    btn.addEventListener('click', async () => {
      btn.disabled = true;
      btn.textContent = 'Đang tạo gợi ý...';
      try {
        const qs = await sc.generateSuggestedQuestions(transcript);
        qnaSuggestions.set(job.id, qs);
        renderSuggestions(qs);
        if (onQuestionsUpdated) onQuestionsUpdated(qs);
        renderRegenerateBtn();
      } catch (err) {
        alert('Không tạo được gợi ý: ' + err.message);
        btn.disabled = false;
        btn.textContent = '↻ Gợi ý câu hỏi khác';
      }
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

  const renderThread = () => {
    thread.innerHTML = '';
    const items = qnaThreads.get(job.id) || [];
    if (!items.length) {
      const empty = document.createElement('div');
      empty.className = 'qa__empty';
      empty.textContent = 'Chưa có câu hỏi nào. Hỏi AI về nội dung video ở dưới.';
      thread.appendChild(empty);
      return;
    }
    for (const item of items) {
      const bubble = document.createElement('div');
      bubble.className = `qa__bubble qa__bubble--${item.role}`;
      const head = document.createElement('div');
      head.className = 'qa__bubble-head';
      head.textContent = item.role === 'user' ? '❓ Bạn' : `🤖 ${(sc.PROVIDERS[sc.getConfig().provider] || sc.PROVIDERS.gemini).label.split(' ')[0]}`;
      const body = document.createElement('div');
      body.className = 'qa__bubble-body';
      body.innerHTML = renderMarkdown(item.text || '');
      bubble.appendChild(head);
      bubble.appendChild(body);
      thread.appendChild(bubble);
    }
    thread.scrollTop = thread.scrollHeight;
  };
  renderThread();

  // ----- Ask box ------------------------------------------------------------
  const form = document.createElement('form');
  form.className = 'qa__form';
  rootEl.appendChild(form);

  const askInput = document.createElement('textarea');
  askInput.className = 'qa__input';
  askInput.rows = 2;
  askInput.placeholder = 'Hỏi thêm về video này...';
  form.appendChild(askInput);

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
    submitBtn.textContent = 'Đang hỏi...';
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
      renderThread();
      // Persist chat history to server in the background so it survives reload.
      api.patchJob(job.id, { qaHistory: newHistory }).catch((err) => {
        console.warn('Persist qaHistory failed:', err.message);
      });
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
      submitBtn.textContent = 'Hỏi';
    }
  });
}
