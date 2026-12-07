#!/usr/bin/env node
// 停用（或加 --delete 徹底刪除）一個 agent。
import { agentEnvPath, kvDelete, kvGet, kvId, kvPut } from "./lib.mjs";
import { existsSync, unlinkSync } from "node:fs";

const agentId = process.argv[2];
const hard = process.argv.includes("--delete");
if (!agentId || agentId.startsWith("--")) {
  console.error("用法: node scripts/agent-revoke.mjs <agent-id> [--delete]");
  process.exit(2);
}

const namespaceId = kvId("TTS_AGENTS");
const raw = kvGet(namespaceId, `agent:${agentId}`);
if (!raw) {
  console.error(`搵唔到 agent: ${agentId}`);
  process.exit(1);
}

if (hard) {
  kvDelete(namespaceId, `agent:${agentId}`);
  console.log(`✔ 已徹底刪除 agent:${agentId}（歷史用量同 log 保留）`);
} else {
  const rec = JSON.parse(raw);
  rec.enabled = false;
  rec.updatedAt = new Date().toISOString();
  kvPut(namespaceId, `agent:${agentId}`, JSON.stringify(rec));
  console.log(`✔ 已停用 agent:${agentId}（key 即時失效；要復用得重新 agent-add）`);
}

const envPath = agentEnvPath(agentId);
if (existsSync(envPath)) {
  unlinkSync(envPath);
  console.log(`  已刪本機憑證 ${envPath}`);
}