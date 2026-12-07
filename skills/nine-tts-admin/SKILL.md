---
name: nine-tts-admin
description: "安裝／管理 nine-tts-mcp 用戶端：用戶只提供 agent-id 同 api-key，呢個 skill 負責建 config、設 600 權限、寫預設 agent、印 MCP client 設定、下載 voice cue 音檔、做連線測試。當用戶打 `@setup-tts`、`@tts-admin`，或者講「幫我裝 tts」「設定 nine-tts」「新機裝 MCP」「換 agent key」「體檢」「tts 用唔到」「睇下 config 有冇問題」「列 agent」「我要 MCP 設定 JSON」就用呢個 skill。純粹要出聲用 nine-talk；要一路做嘢一路講用 start-voice-chat；要換聲用 nine-voice。"
---

# Nine TTS Admin — 一條命令裝好用戶端

## 原則

用戶**只需要畀兩樣**：`agent-id` 同 `api-key`。
其他（目錄、權限、env 檔、預設 agent、cue 音檔、MCP 設定、連線測試）全部由呢個 skill 做，
**唔好叫用戶自己 copy 檔、唔好叫佢自己 chmod、唔好叫佢手改 JSON**。

## 一鍵安裝

```bash
python3 "$SKILL/scripts/admin.py" setup --agent sz-opencode --key <REDACTED-API-KEY>
```

會做嘅事（順序）：

1. `~/.config/nine-tts-mcp/` 建目錄、`chmod 700`
2. 寫 `agent-<id>.env`（`NINE_TTS_URL` / `GATE` / `AGENT_ID` / `AGENT_KEY`）→ `chmod 600`
   - 若同機已有 `gate-<id>.env` 會自動帶入 gate；否則用 `--gate <48hex>`
3. 寫 `default-agent`（之後 nine-talk／voice-chat 預設用呢個 agent）
4. 下載兩句 voice cue（`gh api` 優先，失敗轉 `raw.githubusercontent`）
5. 即時打一次 `quota` 做連線測試

成功回傳 `"ok": true`，內含 `test.quota_used` / `quota_remain`。

**冇 gate 點算**：gate 係 per-machine 的 48 位 hex，由管理端 `scripts/gate-add.sh <機名>` 產生。
用戶冇畀就問佢，或叫佢喺管理機跑一次再抄過嚟。**唔好自己亂填**。

## 體檢

```bash
python3 "$SKILL/scripts/admin.py" check
```

逐項列 `ok`：config 目錄／700、agent env 存在、env 全部 600、`default-agent`、
4 個 skill 齊、cue 齊、player、連線＋quota。

## 其他指令

| 指令 | 作用 |
|---|---|
| `admin.py agents` | 列本機 agent（key 只顯示頭 6 位） |
| `admin.py mcp-config [--agent id]` | 印 MCP client JSON：remote HTTP 版＋`npx mcp-remote` stdio 版 |
| `admin.py voices` | 列語音（含 `cantonese_female`） |
| `admin.py set-voice <name>` | 設預設語音（nine-talk 同 recap 即刻跟） |
| `admin.py set-rate <n>` | 設語速（-50 至 100，10 = 快一成） |
| `admin.py preview <name> [--fg]` | 試聽 |
| `admin.py cue` | 重下載兩句 cue |

## 新機完整流程（agent 自己跑）

1. 確認 4 個 skill 已落喺 `.user_skills/`：`nine-tts-mcp`、`nine-talk`、`start-voice-chat`、`stop-voice-chat`、`nine-tts-admin`。缺就由 repo 拉（見 `INSTALL.md`）。
2. 問用戶攞 `agent-id` + `api-key`（+ gate，如有）。
3. 跑 `setup`。
4. 跑 `check`，全綠就算完成，回報 quota。
5. 可選：`start-voice-chat` 開語音模式。

## 安全

- 金鑰只落 `~/.config/nine-tts-mcp/*.env`（600），**唔好**寫入 repo、唔好貼上對話、唔好入 shell history（用 `--key` 參數已經會入 history，敏感場合改用 stdin：`read -s`）。
- `admin.py` 輸出永遠遮蔽 key（只顯示頭 6 位）。
- 呢個 skill 只做用戶端；加 agent／輪換 key／開 gate 係管理機嘅 `scripts/agent-add.mjs`、`agent-revoke.mjs`、`gate-add.sh`。
