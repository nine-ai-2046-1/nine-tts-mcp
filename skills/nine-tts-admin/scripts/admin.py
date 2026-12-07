#!/usr/bin/env python3
"""nine-tts-admin：一條命令裝好／檢查 nine-tts-mcp 用戶端。

用戶只需要提供 agent-id 同 api-key，其餘（目錄、權限、env 檔、預設 agent、
MCP client 設定、voice cue 音檔、連線測試）全部由呢支腳本做。

用法:
  admin.py setup --agent <id> --key <48hex> [--gate <48hex>] [--url URL] [--name 顯示名]
  admin.py check                    體檢：檔案／權限／連線／cue／skills
  admin.py mcp-config [--agent id]  印 MCP client JSON（remote + stdio 兩種）
  admin.py agents                   列本機已設定的 agent（key 遮蔽）
  admin.py cue                      重下載 voice cue 音檔
  admin.py voices                   列可用語音
"""
from __future__ import annotations

import json
import os
import re
import shutil
import subprocess
import sys
import urllib.request
from pathlib import Path

CFG = Path(os.path.expanduser("~/.config/nine-tts-mcp"))
URL_DEFAULT = "https://nine-tts-mcp.gee2046.com"
SKILL_ROOT = Path(__file__).resolve().parents[2]
BRIDGE = SKILL_ROOT / "nine-tts-mcp" / "scripts" / "tts_mcp.py"
VC = SKILL_ROOT / "start-voice-chat" / "scripts" / "vc.py"
REQUIRED_SKILLS = ("nine-tts-mcp", "nine-talk", "start-voice-chat", "stop-voice-chat")


def out(o: dict):
    print(json.dumps(o, ensure_ascii=False, indent=2))


def die(msg: str, code: int = 1):
    out({"ok": False, "error": msg})
    sys.exit(code)


def bridge(args: list[str]) -> dict:
    if not BRIDGE.exists():
        die(f"搵唔到 bridge：{BRIDGE}（nine-tts-mcp skill 未裝？）")
    r = subprocess.run([sys.executable, str(BRIDGE)] + args, capture_output=True, text=True)
    txt = (r.stdout or "").strip()
    try:
        return json.loads(txt)
    except ValueError:
        pass
    blob = txt + "\n" + (r.stderr or "")
    if "unknown_agent" in blob or "unauthorized" in blob:
        return {"ok": False,
                "error": "unauthorized：agent-id 或 api-key 錯，或者個 agent 未喺 KV 建立",
                "http": "401"}
    if "gate" in blob.lower() and ("403" in blob or "blocked" in blob.lower()):
        return {"ok": False, "error": "gate 錯／漏（邊緣 WAF 擋咗，403）", "http": "403"}
    die(f"bridge 輸出唔係 JSON：{blob[:300]}")


# ---------- setup ----------

VALID_ID = re.compile(r"^[a-z0-9][a-z0-9._-]{1,47}$")
KEY_RE = re.compile(r"^[0-9a-f]{48}$")


def cmd_setup(a):
    if not VALID_ID.match(a.agent):
        die("agent-id 只准 a-z 0-9 . _ -，2–48 字（例：sz-opencode）")
    key = a.key.strip().lower()
    if not KEY_RE.match(key):
        die(f"api-key 應該係 48 位 hex，你畀咗 {len(key)} 位")
    if a.gate and not KEY_RE.match(a.gate.strip().lower()):
        die(f"gate 應該係 48 位 hex（唔知就唔好填，之後用 --gate 補）")

    CFG.mkdir(parents=True, exist_ok=True)
    CFG.chmod(0o700)

    lines = [
        f"NINE_TTS_URL={(a.url or URL_DEFAULT).rstrip('/')}",
    ]
    if a.gate:
        lines.append(f"NINE_TTS_GATE={a.gate.strip().lower()}")
    else:
        prev = CFG / f"gate-{a.agent}.env"
        if prev.exists():
            g = prev.read_text().split("=", 1)[-1].strip()
            lines.append(f"NINE_TTS_GATE={g}")
    lines += [f"NINE_TTS_AGENT_ID={a.agent}", f"NINE_TTS_AGENT_KEY={key}"]

    env = CFG / f"agent-{a.agent}.env"
    existed = env.exists()
    env.write_text("\n".join(lines) + "\n")
    env.chmod(0o600)

    (CFG / "default-agent").write_text(a.agent + "\n")
    (CFG / "default-agent").chmod(0o600)

    res = {"ok": True, "agent": a.agent, "env_file": str(env),
           "mode": oct(env.stat().st_mode)[-3:], "updated": existed,
           "default_agent": a.agent}

    if a.name:
        (CFG / f"label-{a.agent}").write_text(a.name + "\n")

    # voice cue
    try:
        cue = subprocess.run([sys.executable, str(VC), "ensure-cues", "--force"],
                             capture_output=True, text=True, timeout=120)
        res["cues"] = json.loads(cue.stdout or "{}")
    except Exception as e:  # noqa: BLE001
        res["cues"] = {"ok": False, "error": str(e)}

    # 連線測試（quota 回 JSON，doctor 只回人讀文字）
    q = bridge(["--agent", a.agent, "quota"])
    res["test"] = {k: q.get(k) for k in
                   ("ok", "agent_id", "quota_used", "quota_remain",
                    "agent_quota", "agent_quota_remain", "error") if k in q}
    res["ok"] = bool(q.get("ok")) and res.get("cues", {}).get("ok", True)
    out(res)


