---
name: nine-talk
description: "用 nine-tts-mcp（Azure Speech F0）把文字合成語音，下載 mp3 並喺本機直接播放，唔會開 Apple Music／iTunes。當用戶要「讀出嚟」「讀俾我聽」「播俾我聽」「用把聲講」「講一次我聽」「生成語音然後播」、打 `@talk <文字>`、`@talk stop`、`@talk list`、`@talk clean`，或者嫌 Apple Music／Music app 煩、要求唔好用 Music 播放、要有 stop、要本機即時出聲（唔要下載檔案再自己開），就用呢個 skill。若用戶要嘅係交付一個 mp3 檔（存檔、傳出去、做素材），改用 nine-tts-mcp。"
---

# Nine Talk — 文字轉語音，本機即刻播

## 呢個 skill 做咩

`nine-tts-mcp` 只負責「文字 → mp3 檔」；`nine-talk` 負責「文字 → 出聲」：
合成 → 下載到本機快取 → 用**命令行播放器**（macOS 內建 `afplay`）播放。
全程唔經 Music app、唔開 iTunes、唔加歌去資料庫、唔會彈任何 UI。

一句話記法：**要檔案交出去 → `nine-tts-mcp`；要即刻聽到聲 → `nine-talk`。**

## 何時用／唔用

| 用戶講 | 用邊個 |
|---|---|
| `@talk 你好`、讀出嚟、播俾我聽、用把聲講 | ✅ 呢個 skill |
| `@talk stop`、唔好講喇、停 | ✅ `stop` |
| 要 mp3 檔、傳去 iPhone、做片配樂素材 | ❌ 用 `nine-tts-mcp` |
| 問 quota、`@quota` | ❌ 用 `nine-tts-mcp`（`quota` 指令） |
| 要轉其他格式、調 bitrate | ❌ 用 `nine-tts-mcp` + `mediakit-cli` |

## 前置（只查一次）

1. **憑證**：同 `nine-tts-mcp` 共用，唔需要重複設定。解析次序：
   `NINE_TTS_*` 環境變數 → `--agent <id>` → `~/.config/nine-tts-mcp/default-agent` → `agent-*.env` 唯一一個。
   本機已建 `~/.config/nine-tts-mcp/default-agent`（內容 `doubao-mac`）。
2. **bridge**：`../nine-tts-mcp/scripts/tts_mcp.py`（同一個 `.user_skills` 樹下）。唔存在就報錯，叫用戶先裝 `nine-tts-mcp`。
3. 一次過自檢：

```bash
python3 "$SKILL/scripts/talk.py" doctor
```

好嘅輸出會印 `bridge`、`quota`、`player   afplay`、`✅ 可以講嘢`。`player` 唔係 afplay 就代表環境怪（見〈播放器〉）。

## 用法

> `$SKILL` = 本 skill 目錄。實跑時用絕對路徑，例如
> `"~/Library/Application Support/Doubao/Default/.doubao/agent_mode/workspace/.user_skills/nine-talk"`

### 1. 講一句（`@talk <文字>`）

```bash
python3 "$SKILL/scripts/talk.py" say "九仔，今日天氣好好，記得食飯。"
```

回傳 JSON 重點欄位：

```json
{"job_id":"…","chars":34,"voice":"zh-HK-HiuGaaiNeural","audio_bytes":35280,
 "file":"/Users/…/.cache/nine-talk/<job_id>.mp3","quota_used":210,"quota_remain":499673,
 "player":"afplay","played":true,"background":true,"pid":38565}
```

- **預設背景播放**：即刻返 JSON，聲音自己播完，唔會卡住對話。
- 要等播完才繼續（做示範、連續幾句要排隊）→ 加 `--fg`。
- 只想要檔案唔出聲 → `--no-play`（之後可用 `play` 播）。
- 換聲 → `--voice zh-CN-XiaoxiaoNeural`（粵語預設 `zh-HK-HiuGaaiNeural`）。
- 換速 → `--rate 10`（快一成；-50 至 100，0 = 原速）。冇指定就讀 `~/.config/nine-tts-mcp/rate`。
- 太長等耐就加 `--timeout 秒`。

