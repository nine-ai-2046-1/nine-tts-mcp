# 驗證紀錄

## 2026-12-07 — v0.2.0 per-agent 限流改用 Durable Object

環境：`nine-tts-mcp.gee2046.com`（Worker version `fafc1ea8`）、Azure `f0-speech-eastasia`（F0, eastasia）。

```
== PASS=41 FAIL=0 ==
```

原始輸出：[`docs/proof/2026-12-07-verification-v0.2.0.txt`](proof/2026-12-07-verification-v0.2.0.txt)

新增組別：

| 組 | 項目 |
|---|---|
| [9] per-agent RPM | 用 `rl-probe`（rpm=3）連打 5 次：60 秒窗口內最多 3 次放行、其餘 429（`rate_limited`，訊息帶剩餘秒數）|

同時修正：`verify.sh` 主體改用專用 `verify-suite`（rpm=1000）agent，避免被自身限流干擾。

已知限制：Workers 內建 RateLimit binding 對「每請求只檢查一次」的流量無效（實測見
[`docs/specs/nine-tts-mcp.md`](specs/nine-tts-mcp.md) 附錄），已棄用並改 Durable Object。

## 2026-12-07 — v0.1.0 首次上線

環境：`nine-tts-mcp.gee2046.com`（Worker version `00fabb94`）、Azure `f0-speech-eastasia`（F0, eastasia）。

```
== PASS=39 FAIL=0 ==
```

原始輸出：[`docs/proof/2026-12-07-verification-v0.1.0.txt`](proof/2026-12-07-verification-v0.1.0.txt)

覆蓋範圍：

| 組 | 項目 |
|---|---|
| 邊緣／gate | 冇 gate 403、錯 gate 403、health 有／冇 gate、版本號 |
| per-agent 認證 | 冇 header 401、錯 key 401、不存在 agent 401 |
| MCP 協議 | initialize、GET /mcp 405、壞 JSON 400、notification 202、tools/list 3 個 tool、未知 method -32601、未知 tool -32602 |
| quota tool | 數字格式、f0_limit |
| tts → job | job_id、字數計算（13 字）、輪詢至 success、download_url、下載 200 + audio/mpeg + 真 mp3 |
| 下載保護 | 錯 token 403、冇 token 401、不存在 job 404、亂 id 400 |
| 輸入限制 | EMPTY_TEXT、TEXT_TOO_LONG（over_by=50）、max_chars_per_call、UNKNOWN_VOICE、JOB_NOT_FOUND |
| quota 扣減 | tts 後 quota_used 由 13 → 26 |

另有人手驗證（不在腳本內）：

- 邊緣 WAF 真的會擋：`/mcp` 無 gate 回 Cloudflare block 頁（HTML），而 `/audio/` 例外會進到 Worker（回 JSON）。
- 同一條 rate limiting 規則同時覆蓋 `nine-rely.gee2046.com` 與 `nine-tts-mcp.gee2046.com`（免費方案只准 1 條）。

## 重跑

```bash
bash scripts/verify.sh
```

需要 `~/.config/nine-tts-mcp/gates.tsv` 同至少一個 `agent-*.env`。
每跑一次會合成一段 13 字粵語，約消耗 13 字 F0 quota（可忽略）。