# ---------- check ----------

def cmd_check(a):
    r = {"ok": True, "config_dir": str(CFG), "checks": []}
    c = r["checks"]

    def add(name, ok, detail=""):
        c.append({"item": name, "ok": bool(ok), "detail": detail})
        if not ok:
            r["ok"] = False

    add("config dir", CFG.exists(), str(CFG))
    if CFG.exists():
        mode = oct(CFG.stat().st_mode)[-3:]
        add("config dir 權限 700", mode == "700", mode)

    agents = sorted(p.stem.replace("agent-", "") for p in CFG.glob("agent-*.env"))
    add("有 agent env", bool(agents), ", ".join(agents) or "冇")

    bad = []
    for p in CFG.glob("*.env"):
        m = oct(p.stat().st_mode)[-3:]
        if m != "600":
            bad.append(f"{p.name}={m}")
    add("env 全部 600", not bad, "; ".join(bad) or "全部 600")

    dft = CFG / "default-agent"
    add("有 default-agent", dft.exists(), dft.read_text().strip() if dft.exists() else "")

    for s in REQUIRED_SKILLS:
        add(f"skill {s}", (SKILL_ROOT / s / "SKILL.md").exists(), s)

    cue_dir = Path(os.path.expanduser("~/.config/nine-voice-chat/cues"))
    add("voice cue", all((cue_dir / f"{k}.mp3").exists() for k in ("start", "stop")), str(cue_dir))

    vf = CFG / "voice"
    rf = CFG / "rate"
    add("預設 voice", True, (vf.read_text().strip() if vf.exists() else "zh-HK-HiuGaaiNeural"))
    add("預設 rate", True, (rf.read_text().strip() if rf.exists() else "0（原速）"))

    add("player", bool(shutil.which("afplay") or shutil.which("mpv") or shutil.which("ffplay")),
        shutil.which("afplay") or shutil.which("ffplay") or "冇")

    if agents:
        q = bridge(["quota"])
        add("連線／quota", q.get("ok", False),
            f"用 {q.get('quota_used')} / 剩 {q.get('quota_remain')}（F0）")
        r["quota"] = {k: q.get(k) for k in ("agent_id", "quota_used", "quota_remain",
                                            "agent_quota_remain", "month") if k in q}
        r["ok"] = bool(q.get("ok")) and r["ok"]
    out(r)


# ---------- mcp config ----------

def cmd_mcp(a):
    args = ["config"] + (["--agent", a.agent] if a.agent else [])
    out(bridge(args))


# ---------- agents ----------

def cmd_agents(_a):
    rows = []
    for p in sorted(CFG.glob("agent-*.env")):
        d = {}
        for line in p.read_text().splitlines():
            if "=" in line:
                k, v = line.split("=", 1)
                d[k.strip()] = v.strip()
        rows.append({
            "agent": d.get("NINE_TTS_AGENT_ID", p.stem),
            "key": (d.get("NINE_TTS_AGENT_KEY", "")[:6] + "…") if d.get("NINE_TTS_AGENT_KEY") else "",
            "url": d.get("NINE_TTS_URL", ""),
            "gate": "有" if d.get("NINE_TTS_GATE") else "冇",
            "file": str(p),
        })
    out({"ok": True, "count": len(rows), "agents": rows})


def cmd_cue(_a):
    out(json.loads(subprocess.run([sys.executable, str(VC), "ensure-cues", "--force"],
                                  capture_output=True, text=True).stdout or "{}"))


