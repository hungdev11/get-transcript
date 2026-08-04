#!/usr/bin/env python3
"""Lấy transcript cho các video trong video_links.txt.

Đặt tên file theo title video (slug). Video thuộc playlist gom vào 1 folder
tên playlist, có tiền tố số thứ tự.

Dùng:
    python3 yt_transcript.py                 # đọc video_links.txt
    python3 yt_transcript.py <url> [<url>..]  # link trực tiếp
    python3 yt_transcript.py -d out -l en -t
"""

import argparse
import os
import random
import sys
import time
from pathlib import Path

from ytcommon import get_video_id, parse_lines, slugify

from youtube_transcript_api import (
    RequestBlocked,        # cha của IpBlocked; HTTP 429 -> IpBlocked
    YouTubeRequestFailed,  # lỗi HTTP khác
    YouTubeTranscriptApi,
)

# Lỗi mang tính IP -> dừng sớm. Các lỗi khác chỉ là của riêng 1 video -> chạy tiếp.
BLOCK_ERRORS = (RequestBlocked, YouTubeRequestFailed)


def cache_innertube_key(api) -> bool:
    """Bớt 1 request + ~1.2MB HTML cho MỖI video.

    Thư viện tải trang /watch của từng video chỉ để trích INNERTUBE_API_KEY bằng
    regex — nhưng key này giống hệt nhau ở mọi video. Ta lấy key một lần rồi vá
    _fetch_video_html để trả lại HTML giả chứa đúng key đó, nên các video sau chỉ
    còn 2 request (InnerTube + timedtext) thay vì 3.

    Trả False nếu không vá được (cấu trúc thư viện đổi) -> chạy như cũ, vẫn đúng.
    """
    try:
        fetcher = api._fetcher
        html = fetcher._fetch_video_html("jNQXAC9IVRw")
        key = fetcher._extract_innertube_api_key(html, "jNQXAC9IVRw")
        if not key:
            return False
        stub = f'"INNERTUBE_API_KEY": "{key}"'
        fetcher._fetch_video_html = lambda video_id: stub
        return True
    except Exception:
        return False


def parse_row(line: str) -> dict:
    """Dòng TSV từ video_links.txt, hoặc URL trần."""
    parts = line.split("\t")
    return {
        "url": parts[0].strip(),
        "title": parts[1].strip() if len(parts) > 1 else "",
        "playlist": parts[2].strip() if len(parts) > 2 else "",
        "index": parts[3].strip() if len(parts) > 3 else "",
    }


def fmt_time(seconds: float) -> str:
    total = int(seconds)
    h, m, s = total // 3600, (total % 3600) // 60, total % 60
    return f"{h:02d}:{m:02d}:{s:02d}" if h else f"{m:02d}:{s:02d}"


def fetch_transcript(video_id: str, languages, timestamps: bool, api=None) -> str:
    # Tái sử dụng api (và requests.Session bên trong) qua nhiều video:
    # giữ keep-alive, đỡ bắt tay TLS lại từ đầu mỗi lần.
    transcript = (api or YouTubeTranscriptApi()).fetch(video_id, languages=languages)
    if timestamps:
        return "\n".join(f"[{fmt_time(i.start)}] {i.text}" for i in transcript)
    return "\n".join(i.text for i in transcript)


def build_path(row: dict, video_id: str, outdir: Path) -> Path:
    """<outdir>/<playlist>/<NN>-<title>.txt  hoặc  <outdir>/<title>.txt"""
    name = slugify(row["title"]) if row["title"] else video_id

    if row["index"].isdigit():
        name = f"{int(row['index']):02d}-{name}"

    folder = outdir / slugify(row["playlist"]) if row["playlist"] else outdir
    return folder / f"{name}.txt"


