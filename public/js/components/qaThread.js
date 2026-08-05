/**
 * Q&A thread component — STUB.
 *
 * Task 11 replaces this with the real implementation (suggested-questions row,
 * chat thread backed by a module-level `qnaThreads` Map, and the "Hỏi thêm"
 * textarea wired to `sc.askQuestion`). For now it only reserves the mount point
 * so the summary tab can render without an import error.
 *
 * Contract Task 11 must honour:
 *   mountQaThread(rootEl, { job, onQuestionsUpdated })
 *   - reads `job.suggestedQuestions` to render the suggestion row
 *   - calls `onQuestionsUpdated(questions)` when the list changes so the
 *     caller can persist it via PATCH /api/jobs/:id
 */
export function mountQaThread(rootEl, { job, onQuestionsUpdated } = {}) {
  rootEl.innerHTML = '';
  const stub = document.createElement('div');
  stub.className = 'qa__stub';
  stub.textContent = 'Q&A thread (Task 11 will replace)';
  rootEl.appendChild(stub);
}
