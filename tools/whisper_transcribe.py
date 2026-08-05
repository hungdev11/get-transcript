#!/usr/bin/env python3
"""Whisper transcription wrapper for the Node server.

Mirrors the pipeline in yt_transcript_whisper.py: load audio, transcribe,
emit JSON {segments, text} to stdout. Node translates this into the same
{segments, text} contract that fetchTranscript used to return from youtubei.

Usage:
    python3 tools/whisper_transcribe.py <video_id> <language> <audio_path> [<model>] [<compute_type>] [--start-sec <float>] [--end-sec <float>]

    video_id       YouTube video id (used for logging only)
    language       BCP-47 code (e.g. 'en', 'vi') or 'auto' for detect
    audio_path     path to the downloaded audio file (m4a/webm/...)
    model          whisper model name (default: env WHISPER_MODEL or 'base')
    compute_type   'int8' | 'float16' | 'float32' (default: env WHISPER_COMPUTE_TYPE or 'int8')
    --start-sec    clip start (seconds, absolute in audio). Pass --end-sec too.
    --end-sec      clip end (seconds, absolute in audio). Pass --start-sec too.

Output (single JSON line on stdout):
    {"segments": [{"start": float, "end": float, "text": str}, ...], "text": str}

When --start-sec and --end-sec are both set, segments are restricted to that
window via faster_whisper's `clip_timestamps`. Returned `start`/`end` values
remain absolute (relative to the audio file's start, not the clip start).
"""

import json
import os
import sys


def main() -> int:
    if len(sys.argv) < 4:
        print("Usage: whisper_transcribe.py <video_id> <language> <audio_path> [<model>] [<compute_type>] [--start-sec <float>] [--end-sec <float>]", file=sys.stderr)
        return 2

    video_id = sys.argv[1]
    language = sys.argv[2]
    audio_path = sys.argv[3]

    # Positional model + compute_type may appear before --start-sec/--end-sec
    positional = []
    start_sec = None
    end_sec = None
    i = 4
    while i < len(sys.argv):
        arg = sys.argv[i]
        if arg == "--start-sec":
            if i + 1 >= len(sys.argv):
                print("--start-sec requires a value", file=sys.stderr)
                return 2
            try:
                start_sec = float(sys.argv[i + 1])
            except ValueError:
                print(f"--start-sec must be a number, got {sys.argv[i + 1]!r}", file=sys.stderr)
                return 2
            i += 2
            continue
        if arg == "--end-sec":
            if i + 1 >= len(sys.argv):
                print("--end-sec requires a value", file=sys.stderr)
                return 2
            try:
                end_sec = float(sys.argv[i + 1])
            except ValueError:
                print(f"--end-sec must be a number, got {sys.argv[i + 1]!r}", file=sys.stderr)
                return 2
            i += 2
            continue
        positional.append(arg)
        i += 1

    model_name = positional[0] if len(positional) > 0 else os.environ.get("WHISPER_MODEL", "base")
    compute_type = positional[1] if len(positional) > 1 else os.environ.get("WHISPER_COMPUTE_TYPE", "int8")

    if (start_sec is None) != (end_sec is None):
        print("--start-sec and --end-sec must be passed together", file=sys.stderr)
        return 2

    if not os.path.isfile(audio_path):
        print(f"audio not found: {audio_path}", file=sys.stderr)
        return 3

    # Lazy import keeps the cold-start error surface small
    from faster_whisper import WhisperModel

    model = WhisperModel(model_name, compute_type=compute_type)
    language_arg = None if language == "auto" else language

    transcribe_kwargs = dict(
        language=language_arg,
        vad_filter=True,
        condition_on_previous_text=False,
    )
    if start_sec is not None and end_sec is not None:
        # clip_timestamps restrict Whisper to [start_sec, end_sec] but returned
        # segment.start/end are still absolute (relative to the audio file).
        transcribe_kwargs["clip_timestamps"] = [start_sec, end_sec]

    segments_iter, _info = model.transcribe(
        audio_path,
        **transcribe_kwargs,
    )

    segments = []
    for seg in segments_iter:
        segments.append({
            "start": float(seg.start),
            "end": float(seg.end),
            "text": seg.text.strip(),
        })

    text = " ".join(s["text"] for s in segments).strip()
    print(json.dumps({"segments": segments, "text": text}, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    sys.exit(main())
