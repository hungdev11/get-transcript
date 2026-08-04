#!/usr/bin/env python3
"""Chạy cả 2 bước: input.txt -> video_links.txt -> transcript.

Dùng:
    python3 run.py                    # input.txt -> transcripts/
    python3 run.py <url> [<url>..]    # link trực tiếp, bỏ qua input.txt
    python3 run.py -l en -t -d out    # tham số truyền xuống bước 2
    python3 run.py --links-only       # chỉ chạy bước 1
    python3 run.py --skip-expand      # chỉ chạy bước 2 (dùng video_links.txt có sẵn)

Mã thoát: 0 bình thường · 1 lỗi · 2 bị chặn, chạy lại sẽ lấy tiếp
"""

import argparse
import os
import subprocess
import sys
from pathlib import Path

HERE = Path(__file__).parent
STEP1 = HERE / "expand_links.py"
STEP2 = HERE / "yt_transcript.py"


def run(script: Path, argv: list, env: dict = None) -> int:
    print(f"\n=== {script.name} ===", file=sys.stderr)
    full_env = None
    if env:
        full_env = {**os.environ, **env}
    return subprocess.run([sys.executable, str(script)] + argv, env=full_env).returncode


def main() -> int:
    p = argparse.ArgumentParser(
        description="Lấy transcript: input.txt -> video_links.txt -> transcripts/",
        epilog="Mã thoát: 0 = xong, 1 = lỗi, 2 = bị chặn (chạy lại để lấy tiếp)")
    p.add_argument("url", nargs="*", help="URL playlist/video (bỏ trống: đọc input.txt)")
    p.add_argument("-i", "--input-file", default="input.txt",
                   help="File input bước 1 (mặc định: input.txt)")
    p.add_argument("--links", default="video_links.txt",
                   help="File trung gian giữa 2 bước (mặc định: video_links.txt)")
    p.add_argument("-l", "--languages", nargs="+", default=["vi", "en"],
                   help="Thứ tự ưu tiên ngôn ngữ (mặc định: vi en)")
    p.add_argument("-d", "--outdir", default="transcripts",
                   help="Thư mục xuất transcript (mặc định: transcripts)")
    p.add_argument("-t", "--timestamps", action="store_true", help="Kèm mốc thời gian")
    p.add_argument("-f", "--force", action="store_true", help="Tải lại cả file đã có")
    p.add_argument("--sleep", nargs=2, metavar=("MIN", "MAX"), default=["1.0", "2.0"],
                   help="Nghỉ ngẫu nhiên giữa các video (mặc định: 1.0 2.0)")
    p.add_argument("--block-wait", default="30",
                   help="Bị chặn: chờ bấy nhiêu giây rồi thử lại 1 lần (mặc định: 30)")
    p.add_argument("--no-playlist", action="store_true",
                   help="Bỏ qua list=, chỉ lấy đúng video trong URL")
    p.add_argument("--links-only", action="store_true", help="Chỉ chạy bước 1")
    p.add_argument("--skip-expand", action="store_true",
                   help="Chỉ chạy bước 2, dùng file link có sẵn")
    args = p.parse_args()

    if args.links_only and args.skip_expand:
        p.error("--links-only và --skip-expand loại trừ nhau")

    # Bước 1: playlist/video -> danh sách link
    if not args.skip_expand:
        argv = list(args.url) + ["-i", args.input_file, "-o", args.links]
        if args.no_playlist:
            argv.append("--no-playlist")
        code = run(STEP1, argv)
        if code != 0:
            print("\nBước 1 thất bại, dừng.", file=sys.stderr)
            return code
        if args.links_only:
            print(f"\nXong bước 1. Xem/sửa {args.links} rồi chạy:"
                  f"\n  python3 run.py --skip-expand", file=sys.stderr)
            return 0

    # Bước 2: link -> transcript
    argv = ["-i", args.links, "-d", args.outdir, "-l", *args.languages,
            "--sleep", *map(str, args.sleep), "--block-wait", str(args.block_wait)]
    if args.timestamps:
        argv.append("-t")
    if args.force:
        argv.append("-f")
    # Gợi ý lệnh chạy lại phải khớp với cách người dùng gọi run.py, không phải yt_transcript.py
    resume = "python3 run.py --skip-expand"
    if args.links != "video_links.txt":
        resume += f" --links {args.links}"
    if args.outdir != "transcripts":
        resume += f" -d {args.outdir}"
    if args.languages != ["vi", "en"]:
        resume += " -l " + " ".join(args.languages)
    if args.timestamps:
        resume += " -t"

    return run(STEP2, argv, env={"YT_RESUME_CMD": resume})


if __name__ == "__main__":
    sys.exit(main())
