#!/usr/bin/env python3
"""nine-talk：把文字變成語音並在本機直接播放（唔開 Apple Music）。

依賴同一個 .user_skills 下嘅 nine-tts-mcp/scripts/tts_mcp.py 做 API 呼叫。

用法：
  talk.py say "要講嘅文字" [--voice zh-HK-HiuGaaiNeural] [--fg] [--no-play] [--agent ID]
  talk.py play <本機檔案|URL>
  talk.py stop                  # 停所有 talk 播放
  talk.py list                  # 睇快取
  talk.py clean                 # 清快取
  talk.py doctor                # 檢查 API＋播放器

播放器次序：afplay（macOS 內建，唔開 App）→ mpv → ffplay → aplay/paplay
"""
from __future__ import annotations

import argparse
import json
import os
import shutil
import signal
import subprocess
import sys
import time
import urllib.request
from pathlib import Path

UA = "nine-talk/1.0"
CACHE = Path(os.path.expanduser("~/.cache/nine-talk"))
HERE = Path(__file__).resolve().parent
BRIDGE = HERE.parent.parent / "nine-tts-mcp" / "scripts" / "tts_mcp.py"

PLAYERS = [
    ("afplay", ["afplay"]),
    ("mpv", ["mpv", "--no-video", "--really-quiet"]),
    ("ffplay", ["ffplay", "-nodisp", "-autoexit", "-loglevel", "quiet"]),
    ("paplay", ["paplay"]),
    ("aplay", ["aplay", "-q"]),
]


def die(msg: str, code: int = 2):
    print(msg, file=sys.stderr)
    raise SystemExit(code)


def find_player() -> list[str] | None:
    for name, cmd in PLAYERS:
        if shutil.which(name):
            return cmd
    return None


def bridge(args: list[str], agent: str | None) -> dict:
    if not BRIDGE.exists():
        die(f"搵唔到 bridge：{BRIDGE}\n請先安裝 nine-tts-mcp skill")
    cmd = [sys.executable, str(BRIDGE)]
    if agent:
        cmd += ["--agent", agent]
    cmd += args
    proc = subprocess.run(cmd, capture_output=True, text=True)
    if proc.returncode != 0:
        die(proc.stderr.strip() or f"bridge 失敗（exit {proc.returncode}）", proc.returncode or 3)
    try:
        return json.loads(proc.stdout)
    except json.JSONDecodeError:
        die(f"bridge 輸出唔係 JSON：{proc.stdout[:300]}")


def download(url: str, dest: Path) -> Path:
    dest.parent.mkdir(parents=True, exist_ok=True)
    req = urllib.request.Request(url, headers={"user-agent": UA})
    with urllib.request.urlopen(req, timeout=90) as resp, open(dest, "wb") as fh:
        shutil.copyfileobj(resp, fh)
    if dest.stat().st_size < 512:
        die(f"下載到嘅檔案太細（{dest.stat().st_size} bytes），可能已過期")
    return dest


def play(path: Path, foreground: bool) -> int | None:
    player = find_player()
    if not player:
        die(
            "本機冇可用播放器。macOS 應該有 /usr/bin/afplay；Linux 可裝 mpv 或 ffmpeg。\n"
            f"檔案已存：{path}"
        )
    cmd = player + [str(path)]
    if foreground:
        subprocess.run(cmd, check=False)
        return None
    proc = subprocess.Popen(
        cmd, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, start_new_session=True
    )
    # 記 PID：沙盒內 pkill 會因 entitlements 拿唔到 process list，用 PID 最穩
    try:
        CACHE.mkdir(parents=True, exist_ok=True)
        (CACHE / "current.pid").write_text(str(proc.pid))
    except OSError:
        pass
    return proc.pid


VOICE_FILE = Path(os.path.expanduser("~/.config/nine-tts-mcp/voice"))
RATE_FILE = Path(os.path.expanduser("~/.config/nine-tts-mcp/rate"))


def _default_voice():
    try:
        return VOICE_FILE.read_text().strip() or None
    except OSError:
        return None


def _default_rate():
    try:
        return int(RATE_FILE.read_text().strip())
    except (OSError, ValueError):
        return None


def cmd_say(args):
    # --wait 0：唔要 bridge 自己輪詢，否則 stdout 會有兩份 JSON
    tts_args = ["tts", args.text, "--wait", "0"]
    voice = args.voice or _default_voice()
    if voice:
        tts_args += ["--voice", voice]
    rate = args.rate if args.rate is not None else _default_rate()
    if rate is not None:
        tts_args += ["--rate", str(rate)]
    out = bridge(tts_args, args.agent)
    job_id = out.get("job_id")
    if not job_id:
        die(f"冇拿到 job_id：{out}")

    # 輪詢到有 download_url（job 狀態有機會滯後幾秒，唔好重發）
    deadline = time.time() + args.timeout
    delay = 1.2
    info = out
    while time.time() < deadline:
        info = bridge(["job", job_id], args.agent)
        if info.get("status") == "success" and info.get("download_url"):
            break
        if info.get("status") == "error":
            die(f"合成失敗：{info.get('msg')}")
        time.sleep(delay)
        delay = min(delay * 1.5, 5.0)
    else:
        die(f"等咗 {args.timeout}s 仲未合成完，job_id={job_id}（可稍後 talk.py play 跟進）")

    dest = CACHE / f"{job_id}.mp3"
    download(info["download_url"], dest)

    summary = {
        "job_id": job_id,
        "chars": info.get("chars"),
        "voice": info.get("voice"),
        "audio_bytes": info.get("audio_bytes") or dest.stat().st_size,
        "file": str(dest),
        "quota_used": info.get("quota_used"),
        "quota_remain": info.get("quota_remain"),
        "player": (find_player() or ["(none)"])[0],
    }
    if args.no_play:
        summary["played"] = False
    else:
        pid = play(dest, args.fg)
        summary["played"] = True
        summary["background"] = not args.fg
        if pid:
            summary["pid"] = pid
    print(json.dumps(summary, ensure_ascii=False, indent=2))


