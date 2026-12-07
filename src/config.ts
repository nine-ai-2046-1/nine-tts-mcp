// 執行環境型別與參數讀取。所有數字都有預設值，缺 var 不會炸。
import type { RateLimiter } from "./ratelimit";
export interface RateLimitBinding {
  limit(options: { key: string }): Promise<{ success: boolean }>;
}

export interface Env {
  TTS_AGENTS: KVNamespace;
  TTS_MCP_STATE: KVNamespace;
  RATE_LIMITER: DurableObjectNamespace<RateLimiter>;

  // secrets
  AZURE_SPEECH_KEY: string;
  TTS_GATES: string;

  // vars
  VERSION?: string;
  AZURE_SPEECH_REGION?: string;
  F0_MONTHLY_CHAR_LIMIT?: string;
  MAX_TEXT_CHARS?: string;
  DAILY_CHAR_CAP?: string;
  AUDIO_TTL_SECONDS?: string;
  DEFAULT_AGENT_MONTHLY_QUOTA?: string;
  AUDIO_FORMAT?: string;
  TTS_DISABLED?: string;
}

function num(value: string | undefined, fallback: number): number {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

export function config(env: Env) {
  return {
    version: env.VERSION || "0.1.0",
    region: (env.AZURE_SPEECH_REGION || "eastasia").trim(),
    f0Limit: num(env.F0_MONTHLY_CHAR_LIMIT, 500_000),
    maxTextChars: num(env.MAX_TEXT_CHARS, 1200),
    dailyCap: num(env.DAILY_CHAR_CAP, 60_000),
    audioTtlSeconds: num(env.AUDIO_TTL_SECONDS, 3600),
    defaultAgentQuota: num(env.DEFAULT_AGENT_MONTHLY_QUOTA, 100_000),
    audioFormat: env.AUDIO_FORMAT || "audio-24khz-48kbitrate-mono-mp3",
    disabled: (env.TTS_DISABLED || "false").toLowerCase() === "true",
  };
}

export function serviceUrl(env: Env): string {
  const { region } = config(env);
  return `https://${region}.tts.speech.microsoft.com/cognitiveservices/v1`;
}

// KV 保留期：狀態與 log 留 3 日／90 日，用量數字留 120 日（跨月對帳用）。
export const TTL_JOB = 60 * 60 * 24 * 3;
export const TTL_LOG = 60 * 60 * 24 * 90;
export const TTL_USAGE = 60 * 60 * 24 * 120;