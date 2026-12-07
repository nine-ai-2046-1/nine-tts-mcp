// HTTP 入口：MCP endpoint、限時音檔下載、健康檢查。
// 三層防護次序：邊緣 WAF gate → 邊緣 rate limit → Worker per-agent 認證 + RPM + 月度 quota。

import { authenticateAgent, checkGate, splitGates } from "./auth";
import { config } from "./config";
import type { Env } from "./config";
import { getAudio, getJob } from "./jobs";
import { handleRpc } from "./mcp";

const MAX_BODY_BYTES = 256 * 1024; // 一次最多 1200 字，256KB 好鬆動
const CORS_HEADERS: Record<string, string> = {
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "GET, POST, DELETE, OPTIONS",
  "access-control-allow-headers":
    "content-type, accept, authorization, mcp-protocol-version, mcp-session-id, x-nine-gate, x-nine-agent-id, x-nine-agent-key",
  "access-control-expose-headers": "mcp-session-id",
  "access-control-max-age": "86400",
};

function json(data: unknown, status = 200, extra: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(data, null, 2), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
      ...CORS_HEADERS,
      ...extra,
    },
  });
}

function rpcErrorResponse(status: number, code: number, message: string, extra: Record<string, string> = {}): Response {
  return json({ jsonrpc: "2.0", id: null, error: { code, message } }, status, extra);
}

function cors(response: Response): Response {
  const headers = new Headers(response.headers);
  for (const [k, v] of Object.entries(CORS_HEADERS)) headers.set(k, v);
  return new Response(response.body, { status: response.status, headers });
}

async function handleAudio(env: Env, url: URL, id: string, headOnly = false): Promise<Response> {
  const token = url.searchParams.get("t");
  if (!token) return json({ ok: false, error: "missing_token" }, 401);

  const job = await getJob(env, id);
  if (!job) return json({ ok: false, error: "not_found_or_expired" }, 404);
  if (job.audioToken !== token) return json({ ok: false, error: "invalid_token" }, 403);
  if (job.status !== "success") return json({ ok: false, error: "job_not_ready", status: job.status }, 409);

  const audio = await getAudio(env, id);
  if (!audio || audio.byteLength === 0) {
    return json({ ok: false, error: "expired", message: "音檔已過期並由雲端刪除，請重新合成。" }, 410);
  }

  const remaining = job.expiresAt
    ? Math.max(0, Math.floor((Date.parse(job.expiresAt) - Date.now()) / 1000))
    : 0;

  return new Response(headOnly ? null : audio, {
    status: 200,
    headers: {
      "content-type": "audio/mpeg",
      "content-length": String(audio.byteLength),
      "content-disposition": `inline; filename="nine-tts-${id.slice(0, 8)}.mp3"`,
      "cache-control": `private, max-age=${remaining}`,
      "x-content-type-options": "nosniff",
      ...CORS_HEADERS,
    },
  });
}

