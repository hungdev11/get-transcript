const TIMESTAMP_FOOTER = `## Timestamp rule
Every claim, bullet, or evidence quote MUST include a timestamp link
\`[mm:ss](t:N)\` (where N is seconds elapsed in the video) so the web
view can seek the player and the downloaded .md stays portable.`;

function withTimestampRule(promptText) {
  if (!promptText) return promptText;
  const hasMmSs = promptText.includes('[mm:ss]');
  const hasTColon = promptText.includes('(t:');
  if (hasMmSs || hasTColon) return promptText;
  return `${promptText.trim()}\n\n${TIMESTAMP_FOOTER}\n`;
}

module.exports = { withTimestampRule };
