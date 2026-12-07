// 認證：邊緣 gate（x-nine-gate）+ 每個 agent 自己的 agent-id / api-key。
// 比對一律用固定時間比對（先 hash 再逐 byte XOR），避免時間側通道。

import type { Env } from "./config";

export interface AgentRecord {
  id: string;
  key: string;
  name?: string;
  note?: string;
  enabled?: boolean;
  /** 每分鐘請求上限（邊緣另有 rate limit，這層是 per-agent 保險） */
  rpm?: number;
  /** 每月字數配額 */
  monthlyQuota?: number;
  createdAt?: string;
}

const AGENT_ID_RE = /^[a-z0-9](?:[a-z0-9._-]{0,62}[a-z0-9])?$/;

export function isValidAgentId(id: string): boolean {
  return AGENT_ID_RE.test(id);
}

async function sha256Hex(input: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(input));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** 固定時間字串比對。 */
export async function safeEqual(a: string, b: string): Promise<boolean> {
  const [ha, hb] = await Promise.all([sha256Hex(a), sha256Hex(b)]);
  let diff = 0;
  for (let i = 0; i < ha.length; i++) diff |= ha.charCodeAt(i) ^ hb.charCodeAt(i);
  return diff === 0;
}

export function splitGates(env: Env): string[] {
  return (env.TTS_GATES || "")
    .split(",")
    .map((g) => g.trim())
    .filter(Boolean);
}

/** 掃描全部 gate，不提早 break，避免用回傳時間判斷命中哪一個。 */
export async function checkGate(env: Env, provided: string | null): Promise<boolean> {
  const gates = splitGates(env);
  if (gates.length === 0) return false;
  if (!provided) {
    // 仍然燒掉同等工作量
    await Promise.all(gates.map((g) => safeEqual(g, "")));
    return false;
  }
  let ok = false;
  for (const gate of gates) {
    if (await safeEqual(gate, provided)) ok = true;
  }
  return ok;
}

export async function loadAgent(env: Env, agentId: string): Promise<AgentRecord | null> {
  if (!isValidAgentId(agentId)) return null;
  const raw = await env.TTS_AGENTS.get(`agent:${agentId}`, "json");
  if (!raw || typeof raw !== "object") return null;
  const rec = raw as AgentRecord;
  if (typeof rec.id !== "string" || typeof rec.key !== "string" || !rec.key) return null;
  return rec;
}

export interface AgentAuthResult {
  agent: AgentRecord | null;
  reason?: string;
}

/**
 * agent-id / api-key 認證。就算 agent-id 不存在，都會照計一次 hash，
 * 令「存在但錯 key」同「根本冇呢個 id」嘅回應時間一致。
 */
export async function authenticateAgent(
  env: Env,
  agentId: string | null,
  apiKey: string | null,
): Promise<AgentAuthResult> {
  if (!agentId || !apiKey) {
    await safeEqual("missing", "missing");
    return { agent: null, reason: "missing_credentials" };
  }
  const agent = await loadAgent(env, agentId);
  if (!agent) {
    await safeEqual(apiKey, "no-such-agent");
    return { agent: null, reason: "unknown_agent" };
  }
  if (agent.enabled === false) {
    await safeEqual(apiKey, "disabled");
    return { agent: null, reason: "agent_disabled" };
  }
  const ok = await safeEqual(agent.key, apiKey);
  if (!ok) return { agent: null, reason: "bad_key" };
  return { agent };
}