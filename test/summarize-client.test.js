const { withTimestampRule } = require('../public/js/summarize-client');

describe('withTimestampRule', () => {
  test('appends footer when prompt has no timestamp mention', () => {
    const out = withTimestampRule('Summarize the following transcript in 3 bullets.');
    expect(out).toContain('## Timestamp rule');
    expect(out).toContain('[mm:ss](t:N)');
    expect(out.startsWith('Summarize the following transcript')).toBe(true);
  });

  test('returns input unchanged when prompt already mentions [mm:ss]', () => {
    const input = 'Use [mm:ss](t:N) timestamps on every claim.';
    expect(withTimestampRule(input)).toBe(input);
  });

  test('returns input unchanged when prompt already mentions (t:', () => {
    const input = 'Every bullet must end with (t:123).';
    expect(withTimestampRule(input)).toBe(input);
  });

  test('is idempotent — appending twice still yields a single rule section', () => {
    const once = withTimestampRule('plain');
    const twice = withTimestampRule(once);
    const matches = twice.match(/## Timestamp rule/g) || [];
    expect(matches.length).toBe(1);
  });
});
