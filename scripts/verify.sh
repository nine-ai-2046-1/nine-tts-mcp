#!/usr/bin/env bash
# 端到端驗證：三層防護、MCP 協議、三個 tool、quota 計數、限時下載。
# 用法: bash scripts/verify.sh
set -uo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
CFG="$HOME/.config/nine-tts-mcp"
TOML_URL="$(grep -E '^\s*pattern' "$ROOT/wrangler.toml" | head -1 | sed -E 's/.*"(.*)".*/https:\/\/\1/')"

# 主測試用專用 agent（rpm 高，唔會被限流干擾）；冇就用最新一個
if [[ -f "$CFG/agent-verify-suite.env" ]]; then
  AGENT_ENV="$CFG/agent-verify-suite.env"
else
  AGENT_ENV="$(ls -t "$CFG"/agent-*.env 2>/dev/null | head -1 || true)"
fi
if [[ -n "$AGENT_ENV" ]]; then
  set -a; . "$AGENT_ENV"; set +a
fi
BASE_URL="${NINE_TTS_URL:-$TOML_URL}"
GATE="${NINE_TTS_GATE:-$(awk -F'\t' 'NF>=2 && $2!="" {print $2; exit}' "$CFG/gates.tsv" 2>/dev/null)}"
AGENT="${NINE_TTS_AGENT_ID:-}"
KEY="${NINE_TTS_AGENT_KEY:-}"

if [[ -z "$GATE" || -z "$AGENT" || -z "$KEY" ]]; then
  echo "✘ 缺少憑證：要有 $CFG/gates.tsv 同 $CFG/agent-<id>.env" >&2
  exit 2
fi

PASS=0; FAIL=0
ok()   { PASS=$((PASS+1)); printf '  ✔ %s\n' "$1"; }
bad()  { FAIL=$((FAIL+1)); printf '  ✘ %s — %s\n' "$1" "${2:-}"; }
check(){ if [[ "$2" == "$3" ]]; then ok "$1"; else bad "$1" "expected [$3] got [$2]"; fi; }

