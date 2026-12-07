// 用量帳本：一個月一個 KV 文件，記全局總數、當日用量、每個 agent 的用量。
// quota 單位 = 字元（1 個字元 = 1 quota）。中英都係數字元，最簡單易明。

import type { Env } from "./config";
import { TTL_USAGE } from "./config";

export interface UsageDoc {
  /** 全服務本月已用字元（不含 offset） */
  total: number;
  /** 當日（UTC）日期 */
  day: string;
  /** 當日已用字元 */
  dayUsed: number;
  /** 每個 agent 本月已用字元 */
  agents: Record<string, number>;
}

export function monthKey(d = new Date()): string {
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
}

export function dayKey(d = new Date()): string {
  return d.toISOString().slice(0, 10);
}

function emptyDoc(today: string): UsageDoc {
  return { total: 0, day: today, dayUsed: 0, agents: {} };
}

async function readUsage(env: Env, month: string): Promise<UsageDoc> {
  const raw = await env.TTS_MCP_STATE.get(`usage:${month}`, "json");
  const today = dayKey();
  if (!raw || typeof raw !== "object") return emptyDoc(today);
  const doc = raw as Partial<UsageDoc>;
  const usage: UsageDoc = {
    total: typeof doc.total === "number" ? doc.total : 0,
    day: typeof doc.day === "string" ? doc.day : today,
    dayUsed: typeof doc.dayUsed === "number" ? doc.dayUsed : 0,
    agents: doc.agents && typeof doc.agents === "object" ? { ...doc.agents } : {},
  };
  if (usage.day !== today) {
    usage.day = today;
    usage.dayUsed = 0;
  }
  return usage;
}

async function writeUsage(env: Env, month: string, doc: UsageDoc): Promise<void> {
  await env.TTS_MCP_STATE.put(`usage:${month}`, JSON.stringify(doc), {
    expirationTtl: TTL_USAGE,
  });
}

/** offset：由 Azure Monitor 對帳後手動補上的「本服務以外已消耗」字元。 */
export async function getOffset(env: Env, month: string): Promise<number> {
  const raw = await env.TTS_MCP_STATE.get(`offset:${month}`);
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? n : 0;
}

export interface Limits {
  agentQuota: number;
  f0Limit: number;
  dailyCap: number;
}

export interface ReserveOk {
  ok: true;
  month: string;
  agentUsed: number;
  agentRemain: number;
  f0Used: number;
  f0Remain: number;
  dayUsed: number;
}

export interface ReserveFail {
  ok: false;
  code: "AGENT_QUOTA_EXCEEDED" | "F0_QUOTA_EXCEEDED" | "DAILY_CAP_EXCEEDED";
  month: string;
  requested: number;
  over: number;
  agentUsed: number;
  agentRemain: number;
  f0Used: number;
  f0Remain: number;
  dayUsed: number;
}

export type ReserveResult = ReserveOk | ReserveFail;

/**
 * 先檢查後落帳（reserve）。一通過就即時扣，失敗的合成會 refund。
 * 寧願偏保守都唔好超支：quota 一爆就係成個月冇聲。
 */
export async function reserve(
  env: Env,
  agentId: string,
  chars: number,
  limits: Limits,
): Promise<ReserveResult> {
  const month = monthKey();
  const doc = await readUsage(env, month);
  const offset = await getOffset(env, month);

  const agentUsed = doc.agents[agentId] ?? 0;
  const agentRemain = Math.max(0, limits.agentQuota - agentUsed);
  const f0Used = doc.total + offset;
  const f0Remain = Math.max(0, limits.f0Limit - f0Used);
  const dayRemain = Math.max(0, limits.dailyCap - doc.dayUsed);

  const base = { month, requested: chars, agentUsed, agentRemain, f0Used, f0Remain, dayUsed: doc.dayUsed };

  if (chars > agentRemain) {
    return { ok: false, code: "AGENT_QUOTA_EXCEEDED", over: chars - agentRemain, ...base };
  }
  if (chars > f0Remain) {
    return { ok: false, code: "F0_QUOTA_EXCEEDED", over: chars - f0Remain, ...base };
  }
  if (chars > dayRemain) {
    return { ok: false, code: "DAILY_CAP_EXCEEDED", over: chars - dayRemain, ...base };
  }

  doc.total += chars;
  doc.dayUsed += chars;
  doc.agents[agentId] = agentUsed + chars;
  await writeUsage(env, month, doc);

  return {
    ok: true,
    month,
    agentUsed: doc.agents[agentId]!,
    agentRemain: Math.max(0, limits.agentQuota - doc.agents[agentId]!),
    f0Used: doc.total + offset,
    f0Remain: Math.max(0, limits.f0Limit - (doc.total + offset)),
    dayUsed: doc.dayUsed,
  };
}

/** 合成失敗時退回已扣的 quota（不會退到負數）。 */
export async function refund(env: Env, agentId: string, chars: number): Promise<void> {
  const month = monthKey();
  const doc = await readUsage(env, month);
  doc.total = Math.max(0, doc.total - chars);
  doc.dayUsed = Math.max(0, doc.dayUsed - chars);
  const used = doc.agents[agentId] ?? 0;
  doc.agents[agentId] = Math.max(0, used - chars);
  await writeUsage(env, month, doc);
}

export interface UsageSnapshot {
  month: string;
  agentUsed: number;
  agentRemain: number;
  f0Used: number;
  f0Remain: number;
  f0Limit: number;
  dayUsed: number;
  dailyCap: number;
}

export async function snapshot(env: Env, agentId: string, limits: Limits): Promise<UsageSnapshot> {
  const month = monthKey();
  const doc = await readUsage(env, month);
  const offset = await getOffset(env, month);
  const agentUsed = doc.agents[agentId] ?? 0;
  const f0Used = doc.total + offset;
  return {
    month,
    agentUsed,
    agentRemain: Math.max(0, limits.agentQuota - agentUsed),
    f0Used,
    f0Remain: Math.max(0, limits.f0Limit - f0Used),
    f0Limit: limits.f0Limit,
    dayUsed: doc.dayUsed,
    dailyCap: limits.dailyCap,
  };
}