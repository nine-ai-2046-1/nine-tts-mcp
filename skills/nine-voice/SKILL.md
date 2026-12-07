---
name: nine-voice
description: "揀／換 nine-tts 嘅語音（voice）：列出現有聲音、邊啲係粵語女聲、試聽、設定做預設。當用戶打 `@voice`、`@換聲`，或者講「換把聲」「改語音」「用第二把女聲」「有咩廣東話女聲」「把聲好悶」「換男聲」「試聽下」就用呢個 skill。改嘅係預設 voice，nine-talk 同 voice-chat recap 即刻跟；純粹讀一段字用 nine-talk。"
---

# Nine Voice — 換把聲

## 現有聲音（Azure Speech，F0）

| voice | 語言 | 性別 | 感覺 |
|---|---|---|---|
| `zh-HK-HiuGaaiNeural` | 粵語 | **女** | 預設，活潑、後生 |
| `zh-HK-HiuMaanNeural` | 粵語 | **女** | 成熟、沉穩，適合長篇 |
| `zh-HK-WanLungNeural` | 粵語 | 男 | — |
| `zh-CN-XiaoxiaoNeural` | 國語 | 女 | — |
| `zh-CN-YunxiNeural` | 國語 | 男 | — |
| `en-US-JennyNeural` | 英文 | 女 | — |
| `en-US-GuyNeural` | 英文 | 男 | — |

**答「有邊啲女聲講廣東話？」→ 兩個：`HiuGaai`（活潑，預設）同 `HiuMaan`（成熟）。**

## 指令

```bash
python3 "$SKILL/scripts/admin.py" voices                       # 全部＋cantonese_female
python3 "$SKILL/scripts/admin.py" preview zh-HK-HiuMaanNeural   # 試聽（背景播）
python3 "$SKILL/scripts/admin.py" preview zh-HK-HiuMaanNeural --fg   # 試聽等播完
python3 "$SKILL/scripts/admin.py" set-voice zh-HK-HiuMaanNeural      # 設做預設
```

`$SKILL` = `…/.user_skills/nine-tts-admin`（admin.py 在 `nine-tts-admin/scripts/`；本 skill 唔另備程式，
避免兩份邏輯走樣）。

## 語速

同「換聲」一樣係用戶端設定，唔需要改 Worker：

```bash
python3 "$SKILL/scripts/admin.py" set-rate 10    # 快一成（現時預設）
python3 "$SKILL/scripts/admin.py" set-rate 0     # 還原原速
python3 "$SKILL/scripts/admin.py" set-rate 15    # 再快啲
```

- 範圍 `-50` 至 `100`（10 = 快一成，-10 = 慢一成，0 = 原速）。
- 寫入 `~/.config/nine-tts-mcp/rate`，`nine-talk` 同 voice-chat recap 即刻跟。
- 只改速度，**唔改音高**（Azure SSML `prosody rate`，唔係 ffmpeg 硬拉）。
- 兩句預載 cue 係固定 mp3，改 rate 後唔會自動變。

## 設定之後

- 寫入 `~/.config/nine-tts-mcp/voice`（600），`nine-talk`、`start-voice-chat` 嘅 recap 即刻跟。
- **兩句 cue mp3 唔會自動變**（`收到，依家做嘢前會同你講一下` / `好，暫時唔開口講`）——因為佢哋係預生成喺 repo 嘅固定檔。想換 cue 把聲要重新生成再上 repo，唔係本 skill 範圍。
- 想即時聽一段確認 → `nine-talk` 嘅 `say`，或者上面 `preview`。

## 建議

- 長篇朗讀（文章、報告）→ `HiuMaan`（成熟）比較唔刺耳。
- 短 recap、提示音 → `HiuGaai`（活潑）節奏快，配合 voice-chat 更自然。
- 唔好為咗「好聽」而每次 recap 換聲，會好亂。
