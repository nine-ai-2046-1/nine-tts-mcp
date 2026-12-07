# 維運：多機 / 多 agent

服務 repo：`https://github.com/nine-ai-2046-1/nine-tts-mcp`（private）。
**管理指令一律在 Mac 跑**（wrangler 憑證在 `~/Library/Preferences/.wrangler`），不要在雲主機跑 wrangler。

## 目錄

1. 概念
2. 新開一部機（3 步）
3. 憑證帶去另一部機
4. 停用 / 輪換
5. 查 log
6. 對帳 Azure 真實用量
7. KV 佈局
8. 限制

## 1. 概念

| 層 | 是甚麼 | 粒度 |
|---|---|---|
| gate | 邊緣 WAF 的通行證（`x-nine-gate`） | **一部機一個**，洩漏只影響該機 |
| agent | 憑證＋quota＋rpm（`x-nine-agent-id` + `x-nine-agent-key`） | **一個 agent 一個**，可同機多個 |
| quota | 字數，per-agent 月限 + 全服務月限 + 每日總限 | — |

gate 與 agent 故意分開：gate 洩漏只需輪換該機的 gate，不用重發所有 agent 的 key。

## 2. 新開一部機（3 步）

```bash
cd ~/Doubao/chats/2026-12-07/new-chat-11/nine-tts-mcp

# ① 開 gate（機器名自訂，例如 vm2 / imac）
bash scripts/gate-add.sh vm2
#    → 印出 gate 值，並自動推 TTS_GATES secret（多個 gate 累加）

# ② 開 agent
node scripts/agent-add.mjs vm2-doubao --name "VM2 豆包" --rpm 30 --quota 100000
#    → 印出 api-key，同時寫本機 ~/.config/nine-tts-mcp/agent-vm2-doubao.env（600）

# ③ 在該機放憑證（見下節），然後驗證
python3 "$S" doctor
```

`--rpm` / `--quota` 按需要調；`--key` 可自訂 key（不傳就隨機 48 hex）。

## 3. 憑證帶去另一部機

`~/.config/nine-tts-mcp/agent-<id>.env` 含 api-key，屬私密資料：

- **不要**貼上網、不要 commit、不要放 public 位置。
- 傳去另一部機前先問用戶用哪條通道（專用工具？加密？）。
- 到位後 `chmod 600`，並寫 `~/.config/nine-tts-mcp/default-agent`（一行 agent id）。
- `.user_skills` 目錄兩邊會同步，但 `~/.config` **不會**，要人手放。

Linux 版 env 檔同格式，路徑 `~/.config/nine-tts-mcp/`。

## 4. 停用 / 輪換

```bash
node scripts/agent-list.mjs                      # 睇所有 agent
node scripts/agent-revoke.mjs <agent-id>         # 停用該 agent
bash scripts/gate-add.sh <機器名>                 # 同名再跑 = 輪換該機 gate
bash scripts/gate-list.sh                        # 睇現有 gate
```

輪換 gate 後，該機的 `gates.tsv` / `agent-*.env` 要同步更新，否則 403。

## 5. 查 log

```bash
node scripts/logs.mjs --days 1        # 逐日：時間 / agent / 字數 / 語音 / 輸入前 30 字
node scripts/logs.mjs --days 7
```

log 存 KV，TTL 90 日。

## 6. 對帳 Azure 真實用量

```bash
node scripts/azure-usage.mjs           # 只顯示
node scripts/azure-usage.mjs --apply   # 把差額寫入 offset:<month>
```

用 Azure Monitor metric `SynthesizedCharacters`（`accounts/.../usages` 回空，不能用）。
差額通常來自本服務以外對同一個 Speech 資源的呼叫。

## 7. KV 佈局

| namespace | key | 內容 |
|---|---|---|
| `TTS_AGENTS` | `agent:<id>` | `{id, name, note, key, rpm, monthlyQuota, disabled, createdAt}`（明文，方便 dashboard 複製） |
| `TTS_MCP_STATE` | `job:<id>` | job 狀態、token、audio bytes、時間（TTL 3 日） |
| | `usage:<YYYY-MM>` | `{total, day, dayUsed, agents{}}` |
| | `offset:<YYYY-MM>` | 對帳差額 |
| | `log:<YYYY-MM-DD>` | 當日呼叫紀錄（TTL 90 日） |
| | `audio:<id>` | mp3 bytes（TTL 1 小時，自動刪） |

## 8. 限制

- **KV 免費層每日 1,000 次寫入**：一個 job 約 3–4 次寫入 → 現實上限約 160–250 job／日。撞到才考慮 R2 或 Durable Object。
- 單次 1200 字（合成約 15–18 秒，Worker 背景預算 30 秒內）。
- Cloudflare 免費方案只准 1 條 rate limiting 規則，與 `nine-rely` 共用，靠 host 條件分流。
