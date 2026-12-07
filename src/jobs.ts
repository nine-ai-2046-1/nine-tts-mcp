// Job 狀態機：pending → in-progress → success | error
// 合成在 waitUntil 內跑（Worker 回應後仍有約 30 秒預算），失敗會自動退 quota。

import type { Env } from "./config";
import { TTL_JOB, TTL_LOG, config, serviceUrl } from "./config";
import { refund } from "./quota";
import { buildSsml } from "./ssml";

export type JobStatus = "pending" | "in-progress" | "success" | "error";

export interface JobRecord {
  id: string;
  agentId: string;
  status: JobStatus;
  chars: number;
  voice: string;
  rate?: number;
  createdAt: string;
  updatedAt: string;
  msg?: string;
  errorCode?: string;
  audioBytes?: number;
  /** 下載 URL 的一次性憑證（同 job 一齊存） */
  audioToken: string;
  /** 音檔過期時間（ISO），過後 KV TTL 會刪走 */
  expiresAt?: string;
  /** 防止重複退款 */
  refunded?: boolean;
}

// Azure 合成上限：超過 20 秒就自己放棄，確保趕在 Worker 30 秒預算之前收工退款。
const UPSTREAM_TIMEOUT_MS = 20_000;
const MIN_AUDIO_BYTES = 512;

export function newJobId(): string {
  return crypto.randomUUID().replace(/-/g, "");
}

export function newToken(): string {
  const bytes = new Uint8Array(24);
  crypto.getRandomValues(bytes);
  return [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
}

function jobKey(id: string): string {
  return `job:${id}`;
}

export async function putJob(env: Env, job: JobRecord): Promise<void> {
  await env.TTS_MCP_STATE.put(jobKey(job.id), JSON.stringify(job), { expirationTtl: TTL_JOB });
}

export async function getJob(env: Env, id: string): Promise<JobRecord | null> {
  const raw = await env.TTS_MCP_STATE.get(jobKey(id), "json");
  if (!raw || typeof raw !== "object") return null;
  return raw as JobRecord;
}

export interface LogEntry {
  ts: string;
  agentId: string;
  jobId: string;
  chars: number;
  voice: string;
  rate?: number;
  preview: string;
  ip?: string;
}

/** 呼叫紀錄：一支 call 一支 log，前綴按 UTC 日期，方便逐日審。 */
export async function writeLog(env: Env, entry: LogEntry): Promise<void> {
  const ts = entry.ts;
  const day = ts.slice(0, 10);
  const key = `log:${day}:${ts.slice(11, 19).replace(/:/g, "")}:${entry.agentId}:${entry.jobId.slice(0, 8)}`;
  await env.TTS_MCP_STATE.put(key, JSON.stringify(entry), { expirationTtl: TTL_LOG });
}

function describeUpstreamError(status: number, body: string): { code: string; msg: string } {
  let detail = body.trim();
  try {
    const parsed = JSON.parse(body) as { error?: { code?: string; message?: string } };
    if (parsed.error?.message) {
      detail = parsed.error.code ? `${parsed.error.code}: ${parsed.error.message}` : parsed.error.message;
    }
  } catch {
    // 非 JSON，用原文
  }
  if (detail.length > 300) detail = detail.slice(0, 300) + "…";
  const map: Record<number, string> = {
    400: "文字格式被 Azure 拒絕（可能含不支援字元）",
    401: "Azure Speech 金鑰無效（服務端設定問題，唔係你嘅錯）",
    403: "Azure Speech 拒絕授權（可能超出 F0 用量或金鑰權限）",
    429: "Azure 限流，請等一陣再試",
    500: "Azure 內部錯誤",
    503: "Azure 暫時不可用",
  };
  const msg = map[status] ?? "Azure 合成失敗";
  return { code: `UPSTREAM_${status}`, msg: `${msg}。Azure 回應：${detail}` };
}

/** 背景合成。呼叫前 quota 已扣，任何失敗路徑都會 refund（只退一次）。 */
export async function runJob(env: Env, job: JobRecord, text: string): Promise<void> {
  const cfg = config(env);
  const now = () => new Date().toISOString();

  const fail = async (code: string, msg: string): Promise<void> => {
    if (!job.refunded) {
      await refund(env, job.agentId, job.chars);
      job.refunded = true;
    }
    job.status = "error";
    job.errorCode = code;
    job.msg = msg;
    job.updatedAt = now();
    await putJob(env, job);
  };

  job.status = "in-progress";
  job.updatedAt = now();
  await putJob(env, job);

  try {
    const res = await fetch(serviceUrl(env), {
      method: "POST",
      headers: {
        "Ocp-Apim-Subscription-Key": env.AZURE_SPEECH_KEY,
        "Content-Type": "application/ssml+xml",
        "X-Microsoft-OutputFormat": cfg.audioFormat,
        "User-Agent": `nine-tts-mcp/${cfg.version}`,
      },
      body: buildSsml(text, job.voice, job.rate ?? 0),
      signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
    });

    if (!res.ok) {
      const body = await res.text().catch(() => "");
      const { code, msg } = describeUpstreamError(res.status, body);
      await fail(code, msg);
      return;
    }

    const audio = await res.arrayBuffer();
    if (audio.byteLength < MIN_AUDIO_BYTES) {
      await fail("EMPTY_AUDIO", "Azure 回傳空音檔，請縮短文字再試。");
      return;
    }

    const expiresAt = new Date(Date.now() + cfg.audioTtlSeconds * 1000).toISOString();
    await env.TTS_MCP_STATE.put(`audio:${job.id}`, audio, {
      expirationTtl: cfg.audioTtlSeconds,
    });

    job.status = "success";
    job.audioBytes = audio.byteLength;
    job.expiresAt = expiresAt;
    job.msg = `已生成 ${Math.round(audio.byteLength / 1024)} KB 音檔，下載連結 ${Math.round(
      cfg.audioTtlSeconds / 60,
    )} 分鐘內有效。`;
    job.updatedAt = now();
    await putJob(env, job);
  } catch (err) {
    const isTimeout = err instanceof Error && (err.name === "TimeoutError" || err.name === "AbortError");
    await fail(
      isTimeout ? "UPSTREAM_TIMEOUT" : "UPSTREAM_FETCH_ERROR",
      isTimeout
        ? "Azure 合成超時（文字太長或線路慢），quota 已退還。請分段再試。"
        : "呼叫 Azure 失敗，quota 已退還。請再試一次。",
    );
  }
}

export async function getAudio(env: Env, id: string): Promise<ArrayBuffer | null> {
  return env.TTS_MCP_STATE.get(`audio:${id}`, "arrayBuffer");
}