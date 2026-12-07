#!/usr/bin/env bash
# nine-tts-mcp 用戶端安裝器（macOS / Linux）
# 只做兩件事：把 skills/ 放去 .user_skills，然後（如有畀 id+key）跑 admin setup。
#
# 用法:
#   bash install.sh                                  # 只放 skills
#   bash install.sh --dest "<.user_skills 絕對路徑>"
#   bash install.sh --agent sz-opencode --key <48hex> [--gate <48hex>]
#   bash install.sh --check                          # 只做體檢
set -euo pipefail

ROOT="$(cd "$(dirname "$0")" && pwd)"
DEST=""
AGENT=""; KEY=""; GATE=""; DO_CHECK=0

while [[ $# -gt 0 ]]; do
  case "$1" in
    --dest) DEST="$2"; shift 2 ;;
    --agent) AGENT="$2"; shift 2 ;;
    --key) KEY="$2"; shift 2 ;;
    --gate) GATE="$2"; shift 2 ;;
    --check) DO_CHECK=1; shift ;;
    -h|--help) sed -n '2,12p' "$0"; exit 0 ;;
    *) echo "未知參數: $1" >&2; exit 2 ;;
  esac
done

# 自動偵測 skill 根目錄
if [[ -z "$DEST" ]]; then
  for c in \
    "$HOME/Library/Application Support/Doubao/Default/.doubao/agent_mode/workspace/.user_skills" \
    "$HOME/.doubao/agent_mode/workspace/.user_skills"
  do
    if [[ -d "$(dirname "$c")" ]]; then DEST="$c"; break; fi
  done
fi
[[ -n "$DEST" ]] || { echo "搵唔到 .user_skills，請用 --dest 指定" >&2; exit 2; }

mkdir -p "$DEST"
echo "→ skills 目標：$DEST"
for d in "$ROOT"/skills/*/; do
  n="$(basename "$d")"
  mkdir -p "$DEST/$n"
  if command -v rsync >/dev/null; then
    rsync -a --delete --exclude '__pycache__' --exclude '*.pyc' "$d" "$DEST/$n/"
  else
    rm -rf "${DEST:?}/$n"; cp -R "$d" "$DEST/$n"
  fi
  chmod -R u+rw "$DEST/$n" 2>/dev/null || true
  echo "  ✔ $n"
done

ADMIN="$DEST/nine-tts-admin/scripts/admin.py"
chmod +x "$ADMIN" "$DEST/nine-talk/scripts/talk.py" "$DEST/start-voice-chat/scripts/vc.py" 2>/dev/null || true

if [[ -n "$AGENT" && -n "$KEY" ]]; then
  echo "→ 設定 agent $AGENT"
  if [[ -n "$GATE" ]]; then
    python3 "$ADMIN" setup --agent "$AGENT" --key "$KEY" --gate "$GATE"
  else
    python3 "$ADMIN" setup --agent "$AGENT" --key "$KEY"
  fi
fi

if [[ "$DO_CHECK" == "1" || -n "$AGENT" ]]; then
  echo "→ 體檢"
  python3 "$ADMIN" check
fi

cat <<EOF

完成。下一步（照住做）：
  1) 出聲測試：   python3 "$DEST/nine-talk/scripts/talk.py" say "裝好，試一句。"
  2) 開語音模式： python3 "$DEST/start-voice-chat/scripts/vc.py" on
  3) 換聲：       python3 "$ADMIN" voices
EOF
