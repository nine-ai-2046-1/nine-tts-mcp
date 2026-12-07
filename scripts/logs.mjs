#!/usr/bin/env node
// 逐日查呼叫紀錄：邊個 agent、幾時、用咗幾多 quota、輸入文字前 30 字。
// 用法: node scripts/logs.mjs [--date YYYY-MM-DD] [--days 3] [--limit 200]
import { kvGet, kvId, kvList } from "./lib.mjs";

const args = process.argv.slice(2);
function flag(name, fallback) {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
}

const days = Number(flag("days", "1"));
const limit = Number(flag("limit", "200"));
const date = flag("date", "");

const dates = [];
if (date) {
  dates.push(date);
} else {
  for (let i = 0; i < days; i++) {
    const d = new Date(Date.now() - i * 86400_000);
    dates.push(d.toISOString().slice(0, 10));
  }
}

const namespaceId = kvId("TTS_MCP_STATE");
let total = 0;
let shown = 0;

for (const day of dates) {
  const keys = kvList(namespaceId, `log:${day}`);
  if (keys.length === 0) {
    console.log(`\n── ${day} ── （冇紀錄）`);
    continue;
  }
  const entries = [];
  for (const key of keys) {
    const raw = kvGet(namespaceId, key);
    if (!raw) continue;
    try {
      entries.push(JSON.parse(raw));
    } catch {
      /* 壞資料略過 */
    }
  }
  entries.sort((a, b) => String(a.ts).localeCompare(String(b.ts)));
  total += entries.length;
  console.log(`\n── ${day} ── ${entries.length} 次呼叫`);
  console.log(["time", "agent", "chars", "voice", "preview"].join("\t"));
  for (const e of entries) {
    if (shown >= limit) break;
    console.log([String(e.ts).slice(11, 19), e.agentId, e.chars, e.voice, String(e.preview ?? "").slice(0, 40)].join("\t"));
    shown++;
  }
}

console.log(`\n合計 ${total} 次呼叫${shown < total ? `（只顯示頭 ${shown} 條）` : ""}`);