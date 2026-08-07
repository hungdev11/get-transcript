// Tests for src/summarize/prompts.js — the loader that picks user-facing
// prompts from prompts/ and prepends _shared-rules.md content.
//
// We use a tmp directory fixture so each test gets isolated files and
// doesn't depend on the real prompts/ contents drifting. That lets us
// also exercise edge cases (missing shared rules, multiple _ files,
// malformed content) that would be hard to stage against the real dir.

const fs = require('fs');
const os = require('os');
const path = require('path');
const { listPrompts, loadPrompt, SHARED_RULES_FILE } = require('../src/summarize/prompts');

function makeTmpDir(files) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'prompts-test-'));
  for (const [name, content] of Object.entries(files)) {
    fs.writeFileSync(path.join(dir, name), content);
  }
  return dir;
}

describe('listPrompts', () => {
  test('returns one entry per non-underscore .md file', async () => {
    const dir = makeTmpDir({
      'a.md': '# Title A\n\nbody',
      'b.md': '# Title B\n\nbody',
    });
    const prompts = await listPrompts(dir);
    expect(prompts).toHaveLength(2);
    expect(prompts.map(p => p.name).sort()).toEqual(['a', 'b']);
  });

  test('skips files starting with _ (picker UI hides them)', async () => {
    const dir = makeTmpDir({
      [SHARED_RULES_FILE]: '# Shared\n',
      'a.md': '# A\n',
      '_draft.md': '# Draft\n',
      '_example-output.md': '# Example\n',
    });
    const prompts = await listPrompts(dir);
    // _shared-rules is consumed for concatenation; _draft / _example-output
    // are reference files the user kept around — never selectable.
    expect(prompts.map(p => p.name)).toEqual(['a']);
  });

  test('skips non-md files', async () => {
    const dir = makeTmpDir({
      'a.md': '# A\n',
      'notes.txt': 'should be ignored',
      'README': 'should be ignored',
    });
    const prompts = await listPrompts(dir);
    expect(prompts).toHaveLength(1);
  });

  test('returns empty array when directory does not exist', async () => {
    const dir = path.join(os.tmpdir(), 'definitely-not-a-real-dir-' + Date.now());
    const prompts = await listPrompts(dir);
    expect(prompts).toEqual([]);
  });

  test('prepends _shared-rules.md content to every prompt', async () => {
    const shared = `# Shared rules\n\nDo this. Do that.`;
    const dir = makeTmpDir({
      [SHARED_RULES_FILE]: shared,
      'a.md': '# Prompt A\n\nbody A',
      'b.md': '# Prompt B\n\nbody B',
    });
    const prompts = await listPrompts(dir);
    for (const p of prompts) {
      expect(p.content).toMatch(/^# Shared rules/);
      expect(p.content).toContain('Do this. Do that.');
    }
    // Each prompt's own content is preserved alongside the shared preamble.
    expect(prompts[0].content).toContain('# Prompt A');
    expect(prompts[0].content).toContain('body A');
    expect(prompts[1].content).toContain('# Prompt B');
    expect(prompts[1].content).toContain('body B');
    // Shared rules come FIRST so individual prompts can override defaults.
    expect(prompts[0].content.indexOf('Shared rules')).toBeLessThan(
      prompts[0].content.indexOf('Prompt A')
    );
  });

  test('keeps working when _shared-rules.md is absent (just skip prepending)', async () => {
    const dir = makeTmpDir({
      'a.md': '# Prompt A\n\nbody',
    });
    const prompts = await listPrompts(dir);
    expect(prompts).toHaveLength(1);
    expect(prompts[0].content).toBe('# Prompt A\n\nbody');
  });

  test('description comes from the prompt body, not the shared preamble', async () => {
    // The picker UI shows the description as a hint. If we used the full
    // content (with shared rules prepended) every prompt's description
    // would start with "# Shared rules" — useless. Use the cleaned body.
    const dir = makeTmpDir({
      [SHARED_RULES_FILE]: '# Shared\n\nLong shared preamble that should NOT leak into descriptions.',
      'a.md': '# Prompt A specific role\n\nbody',
    });
    const prompts = await listPrompts(dir);
    expect(prompts[0].description).toContain('Prompt A specific role');
    expect(prompts[0].description).not.toContain('Shared');
  });

  test('strips leading # === block comment (legacy decoration)', async () => {
    const dir = makeTmpDir({
      'a.md': `# ============================================================
# PROMPT A — version 1.0
# Description: legacy header comment
# ============================================================

## Role
real prompt content here`,
    });
    const prompts = await listPrompts(dir);
    const content = prompts[0].content;
    expect(content).not.toContain('version 1.0');
    expect(content).not.toContain('# ============================================================');
    expect(content).toContain('real prompt content here');
  });
});

describe('loadPrompt', () => {
  test('returns the matching prompt by name', async () => {
    const dir = makeTmpDir({
      'alpha.md': '# Alpha\n',
      'beta.md': '# Beta\n',
    });
    const p = await loadPrompt(dir, 'beta');
    expect(p.name).toBe('beta');
    expect(p.content).toContain('# Beta');
  });

  test('throws with a helpful message when name not found', async () => {
    const dir = makeTmpDir({ 'alpha.md': '# Alpha\n' });
    await expect(loadPrompt(dir, 'nope')).rejects.toThrow(/Không tìm thấy prompt: nope/);
  });
});

// Lock the contracts of the actual shipped prompts/ directory. Earlier the
// 5 prompt files each duplicated the same 4 rules in slightly different
// words (faithfulness, Vietnamese output, English terms, subjective
// marker) — drift over time produced inconsistent output. We now load
// them through listPrompts (which prepends _shared-rules.md) and assert
// the canonical markers appear in every prompt's content. If someone
// adds a new prompt without inheriting the shared rules, the test fails.
describe('shipped prompts/ — content contracts', () => {
  const SHIPPED_DIR = path.join(__dirname, '..', 'prompts');

  let prompts;
  beforeAll(async () => {
    prompts = await listPrompts(SHIPPED_DIR);
  });

  test('ships exactly 5 user-facing prompts', () => {
    const names = prompts.map(p => p.name).sort();
    expect(names).toEqual(['1-paragraph', 'books', 'deep-dive', 'key-points', 'outline']);
  });

  test('every prompt carries the canonical shared-rules preamble', () => {
    for (const p of prompts) {
      expect(p.content).toMatch(/^# Shared rules/m);
      expect(p.content).toContain('100% faithful');
      expect(p.content).toContain('Vietnamese');
      expect(p.content).toContain('góc nhìn người nói');
    }
  });

  test('every prompt body declares the missing-data marker (không đề cập)', () => {
    // The shared preamble alone isn't enough — some prompts may not surface
    // structured fields, so the marker should still appear (either via the
    // shared rule's example or via the prompt's own example text).
    for (const p of prompts) {
      expect(p.content).toMatch(/không đề cập|không.*đề cập/i);
    }
  });

  test('1-paragraph prompt is short (no structured schema sections)', () => {
    const p = prompts.find(x => x.name === '1-paragraph');
    // Body (excluding shared rules) should not have "Section 1 / Section 2 / ..."
    // schema markers — that would turn it into a structured prompt instead of
    // a single-paragraph quick TLDR.
    const body = p.content.split('\n---\n')[1] || p.content;
    expect(body).not.toMatch(/^### Section \d/m);
  });
});
