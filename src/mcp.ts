// MCP 層：JSON-RPC 2.0 + 三個 tool（tts / job / quota）。
// 行 Streamable HTTP transport（stateless，一個 POST 一個回應，唔需要 session 黏性）。

import type { AgentRecord } from "./auth";
import type { Env } from "./config";
import { config } from "./config";
import type { JobRecord } from "./jobs";
import { getJob, newJobId, newToken, putJob, runJob, writeLog } from "./jobs";
import { reserve, snapshot } from "./quota";
import type { Limits } from "./quota";
import {
  DEFAULT_VOICE,
  VOICES,
  countChars,
  estimateSeconds,
  isKnownVoice,
  normalizeText,
  preview,
  normalizeRate,
  RATE_MAX,
  RATE_MIN,
  voiceLang,
} from "./ssml";

const SUPPORTED_PROTOCOL_VERSIONS = ["2025-06-18", "2025-03-26", "2024-11-05"];
const DEFAULT_PROTOCOL_VERSION = "2025-06-18";

export interface McpContext {
  env: Env;
  agent: AgentRecord;
  origin: string;
  ctx: ExecutionContext;
  ip?: string;
}

interface JsonRpcRequest {
  jsonrpc: "2.0";
  id?: string | number | null;
  method: string;
  params?: unknown;
}

interface ToolResult {
  content: Array<{ type: "text"; text: string }>;
  structuredContent?: Record<string, unknown>;
  isError?: boolean;
}

type ToolHandler = (mcp: McpContext, args: Record<string, unknown>) => Promise<ToolResult>;

interface ToolDefinition {
  name: string;
  title: string;
  description: string;
  inputSchema: Record<string, unknown>;
  handler: ToolHandler;
}

function okResult(payload: Record<string, unknown>, headline?: string): ToolResult {
  return {
    content: [{ type: "text", text: headline ? `${headline}\n\n${JSON.stringify(payload, null, 2)}` : JSON.stringify(payload, null, 2) }],
    structuredContent: payload,
  };
}

function errResult(code: string, message: string, extra: Record<string, unknown> = {}): ToolResult {
  const payload = { ok: false, code, message, ...extra };
  return {
    content: [{ type: "text", text: `${code}: ${message}` }],
    structuredContent: payload,
    isError: true,
  };
}

function limitsFor(env: Env, agent: AgentRecord): Limits {
  const cfg = config(env);
  const quota = typeof agent.monthlyQuota === "number" && agent.monthlyQuota > 0 ? agent.monthlyQuota : cfg.defaultAgentQuota;
  return { agentQuota: quota, f0Limit: cfg.f0Limit, dailyCap: cfg.dailyCap };
}