def unique_path(path: Path, used: set) -> Path:
    """Tránh ghi đè khi 2 video trùng title."""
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
    p = argparse.ArgumentParser(description="Lấy transcript từ video_links.txt")
    p.add_argument("url", nargs="*", help="URL video (bỏ trống: đọc video_links.txt/stdin)")
    p.add_argument("-i", "--input-file", default="video_links.txt",
                   help="File input TSV (mặc định: video_links.txt)")
    p.add_argument("-l", "--languages", nargs="+", default=["vi", "en"],
                   help="Thứ tự ưu tiên ngôn ngữ (mặc định: vi en)")
    p.add_argument("-d", "--outdir", default="transcripts",
                   help="Thư mục xuất (mặc định: transcripts)")
    p.add_argument("-s", "--stdout", action="store_true", help="In ra màn hình thay vì ghi file")
    p.add_argument("-t", "--timestamps", action="store_true", help="Kèm mốc thời gian")
    p.add_argument("-f", "--force", action="store_true", help="Tải lại cả file đã có")
    p.add_argument("--sleep", nargs=2, type=float, metavar=("MIN", "MAX"), default=[1.0, 2.0],
                   help="Nghỉ ngẫu nhiên MIN-MAX giây giữa các video (mặc định: 1.0 2.0; "
                        "đặt 0 0 để tắt)")
    p.add_argument("--block-wait", type=float, default=30.0, metavar="GIÂY",
                   help="Khi bị chặn: chờ bấy nhiêu giây rồi thử lại 1 lần (mặc định: 30; "
                        "0 = dừng ngay)")
    p.add_argument("--no-key-cache", action="store_true",
                   help="Tắt cache InnerTube key (tải lại trang watch cho mỗi video)")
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
                p.error(f"Không đọc được {args.input_file}: {e}"
                        "\nChạy `python3 expand_links.py` trước để tạo file này.")

    rows = [parse_row(l) for l in parse_lines(raw)]
    if not rows:
        p.error("Không tìm thấy link nào")

    outdir = Path(args.outdir)
    api = YouTubeTranscriptApi()   # tạo 1 lần, tái sử dụng session cho mọi video
    if not args.no_key_cache and len(rows) > 1:
        try:
            if cache_innertube_key(api):
                print("Đã cache InnerTube key (bớt 1 request + ~1.2MB/video)",
                      file=sys.stderr)
        except BLOCK_ERRORS:
            pass  # bị chặn ngay từ đầu -> để vòng lặp chính xử lý và báo cho tử tế
    total, ok, failed, skipped = len(rows), 0, 0, 0
    used = set()
    fetched_any = False    # đã bắn request nào chưa -> có cần nghỉ không
    retry_used = False     # lần chờ-rồi-thử-lại đã dùng chưa (toàn cục cả lần chạy)
    blocked_at = None      # số thứ tự video khiến phải dừng

    for idx, row in enumerate(rows, 1):
        tag = f"[{idx}/{total}]"
        video_id = get_video_id(row["url"])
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

        # Chỉ nghỉ khi thực sự sắp bắn request, và không nghỉ trước video đầu
        if fetched_any and sleep_max > 0:
            time.sleep(random.uniform(sleep_min, sleep_max))

        try:
            fetched_any = True
            text = fetch_transcript(video_id, args.languages, args.timestamps, api)
        except BLOCK_ERRORS:
            # Lỗi mang tính IP: chờ + thử lại 1 lần cho cả lần chạy, sau đó dừng
            if retry_used or args.block_wait <= 0:
                blocked_at = idx
                print(f"{tag} bị chặn — DỪNG", file=sys.stderr)
                break

            retry_used = True
            print(f"{tag} bị chặn — chờ {args.block_wait:.0f}s rồi thử lại...",
                  file=sys.stderr)
            time.sleep(args.block_wait)
            try:
                text = fetch_transcript(video_id, args.languages, args.timestamps, api)
            except BLOCK_ERRORS:
                blocked_at = idx
                print(f"{tag} vẫn bị chặn — DỪNG", file=sys.stderr)
                break
            except Exception as e:
                failed += 1
                msg = str(e).replace("\n", " ")[:150]
                print(f"{tag} LỖI {video_id} ({row['title'][:40]}): {msg}", file=sys.stderr)
                continue
        except Exception as e:
            # Lỗi của riêng video này (không có phụ đề, video riêng tư...) -> chạy tiếp
            failed += 1
            msg = str(e).replace("\n", " ")[:150]
            print(f"{tag} LỖI {video_id} ({row['title'][:40]}): {msg}", file=sys.stderr)
            continue

        ok += 1
        if args.stdout:
            print(f"===== {row['title'] or video_id} =====")
            print(text)
        else:
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_text(text + "\n", encoding="utf-8")
            print(f"{tag} OK {path} ({text.count(chr(10)) + 1} dòng)", file=sys.stderr)

    done = ok + skipped + failed
    if total > 1 or blocked_at:
        parts = [f"{ok} thành công"]
        if skipped:
            parts.append(f"{skipped} bỏ qua")
        if failed:
            parts.append(f"{failed} lỗi")
        print(f"Xong: {done}/{total} link — " + ", ".join(parts), file=sys.stderr)

    if blocked_at:
        remain = total - done
        cmd = os.environ.get("YT_RESUME_CMD")
        if not cmd:
            cmd = "python3 yt_transcript.py"
            if args.input_file != "video_links.txt":
                cmd += f" -i {args.input_file}"
        print(f"\nCòn {remain} video chưa lấy.\n"
              f"Chờ ít nhất 1 tiếng rồi chạy lại: {cmd}\n"
              f"(file đã tải sẽ tự động bỏ qua)", file=sys.stderr)
        return 2

    return 1 if ok == 0 and failed else 0


if __name__ == "__main__":
    sys.exit(main())
