#!/usr/bin/env python3
"""nine-tts-mcp 的本地 bridge：用 Python 標準庫直接打 MCP（JSON-RPC 2.0）endpoint。

點解要 bridge：nine-tts-mcp 係 remote Streamable-HTTP MCP server，唔係每個 Agent
runtime 都原生支援 remote MCP，用呢個腳本就一定 call 得通。

用法：
  tts_mcp.py tts "要讀出嚟嘅文字" [--voice zh-HK-HiuGaaiNeural] [--wait 60]
  tts_mcp.py job <job_id> [--wait 60]
  tts_mcp.py quota
  tts_mcp.py voices
  tts_mcp.py config          # 印 MCP client 安裝設定（http 版 + stdio 版）
  tts_mcp.py doctor          # 檢查憑證同連線

憑證（三個地方搵，先到先用）：
  1. 環境變數 NINE_TTS_URL / NINE_TTS_GATE / NINE_TTS_AGENT_ID / NINE_TTS_AGENT_KEY
  2. --agent <id> → ~/.config/nine-tts-mcp/agent-<id>.env
  3. ~/.config/nine-tts-mcp/agent-*.env（只有一個就用佢）
  gate 另外可以 fallback 去 ~/.config/nine-tts-mcp/gates.tsv 第一行。
"""
from __future__ import annotations

import argparse
import glob
import ssl
import json
import os
import sys
import time
import urllib.error
import urllib.request

CONFIG_DIR = os.path.expanduser("~/.config/nine-tts-mcp")
DEFAULT_URL = "https://nine-tts-mcp.gee2046.com"
TIMEOUT = 90
UA = "nine-tts-mcp-bridge/1.0 (+https://nine-tts-mcp.gee2046.com)"


# ── 憑證 ────────────────────────────────────────────────────────────────
def parse_env_file(path: str) -> dict:
    out = {}
    try:
        with open(path, "r", encoding="utf-8") as fh:
            for line in fh:
                line = line.strip()
                if not line or line.startswith("#") or "=" not in line:
                    continue
                if line.startswith("export "):
                    line = line[7:]
                k, v = line.split("=", 1)
                out[k.strip()] = v.strip().strip('"').strip("'")
    except OSError:
        pass
    return out


def load_creds(agent: str | None) -> dict:
    creds = {
        "url": os.environ.get("NINE_TTS_URL", ""),
        "gate": os.environ.get("NINE_TTS_GATE", ""),
        "agent_id": os.environ.get("NINE_TTS_AGENT_ID", ""),
        "agent_key": os.environ.get("NINE_TTS_AGENT_KEY", ""),
    }
    if not (creds["agent_id"] and creds["agent_key"]):
        path = None
        if agent:
            path = os.path.join(CONFIG_DIR, f"agent-{agent}.env")
        else:
            # 有 default-agent 檔就用佢（一部機一個預設 agent）
            default_file = os.path.join(CONFIG_DIR, "default-agent")
            default_id = ""
            try:
                with open(default_file, "r", encoding="utf-8") as fh:
                    default_id = fh.read().strip()
            except OSError:
                pass
            if default_id:
                path = os.path.join(CONFIG_DIR, f"agent-{default_id}.env")
            if not path or not os.path.exists(path):
                found = sorted(glob.glob(os.path.join(CONFIG_DIR, "agent-*.env")))
                if len(found) == 1:
                    path = found[0]
                elif len(found) > 1:
                    names = ", ".join(os.path.basename(q)[6:-4] for q in found)
                    die(
                        f"有多個 agent 憑證（{names}），請用 --agent <id> 指定，"
                        f"或者寫個 {CONFIG_DIR}/default-agent 檔放 agent id"
                    )
        if path:
            f = parse_env_file(path)
            for k_src, k_dst in (
                ("NINE_TTS_URL", "url"),
                ("NINE_TTS_GATE", "gate"),
                ("NINE_TTS_AGENT_ID", "agent_id"),
                ("NINE_TTS_AGENT_KEY", "agent_key"),
            ):
                if not creds[k_dst] and f.get(k_src):
                    creds[k_dst] = f[k_src]

    if not creds["gate"]:
        tsv = os.path.join(CONFIG_DIR, "gates.tsv")
        try:
            with open(tsv, "r", encoding="utf-8") as fh:
                for line in fh:
                    parts = line.strip().split("\t")
                    if len(parts) >= 2 and parts[1].strip():
                        creds["gate"] = parts[1].strip()
                        break
        except OSError:
            pass

    creds["url"] = (creds["url"] or DEFAULT_URL).rstrip("/")
    missing = [k for k in ("gate", "agent_id", "agent_key") if not creds[k]]
    if missing:
        die(
            "缺少憑證：" + ", ".join(missing) + "\n"
            f"請設定環境變數，或者放一份 {CONFIG_DIR}/agent-<id>.env"
        )
    return creds