function asString(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

// ── Tool: tts ──────────────────────────────────────────────────────────────

const ttsTool: ToolDefinition = {
  name: "tts",
  title: "文字轉語音（Azure Speech）",
  description:
    "把文字轉成 mp3 語音。即刻回 job_id（狀態 pending），唔會等合成完；之後用 job tool 查狀態同拿下載連結。" +
    "預設粵語女聲。quota 以字數計：1 個字元 = 1 quota（中英一樣，連續空白當 1 個）；" +
    "單次上限見 max_chars_per_call，超額會直接拒絕並講明多咗幾多字。",
  inputSchema: {
    type: "object",
    properties: {
      text: { type: "string", description: "要合成的文字（純文字，唔要 SSML）。中文／英文都得。" },
      voice: {
        type: "string",
        description: `語音名，預設 ${DEFAULT_VOICE}。可選：${Object.keys(VOICES).join(", ")}`,
      },
      rate: {
        type: "integer",
        description:
          `語速，相對百分比，預設 0（原速）。範圍 ${RATE_MIN}–${RATE_MAX}：` +
          "10 = 快 10%，-10 = 慢 10%。只影響語速，唔影響音高。",
        minimum: RATE_MIN,
        maximum: RATE_MAX,
      },
    },
    required: ["text"],
    additionalProperties: false,
  },
  async handler(mcp, args) {
    const { env, agent, ctx } = mcp;
    const cfg = config(env);
    const limits = limitsFor(env, agent);

    if (cfg.disabled) {
      return errResult("SERVICE_DISABLED", "TTS 服務暫時關閉（TTS_DISABLED=true），請聯絡管理員。");
    }

    const rawText = asString(args.text);
    if (rawText === null) {
      return errResult("INVALID_ARGUMENT", "text 必須係字串。");
    }
    const text = normalizeText(rawText);
    if (!text) {
      return errResult("EMPTY_TEXT", "text 係空白，冇嘢可以合成。");
    }

    const voice = asString(args.voice) ?? DEFAULT_VOICE;
    if (!isKnownVoice(voice)) {
      return errResult("UNKNOWN_VOICE", `唔支援語音「${voice}」。`, {
        allowed_voices: Object.keys(VOICES),
        default_voice: DEFAULT_VOICE,
      });
    }

    const rate = normalizeRate(args.rate);

    const chars = countChars(text);
    if (chars > cfg.maxTextChars) {
      return errResult(
        "TEXT_TOO_LONG",
        `今次輸入 ${chars} 字，超過單次上限 ${cfg.maxTextChars} 字，多咗 ${chars - cfg.maxTextChars} 字。請分段後再呼叫。`,
        { chars, max_chars_per_call: cfg.maxTextChars, over_by: chars - cfg.maxTextChars },
      );
    }

    const reserved = await reserve(env, agent.id, chars, limits);
    if (!reserved.ok) {
      const remain = reserved.f0Remain;
      const message =
        reserved.code === "DAILY_CAP_EXCEEDED"
          ? `全服務今日已用滿（上限 ${cfg.dailyCap} 字／日），今次要 ${chars} 字，超出 ${reserved.over} 字。請明日再試。`
          : reserved.code === "AGENT_QUOTA_EXCEEDED"
            ? `你今個月剩 ${reserved.agentRemain} 字，今次要 ${chars} 字，超出 ${reserved.over} 字。`
            : `F0 今個月只剩 ${remain} 字，今次要 ${chars} 字，超出 ${reserved.over} 字。請等下個月 1 號重置。`;
      return errResult(reserved.code, message, {
        requested_chars: chars,
        over_by: reserved.over,
        quota_used: reserved.agentUsed,
        quota_remain: reserved.f0Remain,
        agent_quota_remain: reserved.agentRemain,
        month: reserved.month,
      });
    }

    const now = new Date().toISOString();
    const job: JobRecord = {
      id: newJobId(),
      agentId: agent.id,
      status: "pending",
      chars,
      voice,
      rate,
      createdAt: now,
      updatedAt: now,
      audioToken: newToken(),
    };
    await putJob(env, job);

    await writeLog(env, {
      ts: now,
      agentId: agent.id,
      jobId: job.id,
      chars,
      voice,
      rate,
      preview: preview(text),
      ip: mcp.ip,
    });

    ctx.waitUntil(runJob(env, job, text));

    return okResult({
      ok: true,
      job_id: job.id,
      status: "pending",
      chars,
      voice,
      rate,
      lang: voiceLang(voice),
      est_seconds: estimateSeconds(chars, voice, rate),
      quota_used: reserved.agentUsed,
      quota_remain: reserved.f0Remain,
      agent_quota_remain: reserved.agentRemain,
      month: reserved.month,
      poll_after_ms: 1500,
      next: "用 job tool 傳 job_id 查狀態；成功後會回一條限時下載連結。",
    });
  },
};

// ── Tool: job ──────────────────────────────────────────────────────────────

function jobPayload(mcp: McpContext, job: JobRecord, snap: Awaited<ReturnType<typeof snapshot>>) {
  const cfg = config(mcp.env);
  const downloadUrl =
    job.status === "success" ? `${mcp.origin}/audio/${job.id}?t=${job.audioToken}` : undefined;
  const stale =
    (job.status === "pending" || job.status === "in-progress") &&
    Date.now() - Date.parse(job.createdAt) > 120_000;

  return {
    ok: job.status === "success",
    job_id: job.id,
    status: job.status,
    msg: stale
      ? "合成超過 2 分鐘仍未完成，可能已中斷。建議用 tts 重新提交（會重新計 quota）。"
      : job.msg ?? (job.status === "pending" ? "排隊中，請 1-2 秒後再查。" : "合成中，請稍後再查。"),
    chars: job.chars,
    voice: job.voice,
    created_at: job.createdAt,
    updated_at: job.updatedAt,
    ...(job.errorCode ? { error_code: job.errorCode } : {}),
    ...(downloadUrl ? { download_url: downloadUrl } : {}),
    ...(job.expiresAt ? { download_expires_at: job.expiresAt } : {}),
    ...(job.audioBytes ? { audio_bytes: job.audioBytes } : {}),
    audio_ttl_seconds: cfg.audioTtlSeconds,
    month: snap.month,
    quota_used: snap.agentUsed,
    quota_remain: snap.f0Remain,
    agent_quota: snap.agentUsed + snap.agentRemain,
    agent_quota_remain: snap.agentRemain,
  };
}

const jobTool: ToolDefinition = {
  name: "job",
  title: "查合成狀態",
  description:
    "用 job_id 查狀態：pending / in-progress / success / error。成功時回傳限時 mp3 下載網址（過期後雲上會自動刪除），" +
    "同時回 quota_used（你今個月用咗幾多）同 quota_remain（成個 F0 今個月仲剩幾多）。",
  inputSchema: {
    type: "object",
    properties: { job_id: { type: "string", description: "tts 回傳的 job_id" } },
    required: ["job_id"],
    additionalProperties: false,
  },
  async handler(mcp, args) {
    const jobId = asString(args.job_id);
    if (!jobId) return errResult("INVALID_ARGUMENT", "job_id 必須係字串。");

    const job = await getJob(mcp.env, jobId);
    // 唔可以偷睇其他 agent 嘅 job
    if (!job || job.agentId !== mcp.agent.id) {
      return errResult("JOB_NOT_FOUND", "搵唔到呢個 job（或者唔屬於你）。", { job_id: jobId });
    }

    const snap = await snapshot(mcp.env, mcp.agent.id, limitsFor(mcp.env, mcp.agent));
    const payload = jobPayload(mcp, job, snap);

    if (job.status === "error") {
      return {
        content: [{ type: "text", text: `ERROR: ${job.msg ?? job.errorCode ?? "合成失敗"}\n\n${JSON.stringify(payload, null, 2)}` }],
        structuredContent: payload,
        isError: true,
      };
    }
    return okResult(payload, job.status === "success" ? "合成完成，請用 download_url 取 mp3。" : undefined);
  },
};

// ── Tool: quota ────────────────────────────────────────────────────────────

const quotaTool: ToolDefinition = {
  name: "quota",
  title: "查 quota 用量",
  description:
    "查今個月 quota：quota_used（呢個 agent 用咗幾多字）、quota_remain（成個 Azure F0 今個月仲剩幾多字）、" +
    "agent_quota_remain（你自己仲剩幾多）、每日上限。quota 單位 = 字元數。",
  inputSchema: { type: "object", properties: {}, additionalProperties: false },
  async handler(mcp) {
    const cfg = config(mcp.env);
    const snap = await snapshot(mcp.env, mcp.agent.id, limitsFor(mcp.env, mcp.agent));
    return okResult({
      ok: true,
      agent_id: mcp.agent.id,
      month: snap.month,
      quota_used: snap.agentUsed,
      quota_remain: snap.f0Remain,
      agent_quota: snap.agentUsed + snap.agentRemain,
      agent_quota_remain: snap.agentRemain,
      f0_limit: snap.f0Limit,
      f0_used: snap.f0Used,
      daily_used: snap.dayUsed,
      daily_cap: snap.dailyCap,
      max_chars_per_call: cfg.maxTextChars,
      unit: "1 個字元 = 1 quota（中英一樣；連續空白當 1 個）",
    });
  },
};

const TOOLS: ToolDefinition[] = [ttsTool, jobTool, quotaTool];

export function toolCatalog() {
  return TOOLS.map((t) => ({
    name: t.name,
    title: t.title,
    description: t.description,
    inputSchema: t.inputSchema,
  }));
}

// ── JSON-RPC ───────────────────────────────────────────────────────────────

function rpcError(id: string | number | null | undefined, code: number, message: string, data?: unknown) {
  return { jsonrpc: "2.0", id: id ?? null, error: { code, message, ...(data ? { data } : {}) } };
}

function rpcResult(id: string | number | null | undefined, result: unknown) {
  return { jsonrpc: "2.0", id: id ?? null, result };
}

function negotiateVersion(clientVersion: string | undefined): string {
  return clientVersion && SUPPORTED_PROTOCOL_VERSIONS.includes(clientVersion)
    ? clientVersion
    : DEFAULT_PROTOCOL_VERSION;
}

async function handleCall(mcp: McpContext, message: JsonRpcRequest): Promise<unknown> {
  const { id, method } = message;
  const params = (message.params ?? {}) as Record<string, unknown>;

  switch (method) {
    case "initialize": {
      const clientVersion = asString(params.protocolVersion) ?? undefined;
      return rpcResult(id, {
        protocolVersion: negotiateVersion(clientVersion),
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: "nine-tts-mcp", version: config(mcp.env).version },
        instructions:
          "Azure Speech 文字轉語音。流程：tts 拿 job_id → job 查狀態（pending/in-progress/success/error）→ success 時用 download_url 下載 mp3（限時有效）。" +
          "quota 查今個月剩幾多字。quota 以字數計，超額會拒絕並講明多咗幾多。",
      });
    }
    case "ping":
      return rpcResult(id, {});
    case "tools/list":
      return rpcResult(id, { tools: toolCatalog() });
    case "tools/call": {
      const name = asString(params.name);
      const args = (params.arguments ?? {}) as Record<string, unknown>;
      const tool = TOOLS.find((t) => t.name === name);
      if (!tool) return rpcError(id, -32602, `Unknown tool: ${name ?? "(missing)"}`);
      const result = await tool.handler(mcp, args);
      return rpcResult(id, result);
    }
    default:
      return rpcError(id, -32601, `Method not found: ${method}`);
  }
}

/** 處理一條 JSON-RPC 訊息；回 null 代表呢個係 notification，唔需要回應。 */
async function handleMessage(mcp: McpContext, message: JsonRpcRequest): Promise<unknown> {
  const isNotification = !("id" in message) || message.id === undefined;
  if (isNotification) {
    // notifications/initialized、notifications/cancelled 等都唔需要回應
    return null;
  }
  return handleCall(mcp, message);
}

export async function handleRpc(mcp: McpContext, body: unknown): Promise<unknown> {
  if (Array.isArray(body)) {
    const results = await Promise.all(body.map((m) => handleMessage(mcp, m as JsonRpcRequest)));
    const filtered = results.filter((r) => r !== null);
    return filtered.length > 0 ? filtered : null;
  }
  if (!body || typeof body !== "object") {
    return rpcError(null, -32600, "Invalid Request");
  }
  return handleMessage(mcp, body as JsonRpcRequest);
}