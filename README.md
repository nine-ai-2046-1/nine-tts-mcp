# nine-tts-mcp

用 Azure Speech 做粵語／國語／英文 TTS 的 **MCP Server**，跑在 Cloudflare Workers。
每個 agent 有自己的 `agent-id` + `api-key`，quota 以**字數**計，音檔限時有效、過期自動由雲端刪走。

- Endpoint：`https://nine-tts-mcp.gee2046.com/mcp`
- 版本：`0.1.0`
- Azure 資源：`f0-speech-eastasia`（F0 免費層，eastasia）

## 一分鐘理解

```
agent ──tts──▶ job_id
agent ──job──▶ pending / in-progress / success + 限時 mp3 連結
agent ──quota──▶ 今個月用咗幾多、仲剩幾多
```

三個 tool 就是三句英文單字，冇其他花巧。合成是**背景跑**：`tts` 即刻回 `job_id`，唔會卡住你的對話。

## 為什麼唔會被人撞爆 quota

三層，任何一層失敗都唔會消耗 Azure 額度：

| 層 | 位置 | 做什麼 |
|---|---|---|
| 1. 邊緣 gate | Cloudflare WAF custom rule | 冇 `x-nine-gate` header → 邊緣直接 403，**唔會入 Worker、唔會扣 quota** |
| 2. 邊緣限流 | Cloudflare rate limiting | 同一 IP + colo 10 秒內超過 60 次 → 封 10 秒 |
| 3. Worker 內 | per-agent 認證 + RPM（Durable Object 計數）+ 月度 quota + 每日總上限 | 錯 key 401、太密 429、超額拒絕並講明多咗幾多字 |

再加：`MAX_TEXT_CHARS` 單次上限、`DAILY_CHAR_CAP` 全服務每日上限、`TTS_DISABLED` 一鍵停機。

## 5 分鐘上手（本機）

```bash
# 1) 拿憑證（跑一次，寫入 ~/.config/nine-tts-mcp/）
node scripts/agent-add.mjs doubao-mac --name "豆包 Mac"
#    → 印出 api-key，並寫 agent-doubao-mac.env（600）

# 2) 載入
set -a; . ~/.config/nine-tts-mcp/agent-doubao-mac.env; set +a

# 3) 打一次
curl -sS https://nine-tts-mcp.gee2046.com/mcp \
  -H 'content-type: application/json' \
  -H 'accept: application/json, text/event-stream' \
  -H "x-nine-gate: $NINE_TTS_GATE" \
  -H "x-nine-agent-id: $NINE_TTS_AGENT_ID" \
  -H "x-nine-agent-key: $NINE_TTS_AGENT_KEY" \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/list","params":{}}'
```

完整端到端自檢：`bash scripts/verify.sh`（44 項，會真的合成一段 13 字的粵語，實測 rpm 429 與 HEAD 探測）。

## MCP client 設定

任何支援「URL + 自訂 header」的 MCP client 都用同一組三條 header。以 JSON 設定為例：

```json
{
  "mcpServers": {
    "nine-tts": {
      "type": "http",
      "url": "https://nine-tts-mcp.gee2046.com/mcp",
      "headers": {
        "x-nine-gate": "<呢部機的 gate>",
        "x-nine-agent-id": "<agent-id>",
        "x-nine-agent-key": "<api-key>"
      }
    }
  }
}
```

> 每部機用**自己的** agent-id 和 gate，唔好幾部機共用同一組。

## Tool 參考

### `tts`

| 參數 | 型別 | 說明 |
|---|---|---|
| `text` | string | 純文字（唔要 SSML），必填 |
| `voice` | string | 可選，預設 `zh-HK-HiuGaaiNeural` |

可選語音：`zh-HK-HiuGaaiNeural`（粵語女聲，預設）、`zh-HK-HiuMaanNeural`（粵語女聲，成熟）、`zh-HK-WanLungNeural`（粵語男聲）、`zh-CN-XiaoxiaoNeural`、`zh-CN-YunxiNeural`、`en-US-JennyNeural`、`en-US-GuyNeural`。

回傳：

```json
{
  "ok": true,
  "job_id": "7cf8d2e2375e4a02b898e3ef80926164",
  "status": "pending",
  "chars": 13,
  "voice": "zh-HK-HiuGaaiNeural",
  "est_seconds": 3,
  "quota_used": 26,
  "quota_remain": 499974,
  "agent_quota_remain": 99974,
  "month": "2026-12",
  "poll_after_ms": 1500,
  "next": "用 job tool 傳 job_id 查狀態；成功後會回一條限時下載連結。"
}
```

### `job`

| 參數 | 說明 |
|---|---|
| `job_id` | `tts` 回傳的 id |

回傳 `status`（`pending` / `in-progress` / `success` / `error`）、`msg`、`download_url`、`download_expires_at`、
`quota_used`、`quota_remain`、`agent_quota_remain`。`error` 時 `isError: true` 並帶 `error_code`。

`download_url` 只在自己 agent 名下有効：別的 agent 拿到 job_id 都查唔到（回 `JOB_NOT_FOUND`）。

### `quota`

無參數。回傳本月 `quota_used`（自己用咗幾多字）、`quota_remain`（整個 F0 今個月仲剩幾多）、
`agent_quota_remain`（自己仲剩幾多）、`daily_used` / `daily_cap`、`max_chars_per_call`。

## Quota 規則（重點，好簡單）

- **1 個字元 = 1 quota**。中文一個字算 1，英文一個字母算 1 — 同 Azure 計法一致，唔使換算。
- 正規化：連續空白壓成 1 個、去掉頭尾空白，所以貼上排版過的文字唔會被空白懲罰。
- 三種上限，任何一個爆都**直接拒絕，唔會合成、唔會扣 quota**：
  - **單次**：1200 字（≈ 4 分鐘語音，合成約 15 秒，安全落在 Worker 30 秒背景預算內）
  - **每個 agent 每月**：預設 100,000 字
  - **全服務每日**：60,000 字（防一個壞 agent 一日燒光整月額度）
  - **F0 每月總量**：500,000 字
