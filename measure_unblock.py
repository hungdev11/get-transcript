#!/usr/bin/env python3
"""Đo xem YouTube chặn IP bao lâu. Poll timedtext định kỳ, ghi log tới khi hết chặn."""

import re
import sys
import time

import requests

LOG = "unblock_log.txt"
INTERVAL = 300  # 5 phút
VIDEO = "jNQXAC9IVRw"


def probe() -> int:
    """Trả mã HTTP của timedtext. -1 nếu lỗi mạng."""
    try:
        s = requests.Session()
        s.headers["Accept-Language"] = "en-US"
        r = s.get(f"https://www.youtube.com/watch?v={VIDEO}", timeout=30)
        key = re.search(r'"INNERTUBE_API_KEY":\s*"([\w-]+)"', r.text).group(1)
        p = s.post(
            f"https://www.youtube.com/youtubei/v1/player?key={key}",
            json={"context": {"client": {"clientName": "ANDROID",
                                         "clientVersion": "20.10.38"}},
                  "videoId": VIDEO},
            timeout=30)
        url = p.json()["captions"]["playerCaptionsTracklistRenderer"]["captionTracks"][0]["baseUrl"]
        return s.get(url, timeout=30).status_code
    except Exception:
        return -1


def log(msg: str) -> None:
    line = f"{time.strftime('%H:%M:%S')} {msg}"
    print(line, flush=True)
    with open(LOG, "a", encoding="utf-8") as f:
        f.write(line + "\n")


start = time.time()
log(f"bat dau do (poll moi {INTERVAL // 60} phut)")

while True:
    code = probe()
    mins = (time.time() - start) / 60
    if code == 200:
        log(f"HET CHAN sau {mins:.0f} phut ke tu luc bat dau do")
        sys.exit(0)
    log(f"+{mins:5.0f} phut  -> {code}")
    time.sleep(INTERVAL)
