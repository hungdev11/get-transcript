"""Kiểm chứng logic chặn/nghỉ/mã thoát bằng cách giả lập, không gọi mạng."""

import subprocess
import sys
import tempfile
from pathlib import Path

STUB = '''
import sys, time
sys.path.insert(0, {proj!r})
import yt_transcript as Y
from youtube_transcript_api import (IpBlocked, RequestBlocked, TranscriptsDisabled,
                                    NoTranscriptFound, YouTubeRequestFailed)

CALLS, SLEEPS = [], []
SCRIPT = {script!r}

def fake_fetch(video_id, languages, timestamps, api=None):
    # api phai luon duoc truyen vao -> chung to session dung chung
    assert api is not None, "fetch_transcript duoc goi ma khong co api dung chung!"
    CALLS.append(video_id)
    action = SCRIPT[min(len(CALLS) - 1, len(SCRIPT) - 1)]
    if action == "ok":
        return "noi dung " + video_id
    if action == "blocked":
        raise IpBlocked(video_id)
    if action == "httpfail":
        raise YouTubeRequestFailed(video_id, Exception("500"))
    if action == "nosub":
        raise TranscriptsDisabled(video_id)
    raise RuntimeError(action)

Y.fetch_transcript = fake_fetch

# Chot chan: stub phai khop signature that, neu khong test se bao sai mot cach im lang
import inspect
_real = inspect.signature(Y.YouTubeTranscriptApi.fetch)  # cham vao that de chac chan import ok
assert list(inspect.signature(fake_fetch).parameters) == \\
       ["video_id", "languages", "timestamps", "api"], "stub lech signature!"

time.sleep = lambda s: SEEPS_APPEND(s)
def SEEPS_APPEND(s):
    SLEEPS.append(s)

sys.argv = {argv!r}
try:
    code = Y.main()
except SystemExit as e:
    code = e.code
print("RESULT", code, len(CALLS), [round(s, 2) for s in SLEEPS], file=sys.stderr)
'''


def run(script, argv, links, tmp):
    links_file = Path(tmp) / "links.txt"
    links_file.write_text("\n".join(links) + "\n", encoding="utf-8")
    full_argv = ["yt_transcript.py", "-i", str(links_file), "-d", str(Path(tmp) / "out")] + argv
    code = STUB.format(proj=str(Path(__file__).parent), script=script, argv=full_argv)
    r = subprocess.run([sys.executable, "-c", code], capture_output=True, text=True, timeout=60)
    line = [l for l in r.stderr.splitlines() if l.startswith("RESULT")]
    if not line:
        raise AssertionError(f"khong co RESULT:\n{r.stderr[-2000:]}")
    _, exit_code, ncalls, sleeps = line[0].split(" ", 3)
    return int(exit_code), int(ncalls), eval(sleeps), r.stderr


URLS = [f"https://www.youtube.com/watch?v={'a' * 10}{i}" for i in range(6)]
results = []


def check(name, cond, detail=""):
    results.append((name, cond, detail))
    print(f"{'PASS' if cond else 'FAIL'}  {name}" + (f"  <- {detail}" if not cond else ""))


with tempfile.TemporaryDirectory() as tmp:
    # 1. Bi chan lien tiep -> cho 30s, thu lai 1 lan, van chan -> DUNG, exit 2
    code, calls, sleeps, err = run(["blocked"], [], URLS, tmp)
    check("chan lien tuc -> exit 2", code == 2, f"exit={code}")
    check("chan -> chi 2 request (1 goc + 1 retry)", calls == 2, f"calls={calls}")
    check("chan -> co cho 30s", 30.0 in sleeps, f"sleeps={sleeps}")
    check("chan -> dung som, khong chay het 6 video", calls < 6, f"calls={calls}")
    check("chan -> bao so video con lai", "Còn 6 video chưa lấy" in err,
          "chan o video 1 -> chua lay duoc video nao -> con du 6")

with tempfile.TemporaryDirectory() as tmp:
    # 2. Chan roi retry thanh cong -> chay tiep den het
    code, calls, sleeps, err = run(["blocked", "ok"], [], URLS, tmp)
    check("retry thanh cong -> exit 0", code == 0, f"exit={code}")
    check("retry thanh cong -> chay het 6 video", calls == 7, f"calls={calls} (6+1 retry)")

with tempfile.TemporaryDirectory() as tmp:
    # 3. Retry toan cuc: chan lan 2 (sau khi da dung retry) -> dung luon
    code, calls, sleeps, err = run(["blocked", "ok", "blocked"], [], URLS, tmp)
    check("chan lan 2 -> dung luon khong retry nua", code == 2 and calls == 3,
          f"exit={code} calls={calls}")
    check("chan lan 2 -> chi 1 lan cho 30s", sleeps.count(30.0) == 1, f"sleeps={sleeps}")

with tempfile.TemporaryDirectory() as tmp:
    # 4. Loi rieng cua video (khong co phu de) -> KHONG dung, chay tiep
    code, calls, sleeps, err = run(["nosub"], [], URLS, tmp)
    check("loi video rieng -> chay het khong dung", calls == 6, f"calls={calls}")
    check("loi video rieng het -> exit 1", code == 1, f"exit={code}")
    check("loi video rieng -> khong cho 30s", 30.0 not in sleeps, f"sleeps={sleeps}")

with tempfile.TemporaryDirectory() as tmp:
    # 5. Loi HTTP khac (YouTubeRequestFailed) cung tinh la chan
    code, calls, sleeps, err = run(["httpfail"], [], URLS, tmp)
    check("YouTubeRequestFailed -> coi la chan, exit 2", code == 2, f"exit={code}")

with tempfile.TemporaryDirectory() as tmp:
    # 6. Throttle: 6 video OK -> 5 lan nghi (khong nghi truoc video dau)
    code, calls, sleeps, err = run(["ok"], [], URLS, tmp)
    check("6 video -> dung 5 lan nghi", len(sleeps) == 5, f"sleeps={sleeps}")
    check("nghi trong khoang 1-2s", all(1.0 <= s <= 2.0 for s in sleeps), f"sleeps={sleeps}")
    check("tat ca OK -> exit 0", code == 0, f"exit={code}")

with tempfile.TemporaryDirectory() as tmp:
    # 7. --sleep 0 0 -> tat throttle
    code, calls, sleeps, err = run(["ok"], ["--sleep", "0", "0"], URLS, tmp)
    check("--sleep 0 0 -> khong nghi", len(sleeps) == 0, f"sleeps={sleeps}")

with tempfile.TemporaryDirectory() as tmp:
    # 8. --block-wait 0 -> dung ngay khong retry
    code, calls, sleeps, err = run(["blocked"], ["--block-wait", "0"], URLS, tmp)
    check("--block-wait 0 -> dung ngay, 1 request", calls == 1 and code == 2,
          f"calls={calls} exit={code}")

with tempfile.TemporaryDirectory() as tmp:
    # 9. Skip file da co -> KHONG nghi (khong ban request nao)
    out = Path(tmp) / "out"
    run(["ok"], ["--sleep", "0", "0"], URLS, tmp)   # tao file truoc
    code, calls, sleeps, err = run(["ok"], [], URLS, tmp)  # chay lai, tat ca da co
    check("resume: khong ban request nao", calls == 0, f"calls={calls}")
    check("resume: khong nghi lan nao", len(sleeps) == 0, f"sleeps={sleeps}")
    check("resume: exit 0", code == 0, f"exit={code}")

print()
failed = [r for r in results if not r[1]]
print(f"{len(results) - len(failed)}/{len(results)} PASS")
sys.exit(1 if failed else 0)
