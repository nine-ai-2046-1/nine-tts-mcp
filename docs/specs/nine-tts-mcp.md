# nine-tts-mcp 設計規格

## 目標

給 agent 一個受控的 Azure Speech TTS 通道，做到：

1. MCP tool 介面（`tts` / `job` / `quota`），agent 唔需要識 Azure REST。
2. 每個 agent 獨立憑證，出事可以只停一個。
3. quota 以字數計，超額**在呼叫 Azure 之前**就拒絕，唔會偷偷燒錢。
4. 有呼叫紀錄，可以事後查「誰、幾時、用幾多、講咗咩」。
5. 音檔限時存在，過期由儲存層自動刪。

## 架構

```
agent ─ HTTP ─▶ Cloudflare 邊緣
                 ├─ WAF custom rule：冇 x-nine-gate → 403（不進 Worker）
                 ├─ Rate limiting：60 req / 10s per (ip.src, colo) → 封 10s
                 └─ Worker: nine-tts-mcp
                      ├─ gate 驗證（TTS_GATES，逗號分隔多機）
                      ├─ agent 認證（KV: agent:<id> → 明文 key）
                      ├─ per-agent RPM（Durable Object，強一致計數）
                      ├─ tts → 檢查字數 → reserve quota → 建 job → waitUntil 合成
                      ├─ job → 讀 job 狀態 + 限時下載 URL
                      └─ quota → 讀本月帳本
                            Azure Speech TTS (eastasia, F0)
```

## 為什麼是這個形狀

### job + 輪詢，而不是同步回 mp3

Azure 合成 1000 字要用 15 秒，Worker 的 `waitUntil` 只有約 30 秒預算。
如果同步回傳，MCP client 會等十幾秒甚至超時，而且長文字一定失敗。
所以 `tts` 只做「驗證 + 落帳 + 建 job」，合成在背景跑，agent 用 `job` 輪詢。

### 單次上限 1200 字

實測（2026-12-07，eastasia）：

| 字數 | 合成耗時 | 音檔大小 |
|---|---|---|
| 500 | 9.4s | 0.9 MB |
| 1000 | 15.0s | 1.8 MB |
| 2500 | 41.6s | 4.5 MB |

2500 字已經超 30 秒預算，worker 會被砍，job 卡在 in-progress。
取 1200 字留約一倍餘裕（≈ 4 分鐘語音、約 2 MB）。要更長就分段呼叫，比拉長上限安全。

### 音檔放 KV，不放 R2

R2 未在帳戶啟用（要另外開通），KV 已可用。
KV 單值 25 MB、支援 `expirationTtl`，正好滿足「限時存在、過期自動刪」。
代價是免費層每日 1,000 次寫入 → 約 160 job/日，已寫入 README 限制。

### quota = 字數，不自建 token 換算

Azure 就是按字元收費（F0：每月 500,000 字元）。
直接 1 字元 = 1 quota，用戶看得到「用咗 26 字 / 仲有 499,974 字」，唔需要理解任何換算率。

正規化規則（`ssml.ts`）：CRLF→LF、連續空格／Tab 壓成 1、去頭尾空白、3 個以上連續換行壓成 2。
這樣貼上排版文字不會被空白懲罰，同時貼近 Azure 計法。

### 先 reserve 再合成，失敗 refund

讀改寫 KV 冇原子性，所以策略是「寧願保守」：
先扣、後合成；失敗即 refund（`job.refunded` 旗標防止重複退）。
最壞情況是 crash 導致 quota 少退，而不是超支。

### 認證：明文 key + 固定時間比對

用戶要求能在 dashboard 一眼複製 key，所以 KV 存明文（不做 hash）。
補償措施：
- 比對前先 SHA-256，再逐 byte XOR（固定時間），避免時間側通道。
- 未知 agent-id 都照跑一次 hash，令「冇呢個 id」和「key 錯」回應時間一致。
- 邊緣 gate + 限流在前面，真正的暴力嘗試打不到 Worker。

### gate 與 agent 分開