async function handleMcp(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
  const cfg = config(env);
  const url = new URL(request.url);

  // ── 第 3 層：Worker 內 gate（邊緣 WAF 已擋，這層係萬一 WAF 規則被移除的保險）
  const gate = request.headers.get("x-nine-gate");
  if (!(await checkGate(env, gate))) {
    return rpcErrorResponse(403, -32001, "gate_required");
  }

  // ── 第 3 層：per-agent 認證
  const agentId = request.headers.get("x-nine-agent-id");
  const apiKey = request.headers.get("x-nine-agent-key");
  const auth = await authenticateAgent(env, agentId, apiKey);
  if (!auth.agent) {
    return rpcErrorResponse(401, -32002, `unauthorized: ${auth.reason ?? "invalid_credentials"}`);
  }
  const agent = auth.agent;

  // ── 第 3 層：per-agent RPM
  const rpm = typeof agent.rpm === "number" && agent.rpm > 0 ? agent.rpm : 30;
  const limiter = env.RATE_LIMITER.get(env.RATE_LIMITER.idFromName(`agent:${agent.id}`));
  const limited = await limiter.take(rpm, 60_000);
  if (!limited.success) {
    return rpcErrorResponse(429, -32003, `rate_limited: 每分鐘上限 ${rpm} 次（${Math.ceil(limited.resetIn / 1000)} 秒後重試）`);
  }

  if (request.method !== "POST") {
    return json({ ok: false, error: "method_not_allowed", hint: "MCP 只接受 POST /mcp（stateless Streamable HTTP）" }, 405, {
      allow: "POST, DELETE",
    });
  }

  const declared = Number(request.headers.get("content-length") ?? "0");
  if (declared > MAX_BODY_BYTES) {
    return rpcErrorResponse(413, -32004, "payload_too_large");
  }

  const raw = await request.text();
  if (raw.length > MAX_BODY_BYTES) {
    return rpcErrorResponse(413, -32004, "payload_too_large");
  }

  let body: unknown;
  try {
    body = JSON.parse(raw);
  } catch {
    return rpcErrorResponse(400, -32700, "Parse error");
  }

  const mcp = {
    env,
    agent,
    origin: url.origin,
    ctx,
    ip: request.headers.get("cf-connecting-ip") ?? undefined,
  };

  const result = await handleRpc(mcp, body);
  if (result === null) {
    // notification：202，無 body
    return new Response(null, { status: 202, headers: { ...CORS_HEADERS, "mcp-session-id": sessionId(agent.id) } });
  }
  return json(result, 200, { "mcp-session-id": sessionId(agent.id), "mcp-protocol-version": "2025-06-18" });
}

/** stateless：session id 只係方便 client 記錄，唔用嚟存狀態。 */
function sessionId(agentId: string): string {
  return `nine-tts-${agentId}`;
}

export { RateLimiter } from "./ratelimit";

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);
    const path = url.pathname;
    const cfg = config(env);

    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: CORS_HEADERS });
    }

    // 音檔下載：靠 job 內的一次性 token，唔需要 gate（方便電話／瀏覽器直接開）
    // HEAD 一齊接受：好多 player / CDN / 下載器會先探 HEAD，唔支援會被當成檔案唔存在
    if (path.startsWith("/audio/") && (request.method === "GET" || request.method === "HEAD")) {
      const id = path.slice("/audio/".length);
      if (!/^[a-f0-9]{32}$/.test(id)) return json({ ok: false, error: "bad_id" }, 400);
      const res = await handleAudio(env, url, id, request.method === "HEAD");
      return cors(res);
    }

    if (path === "/__health") {
      if (!(await checkGate(env, request.headers.get("x-nine-gate")))) {
        return json({ ok: false, error: "gate_required" }, 403);
      }
      return json({
        ok: true,
        service: "nine-tts-mcp",
        version: cfg.version,
        gate: "on",
        gates: splitGates(env).length,
        ts: new Date().toISOString(),
      });
    }

    if (path === "/__rlcheck") {
      // 診斷用：用一次性 probe key 連續打 35 次，睇 rate limit binding 有冇真的擋。
      if (!(await checkGate(env, request.headers.get("x-nine-gate")))) {
        return json({ ok: false, error: "gate_required" }, 403);
      }
      // 固定 key：避免每次呼叫都新建一個 DO 實例
      const probe = "probe:diagnostic";
      const stub = env.RATE_LIMITER.get(env.RATE_LIMITER.idFromName(probe));
      const results: boolean[] = [];
      for (let i = 0; i < 35; i++) {
        const r = await stub.take(30, 60_000);
        results.push(r.success);
      }
      const denied = results.filter((x) => !x).length;
      return json({ ok: true, probe, denied, allowed: results.length - denied, firstDeniedAt: results.indexOf(false) });
    }

    if (path === "/mcp") {
      return handleMcp(request, env, ctx);
    }

    if (path === "/" || path === "") {
      return json({
        ok: true,
        service: "nine-tts-mcp",
        version: cfg.version,
        mcp_endpoint: `${url.origin}/mcp`,
        tools: ["tts", "job", "quota"],
        auth_headers: ["x-nine-gate", "x-nine-agent-id", "x-nine-agent-key"],
      });
    }

    return json({ ok: false, error: "not_found" }, 404);
  },
};