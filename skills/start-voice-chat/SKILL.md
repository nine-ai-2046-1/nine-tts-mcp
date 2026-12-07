---
name: start-voice-chat
description: "開啟「一路做嘢一路講」語音模式：一開即播一句『收到，依家做嘢前會同你講一下』（預載 mp3，唔用 quota），之後每次收到新 request，先用一句極短嘅 recap 用語音播報（用 nine-talk／TTS，背景播唔阻做嘢）。當用戶打 `@start-voice-chat`、`@voice on`，或者講「開語音」「一路做嘢一路講」「講住做」「做嘢時講俾我聽」「開旁白」「邊做邊講」「開 hands-free」就用呢個 skill。純粹想讀出一段文字用 nine-talk；要關掉用 stop-voice-chat。"
---

# Start Voice Chat — 開「一路做嘢一路講」

## 一開做咩

```bash
python3 "$SKILL/scripts/vc.py" on
```

- 即刻播預載 cue `收到，依家做嘢前會同你講一下。`（**本機 mp3，唔 call TTS、唔扣 quota**）
- 寫入狀態 `~/.config/nine-voice-chat/state.json`（`enabled: true`）
- 背景播放，`vc.py` 0.1 秒內返回，唔會卡住

回傳：`{"ok":true,"enabled":true,"cue":{"played":true,"player":"afplay","background":true}}`

## 開咗之後，你（agent）要點做

**每次收到用戶新 request，第一個動作就係播一句 recap，然後照原本流程做嘢。**

```bash
python3 "$SKILL/scripts/vc.py" recap "幫你查 NIN-421 進度"
```

規則：

1. **一句起、兩句止**，目標 8–20 個中文字。講「做咩」，唔講「點做」。
2. **唔好覆述用戶原句**，要轉成你嘅講法：用戶講「幫我睇下個 PR 有冇 conflict」→ recap「睇 PR 有冇衝突」。
3. **唔使等佢返**：`recap` 係 detached 子進程做 TTS，本體 ~90ms 返 `{"spoken":true,"queued":true}`，
   你即刻可以繼續 call 其他 tool。**唔好為咗等聲而 sleep 或者停手。**
4. **一個 request 一次**。長任務做到中途大轉向可以再 recap 一次（里程碑），但唔好每個 tool call 都講。
5. **recap 內容唔好重複寫入正式回覆**；正式回覆照正常格式出，唔需要因為開咗語音而改變。
6. 用戶叫停（`@stop-voice-chat`）之後就**唔再 recap**，直到再開。
7. 純文字、唔涉及動作嘅閒聊（例如「多謝」）可以唔 recap，唔好機械式每句都講。
8. 若 `recap` 回 `spoken: false`（模式已關／bridge 出事），**照做嘢，唔好報錯打斷流程**；頂多喺回覆尾補一句。

## 設計／實作重點

- `$SKILL` = `…/.user_skills/start-voice-chat`；同 `nine-tts-mcp`、`nine-talk` 共用憑證與 bridge。
- 播放次序：`afplay` → `mpv` → `ffplay` → `paplay` → `aplay`。macOS 一定用 `afplay`，**唔開 Apple Music／iTunes**。
- recap 之間用 `fcntl.flock` 排隊（`~/.config/nine-voice-chat/queue.lock`），唔會幾把聲疊住。
- recap 音檔落 `~/.cache/nine-voice-chat/<job_id>.mp3`；`vc.py state` 可查。
- 每次 recap 大約 8–20 字 quota，講得多就扣得多；唔好長篇大論。

## 指令

| 指令 | 作用 |
|---|---|
| `vc.py on` / `off` | 開／關（各播一句 cue） |
| `vc.py state` | 睇 `enabled`、cue 齊唔齊 |
| `vc.py recap "<短句>"` | 背景播 recap（只有開住模式才講） |
| `vc.py ensure-cues [--force]` | 由 repo 重新下載兩句 cue |
| `vc.py doctor [--fix-cues]` | 自檢 bridge／player／cue |

## 前置

憑證同 `nine-tts-mcp` 共用（`NINE_TTS_*` → `~/.config/nine-tts-mcp/agent-*.env`）。未設好就叫用戶跑 `nine-tts-admin` skill 嘅 `setup`。
cue 第一次會自動由 repo 落（`gh api` 優先，`raw.githubusercontent` 次選）。