- **gate**：一部機一個，代表「這部機有權進來」。洩漏了只需輪換該機。
- **agent**：一個身分，代表「誰在用、quota 算誰的」。

兩者分開之後，換機（換 gate）不會影響 quota 歷史，換 agent 也不會影響其他機。

## job 狀態機

```
pending ──(worker 開始合成)──▶ in-progress ──▶ success
   └─────────────────────────▶ error   （Azure 出錯／超時／空音檔；已 refund）
```

- `pending` / `in-progress` 超過 120 秒會被 `job` tool 標示「可能已中斷」，但不會自動 refund（避免雙重退款）。
- 2020 秒 upstream timeout 設計成趕在 Worker 30 秒砍線之前收工，所以中斷是罕見情況。

## 資料佈局（KV: TTS_MCP_STATE）

| key | 內容 | TTL |
|---|---|---|
| `job:<jobId>` | job 狀態 + `audioToken` + `expiresAt` | 3 日 |
| `audio:<jobId>` | mp3 bytes | `AUDIO_TTL_SECONDS`（預設 3600） |
| `usage:<YYYY-MM>` | `{total, day, dayUsed, agents{}}` | 120 日 |
| `offset:<YYYY-MM>` | Azure 對帳差額 | 120 日 |
| `log:<YYYY-MM-DD>:<HHMMSS>:<agent>:<job8>` | 一次呼叫 | 90 日 |

`TTS_AGENTS`：`agent:<id>` → `{id, key, name, note, enabled, rpm, monthlyQuota, createdAt}`

## 對帳

Azure Monitor 的 `SynthesizedCharacters` 是官方計費數字（每月重置）。
`scripts/azure-usage.mjs` 會比較它和我們的帳本：

- 差額 ≤ 50 字：正常（時序差）。
- 差額 > 50：可能有人直接用 Azure key，或 KV 寫入被限流。
- `--apply` 會把差額寫入 `offset:<month>`，令 `quota_remain` 準返。

## 未做（刻意）

- 唔做 batch synthesis / 長文自動分段（想保持 30 秒預算內可預測）。
- 唔做自訂 SSML（防注入，只接受純文字 + 語音白名單）。
- 唔做用戶自助 dashboard（agent 憑證由 CLI 簽發；KV dashboard 已可複製 key）。
## 附錄：per-agent 限流為何改用 Durable Object（2026-12-07 實測）

原本照 nine-rely 用 Workers 內建 RateLimit binding（`[[unsafe.bindings]] type = "ratelimit"`，
`simple = { limit = 30, period = 60 }`）。上線後做壓測發現 **完全冇 429**：

| 測試 | 方法 | 結果 |
|---|---|---|
| A | 38 個獨立 HTTP 請求，每個只 `limit()` 一次（HKG colo） | 全部 200，0 個拒絕 |
| B | 同一個請求內連續呼叫 `limit()` 35 次 | 第 31 次開始拒絕（31 准 / 4 拒） |
| C | 連續 3 個請求，每個在內部跑 35 次 `limit()`（同一 key） | 三次結果一模一樣（31/4），**冇累積** |

B 證明 binding 本身會計數；A/C 證明它的計數**不會跨請求累積**。即係對「一個請求只檢查一次」
的真實流量，30 rpm 等於冇限。原因未在 Cloudflare 文件找到明確說明（可能係 binding 狀態
per-isolate / per-request 生命週期），亦不影響結論。

**改法**：`src/ratelimit.ts` 用 Durable Object（`RateLimiter`，`new_sqlite_classes` migration v1），
一個 agent 一個實例（`idFromName("agent:<agent-id>")`），固定 60 秒窗口：
- 記憶體內計數為即時來源，`storage.put` 只係 best effort 備份（isolate 被回收後仍接得住）
- `setAlarm` 在窗口結束時清走 storage
- 超過 `agent.rpm` 回 429 `rate_limited`，訊息帶剩餘秒數

`verify.sh` 加了第 [9] 段：用 `rl-probe` agent（rpm=3）連打 5 次，斷言前 3 次 200、之後有 429。
