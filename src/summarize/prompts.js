const fs = require('fs').promises;
const path = require('path');

const SHARED_RULES_FILE = '_shared-rules.md';

/**
 * Load all prompt templates from the prompts/ directory.
 * Each .md file becomes one prompt option.
 *
 * Convention: files in prompts/ whose name starts with `_` are NOT
 * selectable in the picker UI, but their content is concatenated into
 * every visible prompt to keep cross-prompt rules consistent. The
 * canonical file is `_shared-rules.md` (faithfulness, output language,
 * subjective marker, argument classification).
 *
 * If you add another underscore-prefixed reference file (e.g.
 * `_example-output.md`) it will also be skipped from the picker but
 * won't be auto-prepended — only `_shared-rules.md` is prepended.
 */
async function listPrompts(promptsDir) {
  let entries;
  try {
    entries = await fs.readdir(promptsDir);
  } catch (err) {
    if (err.code === 'ENOENT') return [];
    throw err;
  }

  // Load shared rules once. Missing file is OK (we just skip prepending);
  // other errors (e.g. permission) propagate so they surface immediately.
  let sharedRules = '';
  try {
    const sharedRaw = await fs.readFile(path.join(promptsDir, SHARED_RULES_FILE), 'utf8');
    sharedRules = stripHeaderDoc(sharedRaw);
  } catch (err) {
    if (err.code !== 'ENOENT') throw err;
  }

  const prompts = [];
  for (const name of entries) {
    if (!name.endsWith('.md')) continue;
    if (name.startsWith('_')) continue;
    const filePath = path.join(promptsDir, name);
    const content = await fs.readFile(filePath, 'utf8');
    // Strip the leading `# ===` block comment so the prompt body is clean
    const cleaned = stripHeaderDoc(content);
    // Shared rules go FIRST so individual prompts can override the
    // defaults where they need to (e.g. books.md reuses the same emoji
    // classification but doesn't need to redefine it).
    const fullContent = sharedRules ? `${sharedRules}\n\n---\n\n${cleaned}` : cleaned;
    prompts.push({
      name: name.replace(/\.md$/, ''),
      file: name,
      content: fullContent,
      // Keep the first 1-2 lines as a short description for the picker UI.
      // Use the cleaned (no shared rules) version so the description shows
      // what THIS prompt does, not the shared preamble.
      description: extractDescription(cleaned),
    });
  }
  return prompts;
}

async function loadPrompt(promptsDir, name) {
  const all = await listPrompts(promptsDir);
  const match = all.find(p => p.name === name);
  if (!match) throw new Error(`Không tìm thấy prompt: ${name}`);
  return match;
}

function stripHeaderDoc(text) {
  // Remove the leading # === block (if present)
  const lines = text.split('\n');
  let inBlock = false;
  const out = [];
  for (const line of lines) {
    if (line.startsWith('# ===')) {
      inBlock = !inBlock;
      continue;
    }
    if (inBlock) continue;
    out.push(line);
  }
  return out.join('\n').trim();
}

function extractDescription(text) {
  const firstPara = text.split(/\n\s*\n/)[0] || '';
  return firstPara
    .replace(/^#+\s*/, '')
    .replace(/\*+/g, '')
    .trim()
    .slice(0, 120);
}

module.exports = { listPrompts, loadPrompt, SHARED_RULES_FILE };
