#!/usr/bin/env python3
"""Lấy transcript bằng faster-whisper (audio -> text).

Cùng giao diện với yt_transcript.py: đọc video_links.txt (TSV), ghi
transcripts/<playlist-slug>/<NN>-<title-slug>.txt hoặc transcripts/<title>.txt.

Đường ống:
  1. yt-dlp tải audio (bestaudio) về .whisper_audio/<video_id>.<ext>
  2. faster_whisper transcribe, segment theo ngôn ngữ đã chọn
  3. Format ra text thuần hoặc có [hh:mm:ss]

Dùng:
    python3 yt_transcript_whisper.py                       # đọc video_links.txt
    python3 yt_transcript_whisper.py -m tiny -l en         # nhanh nhất, tiếng Anh
    python3 yt_transcript_whisper.py -t --compute-type int8 # kèm timestamp
"""

import argparse
import random
import sys
import time
from pathlib import Path

from ytcommon import clean_url, get_video_id, parse_lines, slugify

import yt_dlp
from faster_whisper import WhisperModel


def fmt_time(seconds: float) -> str:
    total = int(seconds)
    h, m, s = total // 3600, (total % 3600) // 60, total % 60
    return f"{h:02d}:{m:02d}:{s:02d}" if h else f"{m:02d}:{s:02d}"


def download_audio(url: str, video_id: str, audio_dir: Path) -> Path:
    """Tải audio về máy. bestaudio để không cần ffmpeg postprocess."""
    out_template = str(audio_dir / f"{video_id}.%(ext)s")
    ydl_opts = {
        "format": "bestaudio/best",
        "outtmpl": out_template,
        "quiet": True,
        "no_warnings": True,
        "ignoreerrors": False,
    }
    with yt_dlp.YoutubeDL(ydl_opts) as ydl:
        ydl.download([url])
    for ext in ("m4a", "webm", "mp4", "mp3", "opus", "wav"):
        cand = audio_dir / f"{video_id}.{ext}"
        if cand.exists():
            return cand
    raise FileNotFoundError(f"Không thấy audio cho {video_id}")


def transcribe(model: WhisperModel, audio: Path, language: str, timestamps: bool) -> str:
    segments, _info = model.transcribe(
        str(audio),
        language=language,
        vad_filter=True,
        condition_on_previous_text=False,
    )
    out = []
    for seg in segments:
        if timestamps:
            out.append(f"[{fmt_time(seg.start)}] {seg.text.strip()}")
        else:
            out.append(seg.text.strip())
    return "\n".join(out)


def parse_row(line: str) -> dict:
    parts = line.split("\t")
    return {
        "url": parts[0].strip(),
        "title": parts[1].strip() if len(parts) > 1 else "",
        "playlist": parts[2].strip() if len(parts) > 2 else "",
        "index": parts[3].strip() if len(parts) > 3 else "",
    }


def build_path(row: dict, video_id: str, outdir: Path) -> Path:
    name = slugify(row["title"]) if row["title"] else video_id
    if row["index"].isdigit():
        name = f"{int(row['index']):02d}-{name}"
    folder = outdir / slugify(row["playlist"]) if row["playlist"] else outdir
    return folder / f"{name}.txt"


def unique_path(path: Path, used: set) -> Path:
    if path not in used:
        used.add(path)
        return path
    for n in range(2, 1000):
        alt = path.with_name(f"{path.stem}-{n}{path.suffix}")
        if alt not in used:
            used.add(alt)
            return alt
    raise RuntimeError(f"Quá nhiều file trùng tên: {path}")


def main() -> int:
    p = argparse.ArgumentParser(description="Lấy transcript bằng faster-whisper")
    p.add_argument("url", nargs="*", help="URL video (bỏ trống: đọc video_links.txt/stdin)")
    p.add_argument("-i", "--input-file", default="video_links.txt")
    p.add_argument("-d", "--outdir", default="transcripts")
    p.add_argument("-s", "--stdout", action="store_true")
    p.add_argument("-t", "--timestamps", action="store_true")
    p.add_argument("-f", "--force", action="store_true")
    p.add_argument("-m", "--model", default="tiny",
                   help="tiny|base|small|medium|large-v3 (mặc định: tiny)")
    p.add_argument("--compute-type", default="int8",
                   help="int8 (CPU) | float16 (GPU) | float32 (mặc định: int8)")
    p.add_argument("-l", "--language", default="en",
                   help="Mã ngôn ngữ; 'auto' để tự detect (mặc định: en)")
    p.add_argument("--audio-dir", default=".whisper_audio")
    p.add_argument("--sleep", nargs=2, type=float, metavar=("MIN", "MAX"), default=[1.0, 2.0])
    args = p.parse_args()

    sleep_min, sleep_max = sorted(args.sleep)

    raw = ""
    if args.url:
        raw = "\n".join(args.url)
    else:
        if not sys.stdin.isatty():
            raw = sys.stdin.read()
        if not raw.strip():
            try:
                with open(args.input_file, encoding="utf-8") as f:
                    raw = f.read()
            except OSError as e:
                p.error(f"Không đọc được {args.input_file}: {e}")

    rows = [parse_row(l) for l in parse_lines(raw)]
    if not rows:
        p.error("Không tìm thấy link nào")

    outdir = Path(args.outdir)
    audio_dir = Path(args.audio_dir)
    audio_dir.mkdir(parents=True, exist_ok=True)

    print(f"Đang tải model {args.model} ({args.compute_type})...",
          file=sys.stderr, flush=True)
    model = WhisperModel(args.model, compute_type=args.compute_type)
    language = None if args.language == "auto" else args.language

    total, ok, failed, skipped = len(rows), 0, 0, 0
    used = set()
    fetched_any = False

    for idx, row in enumerate(rows, 1):
        tag = f"[{idx}/{total}]"
        url = clean_url(row["url"])
        video_id = get_video_id(url)
        if not video_id:
            failed += 1
            print(f"{tag} LỖI url không hợp lệ: {row['url']}", file=sys.stderr)
            continue

        path = None
        if not args.stdout:
            path = unique_path(build_path(row, video_id, outdir), used)
            if path.exists() and not args.force:
                skipped += 1
                print(f"{tag} BỎ QUA (đã có) {path}", file=sys.stderr)
                continue

        if fetched_any and sleep_max > 0:
            time.sleep(random.uniform(sleep_min, sleep_max))

        try:
            fetched_any = True
            t0 = time.time()
            audio = download_audio(url, video_id, audio_dir)
            text = transcribe(model, audio, language, args.timestamps)
            dt = time.time() - t0
        except Exception as e:
            failed += 1
            msg = str(e).replace("\n", " ")[:200]
            print(f"{tag} LỖI {video_id} ({row['title'][:40]}): {msg}",
                  file=sys.stderr)
            continue

        ok += 1
        if args.stdout:
            print(f"===== {row['title'] or video_id} =====")
            print(text)
        else:
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_text(text + "\n", encoding="utf-8")
            lines = text.count("\n") + 1 if text else 0
            print(f"{tag} OK {path} ({lines} dòng, {dt:.0f}s)",
                  file=sys.stderr)

    done = ok + skipped + failed
    if total > 1:
        parts = [f"{ok} thành công"]
        if skipped:
            parts.append(f"{skipped} bỏ qua")
        if failed:
            parts.append(f"{failed} lỗi")
        print(f"Xong: {done}/{total} link — " + ", ".join(parts),
              file=sys.stderr)

    return 1 if ok == 0 and failed else 0


if __name__ == "__main__":
    sys.exit(main())