def die(msg: str, code: int = 2):
    print(msg, file=sys.stderr)
    raise SystemExit(code)


# ── MCP 呼叫 ────────────────────────────────────────────────────────────
class Mcp:
    def __init__(self, creds: dict):
        self.url = creds["url"] + "/mcp"
        # Cloudflare 會用 1010 擋 Python-urllib 預設 UA，一定要帶正常 UA
        self.headers = {
            "user-agent": UA,
            "content-type": "application/json",
            "accept": "application/json, text/event-stream",
            "x-nine-gate": creds["gate"],
            "x-nine-agent-id": creds["agent_id"],
            "x-nine-agent-key": creds["agent_key"],
        }
        self._id = 0

    def call(self, name: str, arguments: dict, retry_on_429: bool = True, attempt: int = 1) -> dict:
        self._id += 1
        body = json.dumps(
            {
                "jsonrpc": "2.0",
                "id": self._id,
                "method": "tools/call",
                "params": {"name": name, "arguments": arguments},
            }
        ).encode()
        req = urllib.request.Request(self.url, data=body, headers=self.headers, method="POST")
        try:
            with urllib.request.urlopen(req, timeout=TIMEOUT) as resp:
                payload = json.loads(resp.read().decode())
        except urllib.error.HTTPError as e:
            raw = e.read().decode(errors="replace")
            if e.code == 429 and retry_on_429:
                wait = 10
                try:
                    msg = json.loads(raw)["error"]["message"]
                    print(f"⏳ {msg}，{wait}s 後重試…", file=sys.stderr)
                except Exception:
                    print(f"⏳ 429 rate_limited，{wait}s 後重試…", file=sys.stderr)
                time.sleep(wait)
                return self.call(name, arguments, retry_on_429=False, attempt=attempt)
            if e.code == 403 and "cloudflare" in raw.lower():
                die("403：邊緣 WAF 擋咗，通常係漏咗 x-nine-gate header（或者 gate 值錯／已輪換）", 3)
            die(f"HTTP {e.code}：{raw[:400]}", 3)
        except urllib.error.URLError as e:
            # 偶發 SSL EOF／連線中斷：重試 2 次再放棄
            if attempt < 3:
                time.sleep(1.5 * attempt)
                return self.call(name, arguments, retry_on_429, attempt + 1)
            die(f"連唔到 {self.url}：{e.reason}", 3)
        except ssl.SSLError as e:
            if attempt < 3:
                time.sleep(1.5 * attempt)
                return self.call(name, arguments, retry_on_429, attempt + 1)
            die(f"SSL 錯誤：{e}", 3)

        if "error" in payload:
            die(f"MCP error {payload['error'].get('code')}：{payload['error'].get('message')}", 3)
        result = payload.get("result", {})
        if result.get("isError"):
            text = "".join(c.get("text", "") for c in result.get("content", []))
            die(f"tool error：{text}", 3)
        return result.get("structuredContent") or {}


# ── 指令 ────────────────────────────────────────────────────────────────
def cmd_tts(mcp: Mcp, args):
    params = {"text": args.text}
    if args.voice:
        params["voice"] = args.voice
    if getattr(args, "rate", None) is not None:
        params["rate"] = args.rate
    out = mcp.call("tts", params)
    print(json.dumps(out, ensure_ascii=False, indent=2))
    if out.get("job_id") and args.wait > 0:
        print("\n⏳ 等合成…", file=sys.stderr)
        cmd_job(mcp, argparse.Namespace(job_id=out["job_id"], wait=args.wait))


def cmd_job(mcp: Mcp, args):
    deadline = time.time() + args.wait
    delay = 2.0
    while True:
        out = mcp.call("job", {"job_id": args.job_id})
        status = out.get("status", "?")
        if status in ("success", "error"):
            print(json.dumps(out, ensure_ascii=False, indent=2))
            return
        if time.time() >= deadline:
            print(json.dumps(out, ensure_ascii=False, indent=2))
            print(f"\n⏳ 仍然 {status}，可以再 call：tts_mcp.py job {args.job_id}", file=sys.stderr)
            return
        time.sleep(delay)
        delay = min(delay * 1.5, 8.0)


def cmd_quota(mcp: Mcp, _args):
    print(json.dumps(mcp.call("quota", {}), ensure_ascii=False, indent=2))


