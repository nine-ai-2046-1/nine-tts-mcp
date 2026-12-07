#!/usr/bin/env bash
# 列出所有機的 gate（只顯示頭 8 位，避免截圖洩漏）。
set -euo pipefail
CFG="$HOME/.config/nine-tts-mcp"
GATES="$CFG/gates.tsv"

if [[ ! -f "$GATES" ]]; then
  echo "（未有 gates.tsv）"
  exit 0
fi

printf '%-20s %s\n' "machine" "gate(前8)"
awk -F'\t' 'NF>=2 && $2!="" {printf "%-20s %s…\n", $1, substr($2,1,8)}' "$GATES"
echo
echo "全部 gate 都收在 ${GATES}（600）。要換機：scripts/gate-add.sh <機名> 會即時輪換。"