jget() { python3 -c '
import json,sys
try:
    d=json.load(sys.stdin)
except Exception:
    print("__PARSE_ERROR__"); raise SystemExit
for p in sys.argv[1].split("."):
    if p=="": continue
    if isinstance(d,list):
        try: d=d[int(p)]
        except Exception: print("__MISSING__"); raise SystemExit
    elif isinstance(d,dict) and p in d: d=d[p]
    else: print("__MISSING__"); raise SystemExit
print(d if not isinstance(d,(dict,list)) else json.dumps(d,ensure_ascii=False))
' "$1"; }

rpc() { # method, params_json
  local method="$1" params="${2:-'{}'}"
  curl -sS --max-time 60 -X POST "$BASE_URL/mcp" \
    -H 'content-type: application/json' \
    -H 'accept: application/json, text/event-stream' \
    -H "x-nine-gate: $GATE" \
    -H "x-nine-agent-id: $AGENT" \
    -H "x-nine-agent-key: $KEY" \
    -d "{\"jsonrpc\":\"2.0\",\"id\":7,\"method\":\"$method\",\"params\":$params}"
}

tool() { rpc tools/call "$(python3 "$ROOT/scripts/rpcjson.py" "$1" "${2:-}")"; }

status_of() { curl -sS -o /dev/null -w '%{http_code}' --max-time 30 "$@"; }

echo "== 目標: $BASE_URL   agent: $AGENT =="

echo
echo "[1] 邊緣／Worker gate"
check "冇 gate → 403" "$(status_of -X POST "$BASE_URL/mcp" -H 'content-type: application/json' -d '{}')" "403"
check "錯 gate → 403" "$(status_of -X POST "$BASE_URL/mcp" -H 'x-nine-gate: deadbeef' -H 'content-type: application/json' -d '{}')" "403"
check "health 有 gate → 200" "$(status_of "$BASE_URL/__health" -H "x-nine-gate: $GATE")" "200"
check "health 冇 gate → 403" "$(status_of "$BASE_URL/__health")" "403"
check "health.version 有值" "$(curl -sS "$BASE_URL/__health" -H "x-nine-gate: $GATE" | jget version | grep -cE '^[0-9]')" "1"

echo
echo "[2] per-agent 認證"
check "冇 agent header → 401" "$(status_of -X POST "$BASE_URL/mcp" -H "x-nine-gate: $GATE" -H 'content-type: application/json' -d '{}')" "401"
check "錯 key → 401" "$(status_of -X POST "$BASE_URL/mcp" -H "x-nine-gate: $GATE" -H "x-nine-agent-id: $AGENT" -H 'x-nine-agent-key: wrong' -H 'content-type: application/json' -d '{}')" "401"
check "不存在 agent → 401" "$(status_of -X POST "$BASE_URL/mcp" -H "x-nine-gate: $GATE" -H 'x-nine-agent-id: no-such' -H 'x-nine-agent-key: x' -H 'content-type: application/json' -d '{}')" "401"

echo
echo "[3] MCP 協議"
INIT="$(rpc initialize '{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"verify","version":"1"}}')"
check "initialize serverInfo.name" "$(echo "$INIT" | jget result.serverInfo.name)" "nine-tts-mcp"
check "initialize protocolVersion" "$(echo "$INIT" | jget result.protocolVersion)" "2025-06-18"
check "GET /mcp → 405" "$(status_of "$BASE_URL/mcp" -H "x-nine-gate: $GATE" -H "x-nine-agent-id: $AGENT" -H "x-nine-agent-key: $KEY")" "405"
check "壞 JSON → 400" "$(status_of -X POST "$BASE_URL/mcp" -H "x-nine-gate: $GATE" -H "x-nine-agent-id: $AGENT" -H "x-nine-agent-key: $KEY" -H 'content-type: application/json' -d '{oops')" "400"
check "notification → 202" "$(status_of -X POST "$BASE_URL/mcp" -H 'content-type: application/json' -H "x-nine-gate: $GATE" -H "x-nine-agent-id: $AGENT" -H "x-nine-agent-key: $KEY" -d '{"jsonrpc":"2.0","method":"notifications/initialized"}')" "202"

TOOLS="$(rpc tools/list '{}')"
check "tools/list 有 3 個 tool" "$(echo "$TOOLS" | python3 -c 'import json,sys; print(len(json.load(sys.stdin)["result"]["tools"]))')" "3"
check "tool 名齊全" "$(echo "$TOOLS" | python3 -c 'import json,sys; print(",".join(sorted(t["name"] for t in json.load(sys.stdin)["result"]["tools"])))')" "job,quota,tts"
check "未知 method → -32601" "$(rpc no/such '{}' | jget error.code)" "-32601"
check "未知 tool → -32602" "$(rpc tools/call '{"name":"nope","arguments":{}}' | jget error.code)" "-32602"

echo
echo "[4] quota tool"
Q1="$(tool quota '{}')"
USED1="$(echo "$Q1" | jget result.structuredContent.quota_used)"
check "quota_used 係數字" "$(echo "${USED1:-x}" | grep -cE '^[0-9]+$')" "1"
check "quota_remain 係數字" "$(echo "$Q1" | jget result.structuredContent.quota_remain | grep -cE '^[0-9]+$')" "1"
check "f0_limit = 500000" "$(echo "$Q1" | jget result.structuredContent.f0_limit)" "500000"
[[ "$USED1" =~ ^[0-9]+$ ]] || USED1=0

echo
echo "[5] tts → job → 下載"
TEXT="今日天氣好好，一齊去飲茶。"
TTS="$(tool tts "$(python3 -c 'import json,sys; print(json.dumps({"text":sys.argv[1]},ensure_ascii=False))' "$TEXT")")"
JOB_ID="$(echo "$TTS" | jget result.structuredContent.job_id)"
if [[ "$JOB_ID" =~ ^[a-f0-9]{32}$ ]]; then ok "tts 回 job_id ($JOB_ID)"; else bad "tts 回 job_id" "$(echo "$TTS" | head -c 300)"; fi
check "chars 計得正確（13 字）" "$(echo "$TTS" | jget result.structuredContent.chars)" "13"

DL=""; STATUS=""
for _ in $(seq 1 20); do
  J="$(tool job "$(python3 -c 'import json,sys; print(json.dumps({"job_id":sys.argv[1]}))' "$JOB_ID")")"
  STATUS="$(echo "$J" | jget result.structuredContent.status)"
  DL="$(echo "$J" | jget result.structuredContent.download_url)"
  [[ "$STATUS" == "success" || "$STATUS" == "error" ]] && break
  sleep 1
done
check "job 最終 status = success" "$STATUS" "success"
if [[ "$DL" == http* ]]; then ok "有 download_url"; else bad "有 download_url" "$DL"; fi

AUDIO_TMP="$(mktemp -t nine-tts).mp3"
CODE="$(curl -sS -o "$AUDIO_TMP" -w '%{http_code}|%{content_type}|%{size_download}' --max-time 60 "$DL")"
check "下載 → 200" "$(echo "$CODE" | cut -d'|' -f1)" "200"
check "content-type = audio/mpeg" "$(echo "$CODE" | cut -d'|' -f2)" "audio/mpeg"
SIZE="$(echo "$CODE" | cut -d'|' -f3)"
if [[ "${SIZE:-0}" -gt 2000 ]]; then ok "音檔大小 ${SIZE} bytes"; else bad "音檔大小" "$SIZE"; fi
if file "$AUDIO_TMP" | grep -qi 'Audio\|MPEG\|ID3'; then ok "檔案係真 mp3"; else bad "檔案係真 mp3" "$(file "$AUDIO_TMP")"; fi

# HEAD 探測：好多 player / 下載器 / CDN 會先問 HEAD，唔支援就會當檔案唔存在
HDR="$(curl -sSI --max-time 30 "$DL" | tr -d '\r')"
check "HEAD 探測 → 200" "$(echo "$HDR" | head -1 | awk '{print $2}')" "200"
check "HEAD content-type = audio/mpeg" "$(echo "$HDR" | awk -F': ' 'tolower($1)=="content-type"{print $2}')" "audio/mpeg"
check "HEAD 帶 .mp3 檔名" "$(echo "$HDR" | grep -c 'filename="nine-tts-.*\.mp3"')" "1"

echo
echo "[6] 下載保護"
BAD_TOKEN="$(python3 - "$DL" <<'PY'
import sys, urllib.parse as u
p = u.urlparse(sys.argv[1])
print(p.scheme + "://" + p.netloc + p.path + "?t=deadbeef")
PY
)"
check "錯 token → 403" "$(status_of "$BAD_TOKEN")" "403"
check "冇 token → 401" "$(status_of "${DL%%\?*}")" "401"
check "不存在 job → 404" "$(status_of "$BASE_URL/audio/0123456789abcdef0123456789abcdef?t=x")" "404"
check "亂咁嘅 id → 400" "$(status_of "$BASE_URL/audio/xyz?t=x")" "400"

