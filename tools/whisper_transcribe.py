#!/usr/bin/env python3
"""Whisper transcription wrapper for the Node server.

Mirrors the pipeline in yt_transcript_whisper.py: load audio, transcribe,
emit JSON {segments, text} to stdout. Node translates this into the same
{segments, text} contract that fetchTranscript used to return from youtubei.

Usage:
    python3 tools/whisper_transcribe.py <video_id> <language> <audio_path> [<model>] [<compute_type>]

    video_id       YouTube video id (used for logging only)
    language       BCP-47 code (e.g. 'en', 'vi') or 'auto' for detect
    audio_path     path to the downloaded audio file (m4a/webm/...)
    model          whisper model name (default: env WHISPER_MODEL or 'base')
    compute_type   'int8' | 'float16' | 'float32' (default: env WHISPER_COMPUTE_TYPE or 'int8')

Output (single JSON line on stdout):
    {"segments": [{"start": float, "end": float, "text": str}, ...], "text": str}
"""

import json
import os
import sys


def main() -> int:
    if len(sys.argv) < 4:
        print("Usage: whisper_transcribe.py <video_id> <language> <audio_path> [<model>] [<compute_type>]", file=sys.stderr)
        return 2

    video_id = sys.argv[1]
    language = sys.argv[2]
    audio_path = sys.argv[3]
    model_name = sys.argv[4] if len(sys.argv) > 4 else os.environ.get("WHISPER_MODEL", "base")
    compute_type = sys.argv[5] if len(sys.argv) > 5 else os.environ.get("WHISPER_COMPUTE_TYPE", "int8")

    if not os.path.isfile(audio_path):
        print(f"audio not found: {audio_path}", file=sys.stderr)
        return 3

    # Lazy import keeps the cold-start error surface small
    from faster_whisper import WhisperModel

    model = WhisperModel(model_name, compute_type=compute_type)
    language_arg = None if language == "auto" else language
    segments_iter, _info = model.transcribe(
        audio_path,
        language=language_arg,
        vad_filter=True,
        condition_on_previous_text=False,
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
