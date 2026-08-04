"""Tiện ích dùng chung cho expand_links.py và yt_transcript.py."""

import re
import unicodedata
from urllib.parse import urlparse, parse_qs

VIDEO_ID_RE = re.compile(r"[A-Za-z0-9_-]{11}")

# Playlist tự sinh (radio/mix) - vô hạn, không expand
AUTO_PLAYLIST_PREFIXES = ("RD", "UL", "LL", "WL", "TL")


def clean_url(url: str) -> str:
    """Bỏ backslash do shell (zsh autoquote khi paste) chèn vào ?, &, =."""
    return url.strip().replace("\\", "")


def parse_lines(raw: str) -> list:
    """Mỗi dòng là một URL. Bỏ dòng trống và dòng bắt đầu bằng #."""
    out = []
    for line in raw.splitlines():
        line = line.strip()
        if line and not line.startswith("#"):
            out.append(line)
    return out


def get_video_id(url: str):
    """Trả video ID, hoặc None nếu URL không trỏ tới một video cụ thể."""
    url = clean_url(url)
    parsed = urlparse(url)

    if not parsed.scheme:
        if VIDEO_ID_RE.fullmatch(url):
            return url
        parsed = urlparse("https://" + url)

    host = (parsed.hostname or "").replace("www.", "")
    candidate = None

    if host == "youtu.be":
        candidate = parsed.path.lstrip("/").split("/")[0]
    elif host in ("youtube.com", "m.youtube.com", "music.youtube.com"):
        if parsed.path == "/watch":
            v = parse_qs(parsed.query).get("v")
            if v:
                candidate = v[0]
        else:
            for prefix in ("/embed/", "/shorts/", "/live/", "/v/"):
                if parsed.path.startswith(prefix):
                    candidate = parsed.path[len(prefix):].split("/")[0]
                    break

    return candidate if candidate and VIDEO_ID_RE.fullmatch(candidate) else None


def get_playlist_id(url: str):
    """Trả playlist ID nếu URL có list= và đó là playlist thật (không phải radio/mix)."""
    url = clean_url(url)
    parsed = urlparse(url)

    if not parsed.scheme:
        parsed = urlparse("https://" + url)

    host = (parsed.hostname or "").replace("www.", "")
    if host not in ("youtube.com", "m.youtube.com", "music.youtube.com"):
        return None

    lst = parse_qs(parsed.query).get("list")
    if not lst:
        return None

    pid = lst[0]
    if pid.startswith(AUTO_PLAYLIST_PREFIXES):
        return None  # radio/mix tự sinh -> bỏ qua phần playlist
    return pid


def slugify(text: str, max_len: int = 80) -> str:
    """Bỏ dấu tiếng Việt, hạ thường, thay ký tự đặc biệt bằng '-'."""
    text = text.replace("đ", "d").replace("Đ", "D")
    text = unicodedata.normalize("NFKD", text)
    text = "".join(c for c in text if not unicodedata.combining(c))
    text = re.sub(r"[^A-Za-z0-9]+", "-", text).strip("-").lower()
    text = text[:max_len].strip("-")
    return text or "untitled"