def cmd_play(args):
    target = args.target
    if target.startswith("http://") or target.startswith("https://"):
        dest = CACHE / f"url-{int(time.time())}.mp3"
        download(target, dest)
    else:
        dest = Path(os.path.expanduser(target))
        if not dest.exists():
            die(f"搵唔到檔案：{dest}")
    pid = play(dest, args.fg)
    print(json.dumps({"file": str(dest), "played": True, "pid": pid}, ensure_ascii=False))


def cmd_stop(_args):
    pid_file = CACHE / "current.pid"
    if not pid_file.exists():
        print(json.dumps({"stopped": False, "reason": "冇記錄在播（可能已播完）"}, ensure_ascii=False))
        return
    try:
        pid = int(pid_file.read_text().strip())
    except (OSError, ValueError):
        print(json.dumps({"stopped": False, "reason": "pid 檔壞"}, ensure_ascii=False))
        return
    stopped = _kill(pid)
    pid_file.unlink(missing_ok=True)
    print(json.dumps({"stopped": stopped, "pid": pid}, ensure_ascii=False))


def _alive(pid: int) -> bool:
    try:
        os.kill(pid, 0)
        return True
    except ProcessLookupError:
        return False
    except PermissionError:
        return True


def _kill(pid: int) -> bool:
    """afplay 唔理 SIGTERM，要 SIGTERM 之後補 SIGKILL。"""
    if not _alive(pid):
        return False
    try:
        os.kill(pid, signal.SIGTERM)
    except PermissionError:
        die(f"冇權限停 PID {pid}", 3)
    for _ in range(8):
        time.sleep(0.1)
        if not _alive(pid):
            return True
    try:
        os.kill(pid, signal.SIGKILL)
    except ProcessLookupError:
        return True
    time.sleep(0.2)
    return not _alive(pid)


def cmd_list(_args):
    if not CACHE.exists():
        print("（快取空）")
        return
    rows = sorted(CACHE.glob("*.mp3"), key=lambda p: p.stat().st_mtime, reverse=True)
    for p in rows[:30]:
        print(f"{time.strftime('%m-%d %H:%M', time.localtime(p.stat().st_mtime))}  {p.stat().st_size:>8} B  {p.name}")
    print(f"共 {len(rows)} 個，位置 {CACHE}")


def cmd_clean(_args):
    n = 0
    if CACHE.exists():
        for p in CACHE.glob("*.mp3"):
            p.unlink(missing_ok=True)
            n += 1
    print(f"清走 {n} 個檔案")


def cmd_doctor(args):
    q = bridge(["quota"], args.agent)
    player = find_player()
    print(f"bridge   {BRIDGE}")
    print(f"quota    已用 {q.get('quota_used')} / 剩 {q.get('quota_remain')}")
    print(f"player   {(player or ['(none)'])[0]}" + ("（afplay = 內建，唔開 App）" if player and player[0] == "afplay" else ""))
    print(f"cache    {CACHE}")
    if not player:
        die("冇播放器，只能下載唔能播", 3)
    print("✅ 可以講嘢")


def main():
    p = argparse.ArgumentParser(description="nine-talk：生成語音並本機播放")
    p.add_argument("--agent", help="指定 agent 憑證")
    sub = p.add_subparsers(dest="cmd", required=True)

    s = sub.add_parser("say", help="文字轉語音並播放")
    s.add_argument("text")
    s.add_argument("--voice", default=None)
    s.add_argument("--rate", type=int, default=None,
                   help="語速相對百分比（-50 至 100）：10 = 快一成")
    s.add_argument("--fg", action="store_true", help="前台播放（等播完才返回）")
    s.add_argument("--no-play", action="store_true", help="只下載唔播")
    s.add_argument("--timeout", type=int, default=90)
    s.set_defaults(func=cmd_say)

    pl = sub.add_parser("play", help="播放本機檔案或 URL")
    pl.add_argument("target")
    pl.add_argument("--fg", action="store_true")
    pl.set_defaults(func=cmd_play)

    sub.add_parser("stop", help="停止播放").set_defaults(func=cmd_stop)
    sub.add_parser("list", help="睇快取").set_defaults(func=cmd_list)
    sub.add_parser("clean", help="清快取").set_defaults(func=cmd_clean)
    sub.add_parser("doctor", help="檢查環境").set_defaults(func=cmd_doctor)

    args = p.parse_args()
    args.func(args)


if __name__ == "__main__":
    main()