def list_voices() -> list[dict]:
    """bridge 嘅 voices 係人讀文字，呢度轉結構。"""
    if not BRIDGE.exists():
        die(f"搵唔到 bridge：{BRIDGE}")
    r = subprocess.run([sys.executable, str(BRIDGE), "voices"], capture_output=True, text=True)
    rows = []
    for line in (r.stdout or "").splitlines():
        parts = [x.strip() for x in re.split(r"\s{2,}", line.strip()) if x.strip()]
        if len(parts) < 2:
            continue
        name, desc = parts[0], parts[1]
        lang = "粵語" if "粵語" in desc else ("國語" if "國語" in desc else
               ("英文" if "英文" in desc else "?"))
        gender = "女" if "女聲" in desc else ("男" if "男聲" in desc else "?")
        rows.append({"name": name, "lang": lang, "gender": gender,
                     "tone": re.sub(r"^.*?聲（|）$", "", desc) if "（" in desc else "",
                     "desc": desc})
    return rows


def cmd_set_rate(a):
    if not -50 <= a.rate <= 100:
        die("rate 範圍 -50 至 100（10 = 快一成，0 = 原速）")
    CFG.mkdir(parents=True, exist_ok=True)
    f = CFG / "rate"
    f.write_text(f"{a.rate}\n")
    f.chmod(0o600)
    out({"ok": True, "rate": a.rate, "file": str(f),
         "note": "nine-talk 同 recap 即刻跟；兩句預載 cue 唔會變（要重生成）"})


def cmd_voices(_a):
    vf = CFG / "voice"
    cur = vf.read_text().strip() if vf.exists() else "zh-HK-HiuGaaiNeural"
    rows = list_voices()
    rf = CFG / "rate"
    rate = int(rf.read_text().strip()) if rf.exists() else 0
    out({"ok": True, "current": cur, "rate": rate, "count": len(rows), "voices": rows,
         "cantonese_female": [v["name"] for v in rows
                              if v["lang"] == "粵語" and v["gender"] == "女"]})


def cmd_set_voice(a):
    names = [v["name"] for v in list_voices()]
    if a.voice not in names:
        die(f"冇呢把聲：{a.voice}。可用：{', '.join(names)}")
    CFG.mkdir(parents=True, exist_ok=True)
    vf = CFG / "voice"
    vf.write_text(a.voice + "\n")
    vf.chmod(0o600)
    out({"ok": True, "voice": a.voice, "file": str(vf),
         "note": "nine-talk 同 voice-chat recap 即刻跟住用呢把聲；cue 音檔唔會變（想換就重生成）"})


def cmd_preview(a):
    names = [v["name"] for v in list_voices()]
    if a.voice not in names:
        die(f"冇呢把聲：{a.voice}。可用：{', '.join(names)}")
    talk = SKILL_ROOT / "nine-talk" / "scripts" / "talk.py"
    if not talk.exists():
        die(f"搵唔到 nine-talk：{talk}")
    text = a.text or "你好，我係呢把聲。你聽下啱唔啱？"
    r = subprocess.run([sys.executable, str(talk), "say", text, "--voice", a.voice] + (["--fg"] if a.fg else []),
                       capture_output=True, text=True)
    try:
        out({"ok": True, **json.loads(r.stdout)})
    except ValueError:
        die(f"talk 輸出唔係 JSON：{(r.stdout or r.stderr)[:300]}")


def main():
    import argparse

    ap = argparse.ArgumentParser(prog="admin.py", description="nine-tts-mcp 用戶端安裝／管理")
    sub = ap.add_subparsers(dest="cmd", required=True)

    s = sub.add_parser("setup", help="設定一個 agent（只需 id + key）")
    s.add_argument("--agent", required=True)
    s.add_argument("--key", required=True)
    s.add_argument("--gate", default=None)
    s.add_argument("--url", default=None)
    s.add_argument("--name", default=None)
    s.set_defaults(fn=cmd_setup)

    sub.add_parser("check", help="體檢").set_defaults(fn=cmd_check)

    m = sub.add_parser("mcp-config", help="印 MCP client JSON")
    m.add_argument("--agent", default=None)
    m.set_defaults(fn=cmd_mcp)

    sub.add_parser("agents", help="列本機 agent").set_defaults(fn=cmd_agents)
    sub.add_parser("cue", help="重下載 cue").set_defaults(fn=cmd_cue)
    sub.add_parser("voices", help="列語音").set_defaults(fn=cmd_voices)

    r = sub.add_parser("set-rate", help="設定語速（相對百分比）")
    r.add_argument("rate", type=int)
    r.set_defaults(fn=cmd_set_rate)

    v = sub.add_parser("set-voice", help="設定預設語音")
    v.add_argument("voice")
    v.set_defaults(fn=cmd_set_voice)

    pv = sub.add_parser("preview", help="試聽一把聲")
    pv.add_argument("voice")
    pv.add_argument("--text", default=None)
    pv.add_argument("--fg", action="store_true")
    pv.set_defaults(fn=cmd_preview)

    a = ap.parse_args()
    a.fn(a)


if __name__ == "__main__":
    main()
