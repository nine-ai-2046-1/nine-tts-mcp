---
name: nine-tts-mcp
description: 用用戶自己嘅 Azure Speech（F0）把文字轉成粵語／國語／英文 mp3，並查用量 quota。當用戶要「讀出嚟」「讀俾我聽」「生成語音」「配音」「整段 mp3」「文字轉語音」「TTS」「用把聲講」，或者打 `@tts <文字>`、`@quota`、問「TTS 用咗幾多」「quota 仲有幾多」，或者要喺新機／新 agent 安裝呢個 MCP 服務時使用。
---

# nine-tts-mcp

遠端 MCP server（Cloudflare Worker）：`https://nine-tts-mcp.gee2046.com/mcp`，背後打 Azure Speech F0。

三個 tool：`tts`（送文字 → job_id）、`job`（job_id → 狀態＋限時下載連結）、`quota`（用量）。

## 憑證

一部機一套，放 `~/.config/nine-tts-mcp/`：

| 檔 | 內容 |
|---|---|
| `agent-<id>.env` | `NINE_TTS_URL` / `NINE_TTS_GATE` / `NINE_TTS_AGENT_ID` / `NINE_TTS_AGENT_KEY`（600） |
| `default-agent` | 只寫 agent id 一行；本 skill 預設用它 |
| `gates.tsv` | `機器名<TAB>gate`（fallback 用） |

三個 header 少一個都死：`x-nine-gate`（邊緣 WAF 要）＋ `x-nine-agent-id` ＋ `x-nine-agent-key`。

## 首選：用 bridge 腳本（任何 runtime 都通）

```bash
S="$HOME/Library/Application Support/Doubao/Default/.doubao/agent_mode/workspace/.user_skills/nine-tts-mcp/scripts/tts_mcp.py"
python3 "$S" doctor                          # 先驗憑證＋連線＋quota
python3 "$S" tts "要讀出嚟嘅文字" --wait 40    # 送文字並等合成完
python3 "$S" job <job_id>                    # 之後再查（＋下載連結）
python3 "$S" quota
python3 "$S" voices                          # 7 個白名單語音
python3 "$S" config                          # 印 MCP client 安裝 JSON
```

- 有 `--agent <id>` 可切換憑證；只有一個 `agent-*.env` 時不用指定。
- 內建 429 自動等 10 秒重試、SSL／連線中斷重試 2 次。
- 在 Linux（雲主機）跑，把 `S=` 換成該環境 `.user_skills` 下的同一路徑（`.user_skills` 兩邊會同步）。

## 用戶直接叫（自然語言對應）

| 用戶打 | 做甚麼 |
|---|---|
| `@tts 今日天氣好好，一齊去飲茶` | 直接 `tts`，完成後交付音檔 |
| `@tts --voice zh-HK-WanLungNeural 早晨` | 指定男聲 |
| `@tts --rate 10 早晨` | 語速快一成（-50 至 100，0 = 原速；只改速度，唔改音高） |
| `@quota` | 跑 `quota`，用表格講已用／剩餘 |
| `@tts-config` | 跑 `config`，把 JSON 貼出來方便複製到其他 client |

見到 `@tts` 後面的文字就是**要讀的內容原文**，不要改寫、不要加解釋、不要翻譯。

## 交付音檔（一定要跟）

1. `job` 成功後拿 `download_url`，先 `curl -o x.mp3` 落本機。
2. **音檔交付必須經 mediakit 音訊通道**取 `audio/mpeg` URL，不要用一般檔案上傳（會變 `application/octet-stream`，下載認唔出類型）：

```bash
mediakit-cli audio transcode-audio --audio-url ./x.mp3 \
  --audio '{"bitrate_kbps":48,"bitrate_mode":"cbr","sample_rate":24000,"channels":1}' \
  --container-format MP3
# 拿 task_id，再 mediakit-cli shared query-task --task-id <id> → audio_url
```

3. 用 `<RichMediaCard>{"refs":["<audio_url>"]}</RichMediaCard>` 交付。
4. 用戶只要檔案不要播放時，直接給 `download_url`（同樣 `audio/mpeg`＋`.mp3` 檔名，1 小時後失效）。

## 硬限制

| 項目 | 值 |
|---|---|
| 單次字數 | **1200**（約 4 分鐘語音）；爆就 reject，會講多咗幾多字 |
| 字數計法 | 1 個中文字 = 1、1 個英文字母 = 1；連續空格／Tab 壓成 1、3 個以上換行壓成 2 |
| per-agent 每分鐘 | 30 次（`rpm` 可調），爆回 429 `rate_limited`，訊息有剩餘秒數 |
| per-agent 每月 | 100,000 字 |
| 全服務每日 | 60,000 字 |
| F0 每月 | 500,000 字 |
| 音檔存活 | 1 小時（KV TTL 自動刪），之後 404 |
| 音檔大小 | 1200 字 ≈ 2MB |

## 錯誤碼

| code | 意思 | 怎做 |
|---|---|---|
| `TEXT_TOO_LONG` | 超 1200 字 | 用 `over_by` 講多咗幾多字，問要否縮短或分段 |
| `EMPTY_TEXT` | 空白 | 問要讀甚麼 |
| `UNKNOWN_VOICE` | 語音不在白名單 | 跑 `voices` 給選項 |
| `JOB_NOT_FOUND` | job_id 錯／過期（3 日） | 重新 `tts` |
| `QUOTA_EXCEEDED` | 月度用完 | 報數，不要再試 |
| `rate_limited` 429 | 太密 | 等訊息講的秒數 |
| `unauthorized` 401 | key 錯／agent 被 revoke | 找管理員重發 |
| `gate_required` 403 | 漏 gate | 檢查 `x-nine-gate` |
| 403 + Cloudflare HTML | 被邊緣 WAF 擋 | 同上，gate 值錯或已輪換 |

## 陷阱（踩過的）

- **Cloudflare 1010**：`Python-urllib` 預設 UA 會被擋。自己寫 script 一定要帶正常 `user-agent`。
- **KV 讀延遲**：`job` 可能回舊狀態（`in-progress`）幾秒，實際已 `success`。等 2 秒再查，不要當失敗重發（會再扣 quota）。
- **gate 要 export**：shell 裡 `GATE=...` 沒 export，curl 就不會帶 header → 403 HTML。
- **不要重發**：job 已建立但狀態舊，重發 = 再扣一次字數。

## 想改用原生 MCP client

`python3 "$S" config` 印兩種設定：remote HTTP（Claude Desktop／Cursor／豆包）與 stdio（`npx -y mcp-remote` 代理）。把 JSON 貼進該 client 的 `mcpServers`，三個 header 照抄。

新機要開新 agent 憑證、輪換 gate、查 log：見 `references/ops.md`。
