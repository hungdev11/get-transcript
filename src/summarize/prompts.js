const fs = require('fs').promises;
const path = require('path');

/**
 * Load all prompt templates from the prompts/ directory.
 * Each .md file becomes one prompt option.
 *
 * Convention: files in prompts/ whose name starts with `_` or contains "template"
 * are skipped (kept around for reference but not selectable).
 */
async function listPrompts(promptsDir) {
  let entries;
  try {
    entries = await fs.readdir(promptsDir);
  } catch (err) {
    if (err.code === 'ENOENT') return [];
    throw err;
  }
  const prompts = [];
  for (const name of entries) {
    if (!name.endsWith('.md')) continue;
    if (name.startsWith('_')) continue;
    const filePath = path.join(promptsDir, name);
    const content = await fs.readFile(filePath, 'utf8');
    // Strip the leading `# ===` block comment so the prompt body is clean
    const cleaned = stripHeaderDoc(content);
    prompts.push({
      name: name.replace(/\.md$/, ''),
      file: name,
      content: cleaned,
      // Keep the first 1-2 lines as a short description for the picker UI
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

module.exports = { listPrompts, loadPrompt };