- 超額回傳會直接講數：`今次輸入 1250 字，超過單次上限 1200 字，多咗 50 字。`
- 合成失敗（Azure 出錯／超時）**自動退 quota**。

## 多部機

一部機 = 一個 gate + 一個 agent（可以一部機多個 agent，但唔建議共用）。

```bash
# 新機 A：出一個 gate（即時推到 Worker，其他機唔受影響）
scripts/gate-add.sh macbook-air

# 新機 B
scripts/gate-add.sh imac-study

# 每部機各自的 agent
node scripts/agent-add.mjs agent-imac --name "iMac" --quota 50000

# 睇有幾部機 / 幾個 agent
scripts/gate-list.sh
node scripts/agent-list.mjs
```

- 換機／懷疑洩漏：`scripts/gate-add.sh <同一個機名>` 會**輪換**該機 gate（舊值即時失效，其他機照用）。
- 停用某 agent：`node scripts/agent-revoke.mjs <agent-id>`（key 即時失效）；`--delete` 徹底刪。
- 所有機的 gate 都收在 `~/.config/nine-tts-mcp/gates.tsv`（600），只推上 Worker secret `TTS_GATES`（逗號分隔）。

## 維運手冊

| 想做 | 指令 |
|---|---|
| 睇今日誰 call 過、用幾多字、頭 30 字 | `node scripts/logs.mjs --days 1` |
| 睇某日 | `node scripts/logs.mjs --date 2026-12-07` |
| 同 Azure 對帳（官方 SynthesizedCharacters） | `node scripts/azure-usage.mjs` |
| 對帳有差額要修正 | `node scripts/azure-usage.mjs --apply` |
| 加／停 agent | 見上 |
| 換 gate | `scripts/gate-add.sh <機名>` |
| 調上限 | 改 `wrangler.toml` 的 `[vars]` 再 `npx wrangler deploy` |
| 緊急停機 | `npx wrangler deploy --var TTS_DISABLED:true` |
| 健康檢查 | `curl -H "x-nine-gate: $NINE_TTS_GATE" https://nine-tts-mcp.gee2046.com/__health` |

Agent 憑證本身放 KV（**明文**，方便你在 Cloudflare dashboard 自己複製）：
`Workers KV → TTS_AGENTS → agent:<agent-id>`。

> 明文是刻意的取捨：KV 只有你帳戶能讀，而你要能一眼複製 key 去新機。真係要輪換就 `agent-add` 一次。

## 錯誤碼

| code | HTTP | 意思 |
|---|---|---|
| `gate_required` | 403 | 冇帶 `x-nine-gate`（多數是邊緣已擋，見到這個代表 Worker 都唔認） |
| `unauthorized: missing_credentials` | 401 | 少 agent-id 或 key |
| `unauthorized: unknown_agent` | 401 | agent-id 未登記 |
| `unauthorized: agent_disabled` | 401 | agent 已停用 |
| `unauthorized: bad_key` | 401 | key 唔對 |
| `rate_limited` | 429 | 同一 agent 一分鐘內太密（預設 30 次／分鐘，訊息會講幾多秒後可重試）|
| `TEXT_TOO_LONG` | tool error | 超過單次字數上限（附 `over_by`） |
| `EMPTY_TEXT` | tool error | 得空白 |
| `AGENT_QUOTA_EXCEEDED` | tool error | 自己本月配額用完 |
| `F0_QUOTA_EXCEEDED` | tool error | F0 全月額度用完 |
| `DAILY_CAP_EXCEEDED` | tool error | 全服務今日用量到頂 |
| `UNKNOWN_VOICE` | tool error | 語音不在白名單 |
| `JOB_NOT_FOUND` | tool error | job 唔存在／過期／唔屬於你 |
| `UPSTREAM_*` | tool error | Azure 出錯（quota 已退還） |

## 限制

- **KV 免費層每日 1,000 次寫入**：一次 `tts` 約 6 次寫（job 狀態 3 + 音檔 1 + 用量 1 + log 1）→ 約 160 個 job/日。
  個人用足夠；要更高就要開 R2（音檔）＋ Durable Object（狀態），或者升 paid。
- 音檔存在 KV，預設 **1 小時**後由 TTL 自動刪（`AUDIO_TTL_SECONDS`）。KV 單值上限 25 MB，1200 字遠低於此。
- 合成在 `waitUntil` 內跑：Worker 回應後約 30 秒預算，所以單次上限定在 1200 字（實測 1000 字用 15 秒）。
- Azure F0 每月 50 萬字，**UTC 每月 1 號重置**。
- 未開 R2（要另外開通），所以音檔走 KV。

## 目錄

```
src/
  index.ts    HTTP 路由：/mcp、/audio/:id、/__health
  mcp.ts      JSON-RPC + 三個 tool
  auth.ts     gate + per-agent 認證（固定時間比對）
  quota.ts    用量帳本（月／日／agent）
  jobs.ts     job 狀態機 + Azure 合成 + log
  ssml.ts     SSML 組裝、語音白名單、字數計算
  config.ts   參數與 KV TTL
scripts/
  agent-add / agent-list / agent-revoke   憑證管理
  gate-add / gate-list                    一機一 gate
  logs                                   逐日呼叫紀錄
  azure-usage                            同 Azure 官方用量對帳
  verify.sh                              44 項端到端驗證
docs/
  specs/           設計規格
  edge/            WAF 規則權威 JSON
  proof/           驗證原始輸出
```