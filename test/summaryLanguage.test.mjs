import { jest, describe, test, expect, beforeEach } from '@jest/globals';
import { readFileSync } from 'fs';

const apiSrc = readFileSync('src/api/routes.js', 'utf8');
const sidebarSrc = readFileSync('public/js/components/sidebar.js', 'utf8');
const indexHtml = readFileSync('public/index.html', 'utf8');
const mainSrc = readFileSync('public/js/main.js', 'utf8');

describe('summary language wiring', () => {
  test('backend POST /api/jobs defaults languages to ["vi"] when omitted', () => {
    // routes.js:46 should be `['vi']`, not `['en']`
    expect(apiSrc).toMatch(/languages[^[]*\[['"]vi['"]\]/);
  });

  test('index.html has a summaryLanguage select in #input-form', () => {
    expect(indexHtml).toMatch(/select[^>]*name=["']summaryLanguage["']/);
  });

  test('select options include vi and en', () => {
    // Find the select block and check for both options
    const selectMatch = indexHtml.match(/<select[^>]*name=["']summaryLanguage["'][^>]*>([\s\S]*?)<\/select>/);
    expect(selectMatch).toBeTruthy();
    const inner = selectMatch[1];
    expect(inner).toMatch(/value=["']vi["']/);
    expect(inner).toMatch(/value=["']en["']/);
  });

  test('sidebar.js reads summaryLanguage dropdown and passes to api.submitJob', () => {
    // Should now pass [lang] as second arg
    expect(sidebarSrc).toMatch(/api\.submitJob\([^)]*summaryLanguage[^)]*\)/);
  });

  test('main.js persists summaryLanguage in localStorage', () => {
    // Should read from localStorage and write on change
    expect(mainSrc).toMatch(/app\.summaryLanguage/);
  });
});
