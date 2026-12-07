#!/usr/bin/env python3
"""nine voice-chat：開／關「一路做嘢一路講」模式，同埋做 recap 播報。

用法:
  vc.py on                      開模式（即時播「收到，依家做嘢前會同你講一下」）
  vc.py off                     關模式（播「好，暫時唔開口講」）
  vc.py state                   睇狀態 JSON
  vc.py recap "<短句>"          開住模式時，背景播一句 recap（即刻返回，唔阻做嘢）
  vc.py ensure-cues             由 repo 下載兩句 cue 音檔
  vc.py doctor                  自檢（cue／player／憑證／狀態）
  vc.py _speak "<短句>"         內部用（detached worker，唔好直接叫）

設計重點
- 播 cue 用本機 afplay，唔開任何 App。
- recap 用 TTS（動態文字）→ 但**全部在 detached 子進程做**，本體 50ms 內返回，
  agent 唔會為咗整條聲停低。
- recap 之間用 flock 排隊，唔會幾把聲疊住一齊講。
"""
from __future__ import annotations

import fcntl
import json
import os
import platform
import shutil
import subprocess
import sys
import time
import urllib.request
from pathlib import Path

CFG = Path(os.path.expanduser("~/.config/nine-voice-chat"))
STATE = CFG / "state.json"
CUES = CFG / "cues"
CACHE = Path(os.path.expanduser("~/.cache/nine-voice-chat"))
LOCK = CFG / "queue.lock"

REPO = "nine-ai-2046-1/nine-tts-mcp"
RAW_BASE = f"https://raw.githubusercontent.com/{REPO}/main/assets/voice-cues"

# 同 nine-tts-mcp 共用憑證與 bridge
TTS_SKILL = Path(__file__).resolve().parents[2] / "nine-tts-mcp"
BRIDGE = TTS_SKILL / "scripts" / "tts_mcp.py"

CUE_FILES = {"start": "收到，依家做嘢前會同你講一下。", "stop": "好，暫時唔開口講。"}


def die(msg: str, code: int = 1):
    print(json.dumps({"ok": False, "error": msg}, ensure_ascii=False))
    sys.exit(code)


def out(obj: dict):
    print(json.dumps(obj, ensure_ascii=False))


# ---------- 播放器 ----------

def find_player() -> list[str] | None:
    for name, args in (
        ("afplay", []),
        ("mpv", ["--no-video", "--really-quiet"]),
        ("ffplay", ["-nodisp", "-autoexit", "-loglevel", "quiet"]),
        ("paplay", []),
        ("aplay", ["-q"]),
    ):
        p = shutil.which(name)
        if p:
            return [p] + args
    return None


def play(path: Path, background: bool) -> dict:
    player = find_player()
    if not player:
        return {"played": False, "reason": "冇播放器（afplay/mpv/ffplay 都冇）"}
    cmd = player + [str(path)]
    if background:
        subprocess.Popen(cmd, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                         start_new_session=True)
        return {"played": True, "player": Path(player[0]).name, "background": True}
    rc = subprocess.run(cmd, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL).returncode
    return {"played": rc == 0, "player": Path(player[0]).name, "background": False}


# ---------- 狀態 ----------

def read_state() -> dict:
    try:
        return json.loads(STATE.read_text())
    except (OSError, ValueError):
        return {"enabled": False}


def write_state(**kw):
    CFG.mkdir(parents=True, exist_ok=True)
    st = read_state()
    st.update(kw)
    STATE.write_text(json.dumps(st, ensure_ascii=False, indent=2))
    STATE.chmod(0o600)


# ---------- cue 音檔 ----------

def _gh_download(name: str, dest: Path) -> bool:
    gh = shutil.which("gh")
    if not gh:
        return False
    url = f"repos/{REPO}/contents/assets/voice-cues/{name}"
    r = subprocess.run([gh, "api", url, "-H", "Accept: application/vnd.github.raw"],
                       capture_output=True)
    if r.returncode == 0 and len(r.stdout) > 1000:
        dest.write_bytes(r.stdout)
        return True
    return False


def _http_download(name: str, dest: Path):
    req = urllib.request.Request(f"{RAW_BASE}/{name}",
                                 headers={"User-Agent": "nine-voice-chat/1.0"})
    with urllib.request.urlopen(req, timeout=20) as r:
        data = r.read()
    if len(data) < 1000:
        raise ValueError("檔案太細，似係 404 頁")
    dest.write_bytes(data)


def ensure_cues(force: bool = False) -> dict:
    CUES.mkdir(parents=True, exist_ok=True)
    got, how = [], []
    for key in CUE_FILES:
        dest = CUES / f"{key}.mp3"
        if dest.exists() and not force and dest.stat().st_size > 1000:
            got.append(key)
            how.append(f"{key}:cache")
            continue
        ok = _gh_download(f"{key}.mp3", dest)
        if not ok:
            try:
                _http_download(f"{key}.mp3", dest)
                ok = True
                how.append(f"{key}:raw")
            except Exception as e:  # noqa: BLE001
                how.append(f"{key}:FAIL({e})")
                continue
        else:
            how.append(f"{key}:gh")
        if ok:
            got.append(key)
    return {"ok": len(got) == len(CUE_FILES), "files": got, "how": how, "dir": str(CUES)}


def need_cues() -> dict:
    if not all((CUES / f"{k}.mp3").exists() for k in CUE_FILES):
        res = ensure_cues()
        if not res["ok"]:
            die(f"cue 音檔未齊：{res['how']}")
    return {"dir": str(CUES)}


# ---------- 合成（detached worker） ----------