echo
echo "[7] 輸入限制"
check "空白文字 → EMPTY_TEXT" "$(tool tts '{"text":"   "}' | jget result.structuredContent.code)" "EMPTY_TEXT"
LONG="$(tool tts "$(python3 -c 'import json; print(json.dumps({"text":"字"*1250}))')")"
check "超字數 → TEXT_TOO_LONG" "$(echo "$LONG" | jget result.structuredContent.code)" "TEXT_TOO_LONG"
check "講明多咗 50 字" "$(echo "$LONG" | jget result.structuredContent.over_by)" "50"
check "max_chars_per_call = 1200" "$(echo "$LONG" | jget result.structuredContent.max_chars_per_call)" "1200"
check "未知語音 → UNKNOWN_VOICE" "$(tool tts '{"text":"hi","voice":"evil-voice"}' | jget result.structuredContent.code)" "UNKNOWN_VOICE"
check "未知 job → JOB_NOT_FOUND" "$(tool job '{"job_id":"00000000000000000000000000000000"}' | jget result.structuredContent.code)" "JOB_NOT_FOUND"

echo
echo "[8] quota 真係有扣"
Q2="$(tool quota '{}')"
USED2="$(echo "$Q2" | jget result.structuredContent.quota_used)"
[[ "$USED2" =~ ^[0-9]+$ ]] || USED2=0
if [[ "$USED2" -ge $((USED1 + 13)) ]]; then ok "quota_used 由 $USED1 升到 $USED2"; else bad "quota 冇增加" "$USED1 → $USED2"; fi

echo
echo "[9] per-agent RPM 限流（Durable Object）"
RL_ENV="$CFG/agent-rl-probe.env"
if [[ -f "$RL_ENV" ]]; then
  (
    set -a; . "$RL_ENV"; set +a
    for i in 1 2 3 4 5; do
      curl -sS -o /dev/null -w '%{http_code}\n' -X POST "$BASE_URL/mcp" \
        -H 'content-type: application/json' \
        -H "x-nine-gate: $GATE" \
        -H "x-nine-agent-id: $NINE_TTS_AGENT_ID" \
        -H "x-nine-agent-key: $NINE_TTS_AGENT_KEY" \
        -d '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"quota","arguments":{}}}'
    done
  ) > /tmp/tts-rl.$$ 2>/dev/null
  N429="$(grep -c '^429$' /tmp/tts-rl.$$ || true)"
  N200="$(grep -c '^200$' /tmp/tts-rl.$$ || true)"
  # 60 秒窗口內最多放行 rpm(=3) 次；窗口未完時可能一次都唔放行，故用 <= 判斷
  if [[ "${N200:-0}" -le 3 ]]; then ok "5 次之內最多 3 次放行（實際 ${N200} 次）"; else bad "限流失效" "200 次數 ${N200}"; fi
  if [[ "${N429:-0}" -ge 1 ]]; then ok "超過 rpm 後回 429（${N429} 次）"; else bad "冇 429" "codes: $(tr '\n' ' ' < /tmp/tts-rl.$$)"; fi
  rm -f /tmp/tts-rl.$$
else
  bad "缺少 agent-rl-probe.env" "跳過限流測試"
fi

echo
echo "[10] 語速 rate（v0.3.0）"
check "rate=10 原樣回傳" "$(tool tts '{"text":"語速測試一句","rate":10}' | jget result.structuredContent.rate)" "10"
check "超範圍 rate=999 夾到 100" "$(tool tts '{"text":"語速夾上限","rate":999}' | jget result.structuredContent.rate)" "100"
check "低於範圍 rate=-99 夾到 -50" "$(tool tts '{"text":"語速夾下限","rate":-99}' | jget result.structuredContent.rate)" "-50"

echo
echo "== PASS=$PASS FAIL=$FAIL =="
[[ "$FAIL" -eq 0 ]] || exit 1