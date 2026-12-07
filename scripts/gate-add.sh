#!/usr/bin/env bash
# 新增／更新一部機的 gate（一機一值），並即時推上 Worker secret TTS_GATES。
# 用法: scripts/gate-add.sh <機名>   例: scripts/gate-add.sh macbook-air
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
CFG="$HOME/.config/nine-tts-mcp"
GATES="$CFG/gates.tsv"
mkdir -p "$CFG"; chmod 700 "$CFG"

MACHINE="${1:-}"
if [[ -z "$MACHINE" ]]; then
  echo "用法: scripts/gate-add.sh <機名>" >&2
  exit 2
fi

if ! [[ "$MACHINE" =~ ^[a-z0-9][a-z0-9._-]*$ ]]; then
  echo "機名只准 a-z 0-9 . _ -" >&2
  exit 2
fi

touch "$GATES"; chmod 600 "$GATES"

GATE="$(openssl rand -hex 24)"

if grep -q "^${MACHINE}	" "$GATES" 2>/dev/null; then
  # 換新值（舊值即時失效）
  TMP="$(mktemp)"
  awk -F'\t' -v m="$MACHINE" -v g="$GATE" 'BEGIN{OFS="\t"} $1==m{print m,g; next} {print}' "$GATES" > "$TMP"
  mv "$TMP" "$GATES"
  echo "↻ 已輪換 $MACHINE 的 gate"
else
  printf '%s\t%s\n' "$MACHINE" "$GATE" >> "$GATES"
  echo "✔ 已新增 $MACHINE"
fi

ALL="$(awk -F'\t' 'NF>=2 && $2!="" {printf "%s%s", (n++?",":""), $2}' "$GATES")"

cd "$ROOT"
printf '%s' "$ALL" | npx wrangler secret put TTS_GATES >/dev/null
echo "✔ 已推送 TTS_GATES（共 $(awk -F'\t' 'NF>=2' "$GATES" | wc -l | tr -d ' ') 部機）"

# 本機用檔：記住這部機的 gate
printf 'export NINE_TTS_GATE=%s\n' "$GATE" > "$CFG/gate-${MACHINE}.env"
chmod 600 "$CFG/gate-${MACHINE}.env"
echo "  本機: $CFG/gate-${MACHINE}.env"
echo "  gate: $GATE"