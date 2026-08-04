#!/usr/bin/env python3
"""Đọc input.txt (link playlist hoặc video) -> ghi video_links.txt.

Mỗi dòng output có dạng TSV:
    <url>	<title>	<playlist_title hoặc rỗng>	<index trong playlist hoặc rỗng>

Dùng:
    python3 expand_links.py                 # input.txt -> video_links.txt
    python3 expand_links.py <url> [<url>..]  # từ dòng lệnh
    python3 expand_links.py -i urls.txt -o links.txt
"""

import argparse
import sys

from yt_dlp import YoutubeDL

from ytcommon import clean_url, get_playlist_id, get_video_id, parse_lines

WATCH = "https://www.youtube.com/watch?v="


def _ydl(flat: bool):
    return YoutubeDL({
        "extract_flat": "in_playlist" if flat else False,
        "quiet": True,
        "no_warnings": True,
        "ignoreerrors": True,
        "skip_download": True,
    })


def expand_playlist(playlist_id: str) -> list:
    """Trả list dict: url, title, playlist, index."""
    url = f"https://www.youtube.com/playlist?list={playlist_id}"
    with _ydl(flat=True) as ydl:
        info = ydl.extract_info(url, download=False)

    if not info:
        raise RuntimeError(f"Không đọc được playlist {playlist_id}")

    ptitle = info.get("title") or playlist_id
    rows = []
    for i, e in enumerate(info.get("entries") or [], 1):
        if not e or not e.get("id"):
            continue  # video bị xóa/private -> yt-dlp trả None
        rows.append({
            "url": WATCH + e["id"],
            "title": e.get("title") or e["id"],
            "playlist": ptitle,
            "index": i,
        })
    return rows


def fetch_video(video_id: str) -> dict:
    with _ydl(flat=False) as ydl:
        info = ydl.extract_info(WATCH + video_id, download=False)

    if not info:
        raise RuntimeError(f"Không đọc được video {video_id}")

    return {
        "url": WATCH + video_id,
        "title": info.get("title") or video_id,
        "playlist": "",
        "index": "",
    }


def resolve(entry: str, no_playlist: bool) -> list:
    """Một dòng input -> danh sách video. Playlist thì expand ra tất cả."""
    entry = clean_url(entry)
    playlist_id = None if no_playlist else get_playlist_id(entry)

    if playlist_id:
        return expand_playlist(playlist_id)

    video_id = get_video_id(entry)
    if video_id:
        return [fetch_video(video_id)]

    raise ValueError(f"Không nhận diện được video hay playlist: {entry}")


def main() -> int:
    p = argparse.ArgumentParser(description="Lấy danh sách link video từ playlist/video")
    p.add_argument("url", nargs="*", help="URL playlist hoặc video (bỏ trống: đọc input.txt/stdin)")
    p.add_argument("-i", "--input-file", default="input.txt", help="File input (mặc định: input.txt)")
    p.add_argument("-o", "--output", default="video_links.txt",
                   help="File output (mặc định: video_links.txt)")
    p.add_argument("--no-playlist", action="store_true",
                   help="Bỏ qua list=, chỉ lấy đúng video trong URL")
    args = p.parse_args()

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

    entries = parse_lines(raw)
    if not entries:
        p.error("Không tìm thấy URL nào")

    rows, seen, failed = [], set(), 0

    for idx, entry in enumerate(entries, 1):
        try:
            found = resolve(entry, args.no_playlist)
        except Exception as e:
            failed += 1
            print(f"[{idx}/{len(entries)}] LỖI {entry}: {e}", file=sys.stderr)
            continue

        new = [r for r in found if r["url"] not in seen]
        seen.update(r["url"] for r in new)
        rows.extend(new)

        kind = f"playlist {found[0]['playlist']!r}" if found and found[0]["playlist"] else "video"
        dup = len(found) - len(new)
        print(f"[{idx}/{len(entries)}] {kind}: {len(new)} link"
              + (f" (bỏ {dup} trùng)" if dup else ""), file=sys.stderr)

    if not rows:
        print("Không thu được link nào", file=sys.stderr)
        return 1

    with open(args.output, "w", encoding="utf-8") as f:
        for r in rows:
            f.write(f"{r['url']}\t{r['title']}\t{r['playlist']}\t{r['index']}\n")

    print(f"Đã ghi {len(rows)} link vào {args.output}"
          + (f" ({failed} input lỗi)" if failed else ""), file=sys.stderr)
    return 0


if __name__ == "__main__":
    sys.exit(main())
