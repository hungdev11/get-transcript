/**
 * Parser for summary `.txt` files.
 *
 * Why a separate module:
 *   I/O and parsing have different failure modes. The SummaryStore handles
 *   I/O (atomic writes, locks, .tmp cleanup). This module handles only the
 *   string → object transform. Splitting them lets us unit-test parsing
 *   without spinning up tmpdirs and lets us swap the on-disk format later
 *   without touching SummaryStore.
 *
 * Format:
 *   # get_transcript summary v1
 *   id: <nanoid>
 *   url: <youtube url>
 *   title: <title>
 *   createdAt: <iso8601>
 *   summarizedAt: <iso8601> | (empty if not yet summarized)
 *   model: <model name>
 *   prompt: <prompt name>
 *   schemaVersion: 1
 *   <blank line>
 *   ===== SUMMARY =====
 *   <markdown body, can be empty>
 *
 *   ===== QA =====
 *   [<iso8601>] user: <text>
 *   [<iso8601>] model: <text>
 *
 *   ===== SUGGESTED =====
 *   - <question>
 *   - <question>
 *
 * Parser tolerance:
 *   - Trailing whitespace, missing trailing newline, blank lines within
 *     sections are accepted.
 *   - Missing optional sections (SUGGESTED, QA) → empty array.
 *   - Missing header keys (model, prompt, summarizedAt) → null.
 *   - Unknown header keys → preserved in `extra` object (forward-compat).
 *   - The file MAY be truncated mid-section; we return whatever parsed
 *     cleanly (header + any complete sections).
 *
 * Returns null on a file that has no recognizable header banner at all.
 */

const SECTION_HEADER = /^# get_transcript summary v1\s*$/m;
const KEY_VALUE = /^([A-Za-z][A-Za-z0-9_-]*):\s*(.*)$/;
const SECTION_MARKER = /^=====\s+([A-Z][A-Z_]*)\s+=====\s*$/;
const QA_LINE = /^\[([^\]]+)\]\s+(user|model):\s?(.*)$/;
const SUGGESTED_LINE = /^\s*(?:-\s*)?(.+?)\s*$/;
// Lock to the canonical section names so a stray "===== FOO =====" doesn't
// silently swallow content into an unknown bucket.
const KNOWN_SECTIONS = new Set(['SUMMARY', 'QA', 'SUGGESTED']);

function parseSummaryFile(contents) {
  if (typeof contents !== 'string') return null;
  // Tolerate BOM and CRLF.
  const text = contents.replace(/^﻿/, '').replace(/\r\n/g, '\n');
  if (!SECTION_HEADER.test(text)) return null;

  // Split into header block (before first blank line) + the rest.
  const lines = text.split('\n');
  let headerEnd = -1;
  for (let i = 0; i < lines.length; i++) {
    if (lines[i].trim() === '') { headerEnd = i; break; }
  }
  if (headerEnd === -1) {
    // No blank line at all — only header, no sections.
    headerEnd = lines.length;
  }

  // Parse header.
  const header = {};
  const extra = {};
  const knownKeys = new Set(['id', 'url', 'title', 'createdAt', 'summarizedAt', 'model', 'prompt', 'schemaVersion']);
  for (let i = 1; i < headerEnd; i++) { // skip the banner line itself
    const m = lines[i].match(KEY_VALUE);
    if (!m) continue;
    const [, k, v] = m;
    if (knownKeys.has(k)) header[k] = v || null;
    else extra[k] = v;
  }

  // Parse sections.
  let currentSection = null;
  let summaryLines = [];
  let qaLines = [];
  let suggestedLines = [];
  for (let i = headerEnd + 1; i < lines.length; i++) {
    const line = lines[i];
    const marker = line.match(SECTION_MARKER);
    if (marker) {
      if (KNOWN_SECTIONS.has(marker[1])) currentSection = marker[1];
      else currentSection = null; // ignore unknown markers
      continue;
    }
    if (currentSection === 'SUMMARY') summaryLines.push(line);
    else if (currentSection === 'QA') qaLines.push(line);
    else if (currentSection === 'SUGGESTED') suggestedLines.push(line);
  }

  return {
    id: header.id || null,
    url: header.url || null,
    title: header.title || null,
    createdAt: header.createdAt || null,
    summarizedAt: header.summarizedAt || null,
    summaryModel: header.model || null,
    summaryPrompt: header.prompt || null,
    schemaVersion: header.schemaVersion ? Number(header.schemaVersion) : 1,
    extra,
    summary: stripTrailingBlank(summaryLines.join('\n')),
    qaHistory: parseQaLines(qaLines),
    suggestedQuestions: parseSuggestedLines(suggestedLines),
  };
}

function stripTrailingBlank(s) {
  // Trim a single trailing newline + any pure-whitespace lines so a file
  // that ends with "\n\n\n" doesn't show up as a summary full of blanks.
  return s.replace(/\n+$/, '');
}

function parseQaLines(lines) {
  const out = [];
  for (const raw of lines) {
    const line = raw.trim();
    if (!line) continue;
    const m = line.match(QA_LINE);
    if (!m) continue; // tolerate garbage lines by skipping
    out.push({
      ts: m[1],
      role: m[2],
      text: m[3].replace(/\\n/g, '\n'), // un-escape \n literals
    });
  }
  return out;
}

function parseSuggestedLines(lines) {
  const out = [];
  for (const raw of lines) {
    const m = raw.match(SUGGESTED_LINE);
    if (!m) continue;
    const text = m[1].trim();
    if (text) out.push(text);
  }
  return out;
}

/**
 * Serialise a record back into the canonical .txt format. Inverse of
 * parseSummaryFile (modulo `\n` escaping inside QA turns).
 */
function serialiseSummaryFile(record) {
  const lines = [];
  lines.push('# get_transcript summary v1');
  lines.push(`id: ${record.id || ''}`);
  lines.push(`url: ${record.url || ''}`);
  lines.push(`title: ${record.title || ''}`);
  lines.push(`createdAt: ${record.createdAt || ''}`);
  lines.push(`summarizedAt: ${record.summarizedAt || ''}`);
  lines.push(`model: ${record.summaryModel || ''}`);
  lines.push(`prompt: ${record.summaryPrompt || ''}`);
  lines.push(`schemaVersion: ${record.schemaVersion || 1}`);
  for (const [k, v] of Object.entries(record.extra || {})) {
    lines.push(`${k}: ${v}`);
  }
  lines.push('');

  // SUMMARY section
  lines.push('===== SUMMARY =====');
  lines.push(record.summary || '');
  lines.push('');

  // QA section
  lines.push('===== QA =====');
  for (const turn of record.qaHistory || []) {
    const text = (turn.text || '').replace(/\n/g, '\\n');
    lines.push(`[${turn.ts}] ${turn.role}: ${text}`);
  }
  lines.push('');

  // SUGGESTED section
  lines.push('===== SUGGESTED =====');
  for (const q of record.suggestedQuestions || []) {
    lines.push(`- ${q}`);
  }

  return lines.join('\n') + '\n';
}

module.exports = {
  parseSummaryFile,
  serialiseSummaryFile,
  // exposed for tests
  _internal: { SECTION_HEADER, SECTION_MARKER, KNOWN_SECTIONS },
};
