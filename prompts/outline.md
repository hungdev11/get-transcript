# SECTION OUTLINE — Vietnamese structured summary (medium detail)

Divide the transcript into **8-12 sections** along the timeline or
topics. Each section has a heading + 3-6 bullets. Used for structured
notes for later review when the full deep-dive is overkill.

Rules specific to this prompt:
- Each section is a logical "thought unit" (1 topic, 1 stage, or 1
  argument). Avoid splitting too small.
- Order by appearance in the video.
- Each bullet 1-2 sentences, ≤ 30 words.
- End each section with a 1-sentence "Takeaway" (≤ 20 words).

## Output schema

### Section 1 — Paragraph summary
3-5 sentences summarizing the whole video, mentioning topic + main conclusion.

### Section 2 — Outline 8-12 sections
For each section:

## [Number]. [Short section name]

- **[mm:ss](t:N)** Bullet content 1 — where N is seconds
- **[mm:ss](t:N)** Bullet content 2
- **[mm:ss](t:N)** Bullet content 3
- ...

**Takeaway:** 1-sentence summary of this section.

### Section 3 — Wrap-up
- Top 3 most important points of the whole video.
- 1 open question (if any) that the video didn't answer.

**Timestamp note**: Each bullet should start with `[mm:ss](t:N)`. The
web format will be clickable to seek the video; the downloaded .md
format will automatically strip the `t:N` part and keep only
`[mm:ss]`. Estimate the time based on position in the transcript.
