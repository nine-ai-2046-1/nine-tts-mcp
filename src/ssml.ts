// SSML 組裝、語音白名單、字數計算。
// 安全重點：永遠不接受外部傳入的 SSML，只用純文字 + 白名單語音自己砌。

export interface VoiceInfo {
  lang: string;
  label: string;
}

export const VOICES: Record<string, VoiceInfo> = {
  "zh-HK-HiuGaaiNeural": { lang: "zh-HK", label: "粵語 女聲（預設，活潑）" },
  "zh-HK-HiuMaanNeural": { lang: "zh-HK", label: "粵語 女聲（成熟）" },
  "zh-HK-WanLungNeural": { lang: "zh-HK", label: "粵語 男聲" },
  "zh-CN-XiaoxiaoNeural": { lang: "zh-CN", label: "國語 女聲" },
  "zh-CN-YunxiNeural": { lang: "zh-CN", label: "國語 男聲" },
  "en-US-JennyNeural": { lang: "en-US", label: "英文 女聲" },
  "en-US-GuyNeural": { lang: "en-US", label: "英文 男聲" },
};

export const DEFAULT_VOICE = "zh-HK-HiuGaaiNeural";

export function isKnownVoice(voice: string): boolean {
  return Object.prototype.hasOwnProperty.call(VOICES, voice);
}

export function voiceLang(voice: string): string {
  return VOICES[voice]?.lang ?? VOICES[DEFAULT_VOICE]!.lang;
}

function escapeXml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

/**
 * 正規化：CRLF→LF、連續空白（空格／Tab）壓成一個、去頭尾。
 * 這樣貼上排版過的文字不會被空白懲罰，但字數仍貼近 Azure 的計法。
 */
export function normalizeText(raw: string): string {
  return raw
    .replace(/\r\n?/g, "\n")
    .replace(/[ \t\u00a0]+/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/** 1 個 Unicode 字元 = 1 quota。中文一個字算 1，英文一個字母算 1。 */
export function countChars(raw: string): number {
  return [...normalizeText(raw)].length;
}

/** 給人睇嘅預覽：前 N 個字，用於 log。 */
export function preview(raw: string, n = 30): string {
  const normalized = normalizeText(raw).replace(/\n/g, " ");
  const chars = [...normalized];
  return chars.length <= n ? normalized : chars.slice(0, n).join("") + "…";
}

/** 語速範圍（相對百分比）：-50%（慢一半）到 +100%（快一倍）。0 = 原速。 */
export const RATE_MIN = -50;
export const RATE_MAX = 100;

/** 收窄到合法範圍並取整；非數字回 0。 */
export function normalizeRate(raw: unknown): number {
  const n = typeof raw === "number" ? raw : Number(raw);
  if (!Number.isFinite(n)) return 0;
  const v = Math.round(n);
  if (v < RATE_MIN) return RATE_MIN;
  if (v > RATE_MAX) return RATE_MAX;
  return v;
}

export function buildSsml(text: string, voice: string, rate = 0): string {
  const lang = voiceLang(voice);
  const body = rate === 0
    ? escapeXml(text)
    : `<prosody rate='${rate > 0 ? "+" : ""}${rate}%'>${escapeXml(text)}</prosody>`;
  return (
    `<speak version='1.0' xmlns='http://www.w3.org/2001/10/synthesis' xml:lang='${lang}'>` +
    `<voice name='${voice}'>${body}</voice></speak>`
  );
}

/** 粗略估算語音長度（秒），只作提示用：中文約 4.5 字／秒，英文約 15 字元／秒。 */
export function estimateSeconds(chars: number, voice: string, rate = 0): number {
  const perSecond = voiceLang(voice).startsWith("en") ? 15 : 4.5;
  return Math.max(1, Math.round(chars / (perSecond * (1 + rate / 100))));
}