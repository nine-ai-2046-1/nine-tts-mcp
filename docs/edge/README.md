# 邊緣規則部署筆記

## 為什麼不用 API token / wrangler

實測（2026-12-07）：

- `wrangler` 的 OAuth token 寫 ruleset → `401 code 10000`（scope 冇 WAF write）。
- Cloudflare API token 建 Access 資源 → `403 1010 auth.forbidden`。
- 用已登入 dashboard 的瀏覽器 session 直接 XHR `PUT /api/v4/zones/{zone}/rulesets/phases/.../entrypoint` → **403 Cloudflare challenge 頁**（"Attention Required!"）。

**可行路徑**：dashboard UI 表單（Security → Security rules → Create rule / 開現有規則 → 改 expression → Deploy / Save）。
GET `/api/v4/zones/{zone}/rulesets/phases/.../entrypoint` 用 session 是通的，所以改完可以立即用 XHR 核對。

## 現行狀態（2026-12-07）

| 規則 | phase | id | 表達式 |
|---|---|---|---|
| `require-gate-header` | firewall_custom | `9fe1e0248d3d4302a1fb4ff342d016ae` | nine-rely host 無 `x-nine-rely-gate` → block |
| `require-tts-gate` | firewall_custom | `02664723cc224e98b18e111b7043f11f` | nine-tts-mcp host、非 `/audio/`、無 `x-nine-gate` → block |
| `edge-abuse-guard` | http_ratelimit | `b468f795d0fb4441ab4a013ec0667e86` | 兩個 host 之一，60 req / 10s / (ip, colo) → block 10s |

## 核對指令（在已登入 dashboard 的頁面 console 跑）

```js
var z='e40828ce3795a535eaf2a716fd97b683';
var x=new XMLHttpRequest();
x.open('GET','/api/v4/zones/'+z+'/rulesets/phases/http_request_firewall_custom/entrypoint',false);
x.send();
JSON.parse(x.responseText).result.rules.map(r=>({desc:r.description, expr:r.expression, action:r.action}));
```

## 邊緣行為的驗證

```bash
# 冇 gate → Cloudflare block 頁（HTML）
curl -sS -o /dev/null -w '%{http_code}\n' -X POST https://nine-tts-mcp.gee2046.com/mcp -d '{}'
# 403

# /audio/ 例外 → 到 Worker（回 JSON）
curl -sS https://nine-tts-mcp.gee2046.com/audio/0123456789abcdef0123456789abcdef
# {"ok":false,"error":"missing_token"}   ← 證明有進 Worker
```

兩項都在 `scripts/verify.sh` 內。
