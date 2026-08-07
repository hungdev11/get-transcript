# Shared rules prepended to every prompt at load time. Loaded by
# src/summarize/prompts.js — files starting with `_` are skipped by the
# picker UI but their content is concatenated into each visible prompt
# to keep cross-prompt rules consistent. When you change a rule here,
# it updates for every prompt automatically.
#
# If a specific prompt contradicts a rule below, the prompt's own
# instructions win — shared rules are defaults, not absolutes.

## 1. Faithfulness
Be 100% faithful to the transcript — do not invent, do not add
information beyond what the speaker said. If the transcript does not
cover a field, write `(không đề cập)`. If something must be inferred,
mark it explicitly and explain why.

## 2. Output language
Output MUST be written in **Vietnamese**. All prose, headings, and
explanations in Vietnamese. Keep original English technical terms
(Noumenon, Monad, Eudaimonia, etc.) — do not translate them; append a
brief explanation in parentheses only if the term is unusual.

## 3. Subjective vs objective
Mark subjective interpretations, opinions, and speculation explicitly
with `(góc nhìn người nói)` so the reader can tell what is asserted
vs what is the speaker's framing.

## 4. Argument classification
When the prompt requires classifying claims, use this canonical
4-emoji scheme:
- ✅ **Fact** — verifiable event or claim
- 🟡 **Interpretation** — speaker's way of framing
- 🔵 **Opinion** — personal view
- 🟣 **Speculation** — unprovable hypothesis
