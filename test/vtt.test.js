const { parseVtt } = require('../src/yt/fetchTranscript');

describe('parseVtt', () => {
  test('parses simple WebVTT with one cue', () => {
    const vtt = `WEBVTT

00:00:01.000 --> 00:00:04.000
Hello world.
`;
    const { segments, text } = parseVtt(vtt);
    expect(segments).toHaveLength(1);
    expect(segments[0].start).toBe(1);
    expect(segments[0].duration).toBe(3);
    expect(segments[0].text).toBe('Hello world.');
    expect(text).toBe('Hello world.');
  });

  test('parses HH:MM:SS.mmm and MM:SS.mmm formats', () => {
    const vtt = `WEBVTT

00:00:01.500 --> 00:00:02.500
First

00:12.500 --> 00:14.000
Second
`;
    const { segments } = parseVtt(vtt);
    expect(segments).toHaveLength(2);
    expect(segments[0].start).toBe(1.5);
    expect(segments[1].start).toBe(12.5);
  });

  test('strips HTML and karaoke timing tags', () => {
    const vtt = `WEBVTT

00:00:01.000 --> 00:00:04.000
We're<00:00:01.500><c> no</c><00:00:02.000><c> strangers</c> to
love
`;
    const { segments } = parseVtt(vtt);
    expect(segments[0].text).toBe("We're no strangers to love");
  });

  test('collapses overlapping karaoke cues into the longest one', () => {
    const vtt = `WEBVTT

00:00:00.000 --> 00:00:02.000
We're

00:00:00.500 --> 00:00:02.000
We're no

00:00:01.000 --> 00:00:02.000
We're no strangers
`;
    const { segments } = parseVtt(vtt);
    expect(segments).toHaveLength(1);
    expect(segments[0].text).toBe("We're no strangers");
  });

  test('handles &amp; &lt; &gt; entities', () => {
    const vtt = `WEBVTT

00:00:00.000 --> 00:00:02.000
Tom &amp; Jerry &lt;3
`;
    const { segments, text } = parseVtt(vtt);
    expect(segments[0].text).toBe('Tom & Jerry <3');
    expect(text).toBe('Tom & Jerry <3');
  });

  test('returns empty for VTT with no cues', () => {
    const vtt = `WEBVTT

`;
    const { segments, text } = parseVtt(vtt);
    expect(segments).toHaveLength(0);
    expect(text).toBe('');
  });
});