**`@talk` 後面嘅文字就係要讀嘅原文**：唔加解釋、唔覆述、唔幫佢改寫（除非佢叫你改）。

### 2. 播本機檔或 URL

```bash
python3 "$SKILL/scripts/talk.py" play "~/Downloads/a.mp3"
python3 "$SKILL/scripts/talk.py" play "https://…/x.mp3" --fg
```

會先落到快取再播（URL 有 TTL 都唔怕）。

### 3. 停

```bash
python3 "$SKILL/scripts/talk.py" stop     # → {"stopped": true, "pid": 38565}
```

實作係讀 `~/.cache/nine-talk/current.pid` 再 `os.kill`。**唔用 `pkill`**：Doubao 沙盒對 process list 有 entitlements 限制，`pkill` 會報
`sysmon request failed … Cannot get process list`，而且會誤殺／殺唔到。
另外 **`afplay` 唔理 SIGTERM**，所以要 SIGTERM → 等 0.8 秒 → 補 SIGKILL，呢步已寫入程式。

### 4. 快取

```bash
python3 "$SKILL/scripts/talk.py" list             # 睇有幾多、幾大
python3 "$SKILL/scripts/talk.py" clean            # 清空
python3 "$SKILL/scripts/talk.py" clean --days 7   # 只清 7 日前
```

位置 `~/.cache/nine-talk/<job_id>.mp3`，冇自動過期，靠 `clean`。

## 播放器

探測次序：`afplay`（macOS 內建）→ `mpv` → `ffplay` → `paplay` → `aplay`。

- **macOS 一定用 `afplay`**：零 App、唔開 Music、唔加資料庫、唔搶 Now Playing。
- 用戶明確嫌 Apple Music「stupid app」，所以**任何情況下都唔准**用 `open -a Music`、`osascript tell application "Music"`、iTunes、QuickTime 去播。
- `afplay` 冇音量旗標；要細聲就叫用戶用系統音量，或者 `--no-play` 交檔案自己播。唔好用 AppleScript 改系統音量（會影響其他嘢）。
- Linux 冇 `afplay` 時會退到 `ffplay`／`paplay`／`aplay`；本 skill 主要定位 Mac。

## 硬限制（繼承 nine-tts-mcp）

| 項 | 值 |
|---|---|
| 單次字數上限 | 1200 字（`MAX_TEXT_CHARS`） |
| 每 agent 每月 quota | 預設 100,000 字 |
| F0 全域每月 | 500,000 字 |
| 音檔 TTL | 1 小時（Worker 端），本機快取唔受影響 |
| 每分鐘請求 | 預設 30 次／agent |

超字數會被 Worker reject 並講多咗幾多字 → **原樣轉告用戶**，等佢自己縮短，唔好自行刪剪佢嘅文字。

## 踩過嘅坑

- **唔好畀 bridge 自己輪詢**：`tts` 一定要傳 `--wait 0`，否則 stdout 有兩份 JSON，`talk.py` 報「bridge 輸出唔係 JSON」。程式已內建，改 script 時記住保留。
- **`job` 回 `in-progress` 唔等於失敗**：KV 有讀取延遲，通常幾秒後就 success。`talk.py` 自己輪詢，唔好因為 timeout 就重發（會再扣 quota）。
- **背景播完 `current.pid` 會殘留**：之後 `stop` 回 `stopped: false, reason: 冇記錄在播`，屬正常，唔係錯誤。
- **Cloudflare 1010**：bridge 已固定自訂 UA；自己寫 curl 測試時要帶 `-A`。
- **gate**：Worker 邊緣有 WAF，非 `/audio/` 路徑要 `x-nine-gate`。bridge 會自動由 `gates.tsv` 讀。

## 同其他 skill 嘅關係

- `nine-tts-mcp`：上游服務＋`tts`／`job`／`quota`／`voices`／`config` 指令。本 skill 靠佢個 `tts_mcp.py` 做 HTTP bridge，**唔重複實作 API**。
- 交付 mp3 檔（唔係播放）一律走 `mediakit-cli audio transcode-audio`，唔用 `FileBatchUpload`（會變 `application/octet-stream`，下載認唔出）。
