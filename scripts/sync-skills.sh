#!/usr/bin/env bash
# 把 .user_skills 內 6 個相關 skill 同步入 repo/skills（單一來源 = .user_skills）。
# 用法：
#   scripts/sync-skills.sh pull     # .user_skills -> repo/skills
#   scripts/sync-skills.sh push     # repo/skills -> .user_skills（新機安裝用）
# 可用 SKILLS_SRC 指定來源目錄。
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
SRC="${SKILLS_SRC:-$HOME/Library/Application Support/Doubao/Default/.doubao/agent_mode/workspace/.user_skills}"
DST="$ROOT/skills"
MODE="${1:-pull}"

NAMES=(nine-tts-mcp nine-talk start-voice-chat stop-voice-chat nine-tts-admin nine-voice)

case "$MODE" in
  pull) FROM="$SRC"; TO="$DST" ;;
  push) FROM="$DST"; TO="$SRC" ;;
  *) echo "用法: $0 {pull|push}" >&2; exit 2 ;;
esac

[[ -d "$FROM" ]] || { echo "搵唔到來源：$FROM" >&2; exit 2; }
mkdir -p "$TO"

for n in "${NAMES[@]}"; do
  [[ -d "$FROM/$n" ]] || { echo "跳過（冇）：$n" >&2; continue; }
  mkdir -p "$TO/$n"
  if command -v rsync >/dev/null; then
    rsync -a --delete --exclude '__pycache__' --exclude '*.pyc' "$FROM/$n/" "$TO/$n/"
  else
    rm -rf "$TO/$n"; cp -R "$FROM/$n" "$TO/$n"
  fi
  echo "✔ $n"
done

echo "完：$FROM → $TO"
