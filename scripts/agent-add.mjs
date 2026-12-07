#!/usr/bin/env node
// 新增／輪換一個 agent：寫入 KV，並在本機留一份 600 權限的 env 檔。
// 用法：
//   node scripts/agent-add.mjs <agent-id> [--name "顯示名"] [--note "備註"] [--rpm 30] [--quota 100000] [--key <自訂>]
import { randomBytes } from "node:crypto";
import {
  CONFIG_DIR,
  agentEnvPath,
  baseUrlFromToml,
  ensureConfigDir,
  kvId,
  kvPut,
  readGates,
  readIfExists,
  writePrivateFile,
} from "./lib.mjs";

const args = process.argv.slice(2);
const agentId = args[0];
if (!agentId || agentId.startsWith("--")) {
  console.error("用法: node scripts/agent-add.mjs <agent-id> [--name N] [--note N] [--rpm N] [--quota N] [--key K]");
  process.exit(2);
}
if (!/^[a-z0-9](?:[a-z0-9._-]{0,62}[a-z0-9])?$/.test(agentId)) {
  console.error("agent-id 只准 a-z 0-9 . _ -，1-64 字，頭尾要英數");
  process.exit(2);
}

function flag(name, fallback) {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
}

const name = flag("name", agentId);
const note = flag("note", "");
const rpm = Number(flag("rpm", "30"));
const quota = Number(flag("quota", "100000"));
const providedKey = flag("key", "");
const key = providedKey || randomBytes(24).toString("hex");

const namespaceId = kvId("TTS_AGENTS");
const record = {
  id: agentId,
  key,
  name,
  note,
  enabled: true,
  rpm: Number.isFinite(rpm) && rpm > 0 ? rpm : 30,
  monthlyQuota: Number.isFinite(quota) && quota > 0 ? quota : 100000,
  createdAt: new Date().toISOString(),
  updatedAt: new Date().toISOString(),
};

kvPut(namespaceId, `agent:${agentId}`, JSON.stringify(record));

ensureConfigDir();
const gates = readGates();
const gate = gates[0]?.gate ?? "";
const envPath = agentEnvPath(agentId);
const existing = readIfExists(envPath);
if (existing && !existing.includes(`NINE_TTS_AGENT_KEY=${key}`)) {
  // 保留舊 gate / url 寫法，只換 key 行
  const updated = existing
    .split("\n")
    .map((line) => (line.startsWith("NINE_TTS_AGENT_KEY=") ? `NINE_TTS_AGENT_KEY=${key}` : line))
    .join("\n");
  writePrivateFile(envPath, updated);
} else {
  writePrivateFile(
    envPath,
    [
      `NINE_TTS_URL=${baseUrlFromToml()}`,
      `NINE_TTS_GATE=${gate}`,
      `NINE_TTS_AGENT_ID=${agentId}`,
      `NINE_TTS_AGENT_KEY=${key}`,
      "",
    ].join("\n"),
  );
}

console.log(`✔ agent ${agentId} 已寫入 KV（TTS_AGENTS）`);
console.log(`  name=${name} rpm=${record.rpm} monthlyQuota=${record.monthlyQuota}`);
console.log(`  api-key = ${key}`);
console.log(`  本機憑證 = ${envPath}（600）`);
if (!gate) {
  console.log("⚠️  未見 gates.tsv，記得跑 scripts/gate-add.sh <機名> 之後再填 NINE_TTS_GATE");
}
console.log(`  dashboard: https://dash.cloudflare.com/f00aad142d5151b962fc5af7bcd88395/workers/kv/namespaces/${namespaceId}`);
console.log(`  config dir: ${CONFIG_DIR}`);