def bridge(args: list[str]) -> dict:
    if not BRIDGE.exists():
        die(f"搵唔到 tts bridge：{BRIDGE}")
    r = subprocess.run([sys.executable, str(BRIDGE)] + args, capture_output=True, text=True)
    txt = (r.stdout or "").strip()
    try:
        return json.loads(txt)
    except ValueError:
        die(f"bridge 輸出唔係 JSON：{txt[:300] or r.stderr[:300]}")


VOICE_FILE = Path(os.path.expanduser("~/.config/nine-tts-mcp/voice"))


RATE_FILE = Path(os.path.expanduser("~/.config/nine-tts-mcp/rate"))


def default_rate() -> int | None:
    try:
        return int(RATE_FILE.read_text().strip())
    except (OSError, ValueError):
        return None


def default_voice() -> str | None:
    try:
        v = VOICE_FILE.read_text().strip()
        return v or None
    except OSError:
        return None


def speak(text: str, voice: str | None = None):
    """真正做 TTS + 下載 + 播放，會等播完。只在 detached 子進程叫。"""
    CFG.mkdir(parents=True, exist_ok=True)
    with open(LOCK, "a+") as fh:
        fcntl.flock(fh, fcntl.LOCK_EX)          # 排隊，唔會疊聲
        args = ["tts", text, "--wait", "0"]
        voice = voice or default_voice()
        if voice:
            args += ["--voice", voice]
        rate = default_rate()
        if rate is not None:
            args += ["--rate", str(rate)]
        res = bridge(args)
        job_id = res.get("job_id")
        if not job_id:
            die(f"TTS 失敗：{res}")
        for _ in range(40):
            time.sleep(1.2)
            st = bridge(["job", job_id])
            if st.get("status") == "success":
                url = st.get("download_url") or st.get("url")
                if not url:
                    die(f"success 但冇 download_url：{st}")
                CACHE.mkdir(parents=True, exist_ok=True)
                dest = CACHE / f"{job_id}.mp3"
                req = urllib.request.Request(url, headers={"User-Agent": "nine-voice-chat/1.0"})
                with urllib.request.urlopen(req, timeout=30) as r:
                    dest.write_bytes(r.read())
                play(dest, background=False)
                return
            if st.get("status") == "error":
                die(f"TTS error：{st}")
        die("TTS 等逾時")


def recap(text: str, voice: str | None = None) -> dict:
    st = read_state()
    if not st.get("enabled"):
        return {"spoken": False, "reason": "voice-chat 未開（用 vc.py on）"}
    text = " ".join(text.split())
    if not text:
        die("recap 文字係空")
    if len(text) > 200:
        text = text[:200]
    args = [sys.executable, str(Path(__file__).resolve()), "_speak", text]
    if voice:
        args += ["--voice", voice]
    p = subprocess.Popen(args, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                         start_new_session=True)
    return {"spoken": True, "queued": True, "pid": p.pid, "chars": len(text)}


# ---------- 指令 ----------

def cmd_on(args):
    info = need_cues()
    write_state(enabled=True, started_at=time.strftime("%Y-%m-%dT%H:%M:%S"),
                host=platform.node())
    r = play(CUES / "start.mp3", background=True)
    out({"ok": True, "enabled": True, "cue": r, "cues_dir": info["dir"]})


def cmd_off(args):
    if CUES.joinpath("stop.mp3").exists():
        r = play(CUES / "stop.mp3", background=True)
    else:
        r = {"played": False, "reason": "cue 未下載"}
    write_state(enabled=False, stopped_at=time.strftime("%Y-%m-%dT%H:%M:%S"))
    out({"ok": True, "enabled": False, "cue": r})


def cmd_state(args):
    st = read_state()
    out({"ok": True, "enabled": bool(st.get("enabled")), "raw": st,
         "cues_ready": all((CUES / f"{k}.mp3").exists() for k in CUE_FILES)})


def cmd_recap(args):
    out({"ok": True, **recap(args.text, args.voice)})


def cmd_ensure(args):
    out({"ok": True, **ensure_cues(force=args.force)})


def cmd_doctor(args):
    res = {"ok": True, "state": read_state().get("enabled", False),
           "bridge": str(BRIDGE), "bridge_exists": BRIDGE.exists(),
           "player": (find_player() or ["(none)"])[0], "cues": str(CUES)}
    if args.fix_cues:
        res["cues_fetch"] = ensure_cues(force=False)
    out(res)


def main():
    import argparse

    ap = argparse.ArgumentParser(prog="vc.py", description="nine voice-chat 控制")
    sub = ap.add_subparsers(dest="cmd", required=True)

    sub.add_parser("on", help="開模式並播開場 cue").set_defaults(fn=cmd_on)
    sub.add_parser("off", help="關模式並播收場 cue").set_defaults(fn=cmd_off)
    sub.add_parser("state", help="睇狀態").set_defaults(fn=cmd_state)

    for name, fn, helptext in (
        ("recap", cmd_recap, "背景播一句 recap（唔阻做嘢）"),
        ("_speak", None, "內部"),
        ("ensure-cues", cmd_ensure, "下載 cue 音檔"),
        ("doctor", cmd_doctor, "自檢"),
    ):
        p = sub.add_parser(name, help=helptext)
        p.set_defaults(fn=fn)
        if name in ("recap", "_speak"):
            p.add_argument("text")
            p.add_argument("--voice", default=None)
        if name == "ensure-cues":
            p.add_argument("--force", action="store_true")
        if name == "doctor":
            p.add_argument("--fix-cues", action="store_true")

    args = ap.parse_args()
    if args.cmd == "_speak":
        speak(args.text, args.voice)
        return
    args.fn(args)


if __name__ == "__main__":
    main()
