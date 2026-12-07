# 新機安裝：copy 下面嘅指示畀 agent 就得

用戶**只需提供**：`agent-id`、`api-key`、（如有）`gate`。
其餘由 agent 自己查、自己建、自己修權限、自己測。

---

## 👇 由下面第一行開始，整段 copy 落對話畀 agent

```
幫我安裝 nine-tts-mcp 用戶端（MCP Server + 4 個 Agent Skills）。
你唔好叫我手動 copy 檔、chmod、改 JSON —— 你全部自己做，做完只回報結果。

【目標】
- MCP server：https://nine-tts-mcp.gee2046.com/mcp（Azure Speech F0 後端）
- 要裝落 .user_skills 嘅 skill：nine-tts-mcp、nine-talk、start-voice-chat、
  stop-voice-chat、nine-tts-admin、nine-voice
- repo（private）：github.com/nine-ai-2046-1/nine-tts-mcp

【步驟】
1. 先驗證已存在嘅安裝（唔好重裝、唔好蓋咗人哋 config）：
   - 搵九-tts skill 目錄，例如
     ~/Library/Application Support/Doubao/Default/.doubao/agent_mode/workspace/.user_skills
     或 ~/.doubao/agent_mode/workspace/.user_skills
   - 若已有 nine-tts-admin，直接跑：
       python3 <skills>/nine-tts-admin/scripts/admin.py check
     全綠就跳去第 6 步。

2. 攞源碼（揀一個成功嘅方法就夠）：
   - 有 gh CLI：gh repo clone nine-ai-2046-1/nine-tts-mcp /tmp/nine-tts-install
   - 冇 gh：用 HTTPS + 你手上嘅 token clone；再唔行就叫用戶提供 zip。

3. 裝 skills（會覆蓋同名 skill，但唔會郁 config）：
       bash /tmp/nine-tts-install/install.sh --dest "<上面搵到嘅 .user_skills>"

4. 問用戶攞憑證（一次過問齊，唔好逐樣問）：
   - agent-id（例：sz-opencode）
   - api-key（48 位 hex）
   - gate（48 位 hex；我未畀就話我知「冇 gate」，唔准自己作一個）
   收到之後：
       bash /tmp/nine-tts-install/install.sh --dest "<skills>" \
         --agent <AGENT_ID> --key <API_KEY> --gate <GATE>

5. 驗證（要全部 ok:true 才算完成）：
       python3 <skills>/nine-tts-admin/scripts/admin.py check
       python3 <skills>/nine-talk/scripts/talk.py say "安裝完成，測試一句。"
   若 talk 唔出聲：檢查 player 係唔係 afplay/ffplay、audio 輸出裝置有冇靜音。
   若 quota 報 401/403：key 錯或 gate 錯，同用戶確認，唔好重試到爆。

6. 回報（簡短）：
   - 裝咗邊幾個 skill、config 路徑同權限
   - quota：用咗幾多／剩幾多
   - MCP 設定：跑
       python3 <skills>/nine-tts-admin/scripts/admin.py mcp-config
     把個 JSON 貼返出嚟俾我（呢個係要貼入 MCP client 嘅）

【硬性規矩】
- macOS 播聲一律用 afplay，嚴禁開 Apple Music / iTunes / QuickTime。
- 金鑰只可以寫入 ~/.config/nine-tts-mcp/*.env（0600），唔准寫入 repo、唔准貼上對話。
- 唔准改 Worker 源碼或 wrangler 設定；呢個步驟只做用戶端。
- 任何一步失敗，講清楚邊一步、錯誤訊息原文，唔好自己猜住繼續。
```

---

## 管理端（只有你自己部機用）

| 做咩 | 命令 |
|---|---|
| 新增 agent | `node scripts/agent-add.mjs <id> --name "顯示名" --note "用途" --rpm 30 --quota 100000` |
| 撤銷 agent | `node scripts/agent-revoke.mjs <id>` |
| 列 agent | `node scripts/agent-list.mjs` |
| 開／輪換 gate | `bash scripts/gate-add.sh <機名>` |
| 列 gate | `bash scripts/gate-list.sh` |
| 睇呼叫 log | `node scripts/logs.mjs --days 1` |
| 對帳 Azure | `node scripts/azure-usage.mjs` |
| 全套驗證 | `bash scripts/verify.sh` |
| 同步 skills 入 repo | `bash scripts/sync-skills.sh pull` |

## 已開 gate 嘅機（2026-12-07）

| 機 | gate（前 8 位） |
|---|---|
| macbook-air | `b4f9c670…` |
| sz-opencode | `db7b0ded…` |
| grok-bot | `54bbfd4b…` |

完整值在管理機 `~/.config/nine-tts-mcp/gates.tsv`（600）。
