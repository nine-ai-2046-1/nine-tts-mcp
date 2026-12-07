---
name: stop-voice-chat
description: "關閉「一路做嘢一路講」語音模式：即時播一句『好，暫時唔開口講』（預載 mp3，唔用 quota），之後唔再為每個 request 做語音 recap。當用戶打 `@stop-voice-chat`、`@voice off`，或者講「收聲」「唔好講」「停語音」「唔使講住」「靜音」「安靜做嘢」就用呢個 skill。純粹想停一段正在播嘅聲用 nine-talk 嘅 `stop`；想開返用 start-voice-chat。"
---

# Stop Voice Chat — 關「一路做嘢一路講」

## 做咩

```bash
python3 "$SKILL/scripts/vc.py" off
```

- 即刻播預載 cue `好，暫時唔開口講。`（本機 mp3，唔 call TTS、唔扣 quota）
- 寫入狀態 `enabled: false`
- 背景播放，0.1 秒內返回

回傳：`{"ok":true,"enabled":false,"cue":{"played":true,"player":"afplay"}}`

## 之後嘅行為

1. **唔再** `vc.py recap …`。若之前有 recap 排緊隊，最多一兩句會講完，屬正常。
2. 正式回覆格式完全唔變。
3. 用戶再打 `@start-voice-chat` 就開返，**唔需要**重新設定任何嘢（狀態檔還在）。
4. 如果用戶此刻想**即刻靜晒**（連正在播都停），加做 `nine-talk` 嘅 stop：
   `python3 "../nine-talk/scripts/talk.py" stop`（用 PID 停，唔用 pkill）。

## 同其他 skill 分別

| 想做 | 用 |
|---|---|
| 以後唔好再自動講 | stop-voice-chat（呢個） |
| 而家把聲停低 | nine-talk `stop` |
| 再開返 | start-voice-chat |

`$SKILL` = `…/.user_skills/stop-voice-chat`；核心程式在 `../start-voice-chat/scripts/vc.py`，唔需要另外安裝。