VOICES = {
    "zh-HK-HiuGaaiNeural": "粵語 女聲（預設，活潑）",
    "zh-HK-HiuMaanNeural": "粵語 女聲（成熟）",
    "zh-HK-WanLungNeural": "粵語 男聲",
    "zh-CN-XiaoxiaoNeural": "國語 女聲",
    "zh-CN-YunxiNeural": "國語 男聲",
    "en-US-JennyNeural": "英文 女聲",
    "en-US-GuyNeural": "英文 男聲",
}


def cmd_voices(_mcp, _args):
    for k, v in VOICES.items():
        print(f"{k:28s} {v}")


def cmd_config(creds: dict, _args):
    http_cfg = {
        "mcpServers": {
            "nine-tts": {
                "type": "http",
                "url": creds["url"] + "/mcp",
                "headers": {
                    "x-nine-gate": creds["gate"],
                    "x-nine-agent-id": creds["agent_id"],
                    "x-nine-agent-key": creds["agent_key"],
                },
            }
        }
    }
    stdio_cfg = {
        "mcpServers": {
            "nine-tts": {
                "command": "npx",
                "args": [
                    "-y",
                    "mcp-remote",
                    creds["url"] + "/mcp",
                    "--header",
                    f"x-nine-gate:{creds['gate']}",
                    "--header",
                    f"x-nine-agent-id:{creds['agent_id']}",
                    "--header",
                    f"x-nine-agent-key:{creds['agent_key']}",
                ],
            }
        }
    }
    print("/* 支援 remote HTTP MCP 嘅 client（Claude Desktop / Cursor / 豆包 等） */")
    print(json.dumps(http_cfg, ensure_ascii=False, indent=2))
    print("\n/* 只支援 stdio 嘅 client：用 mcp-remote 做代理 */")
    print(json.dumps(stdio_cfg, ensure_ascii=False, indent=2))


def cmd_doctor(creds: dict, _args):
    print(f"url       {creds['url']}")
    print(f"agent_id  {creds['agent_id']}")
    print(f"gate      {creds['gate'][:8]}…（{len(creds['gate'])} 字）")
    print(f"api_key   {creds['agent_key'][:6]}…（{len(creds['agent_key'])} 字）")
    req = urllib.request.Request(
        creds["url"] + "/__health", headers={"x-nine-gate": creds["gate"], "user-agent": UA}
    )
    try:
        with urllib.request.urlopen(req, timeout=20) as resp:
            health = json.loads(resp.read().decode())
        print(f"health    ok  version={health.get('version')} gates={health.get('gates')}")
    except Exception as e:
        die(f"health 失敗：{e}", 3)
    mcp = Mcp(creds)
    q = mcp.call("quota", {})
    print(f"quota     已用 {q.get('quota_used')} / 剩 {q.get('quota_remain')}")
    print("✅ 一切正常")


def main():
    p = argparse.ArgumentParser(description="nine-tts-mcp bridge")
    p.add_argument("--agent", help="用哪個 agent 憑證（預設：唯一一個 agent-*.env）")
    sub = p.add_subparsers(dest="cmd", required=True)

    t = sub.add_parser("tts", help="文字轉語音，回 job_id")
    t.add_argument("text")
    t.add_argument("--voice", default=None)
    t.add_argument("--rate", type=int, default=None,
                   help="語速相對百分比（-50 至 100）：10 = 快一成，-10 = 慢一成，0 = 原速")
    t.add_argument("--wait", type=int, default=60, help="合成後等幾秒（0 = 唔等）")
    t.set_defaults(func=cmd_tts)

    j = sub.add_parser("job", help="查 job 狀態同下載連結")
    j.add_argument("job_id")
    j.add_argument("--wait", type=int, default=0)
    j.set_defaults(func=cmd_job)

    sub.add_parser("quota", help="查 quota").set_defaults(func=cmd_quota)
    sub.add_parser("voices", help="列可用語音（本機靜態清單）").set_defaults(func=cmd_voices)
    sub.add_parser("config", help="印 MCP client 設定").set_defaults(func=cmd_config)
    sub.add_parser("doctor", help="檢查憑證與連線").set_defaults(func=cmd_doctor)

    args = p.parse_args()
    if args.func is cmd_voices:
        cmd_voices(None, args)
        return
    creds = load_creds(args.agent)
    if args.func in (cmd_config, cmd_doctor):
        args.func(creds, args)
    else:
        args.func(Mcp(creds), args)


if __name__ == "__main__":
    main()
