#!/usr/bin/env node
// 同 Azure 對帳：Azure Monitor 的 SynthesizedCharacters（官方計費字元數）
// vs 我們 KV 帳本。有落差可以 --apply 寫入 offset，令 quota_remain 準返。
// 用法: node scripts/azure-usage.mjs [--apply]
import { execFileSync } from "node:child_process";
import { kvGet, kvId, kvPut } from "./lib.mjs";

const args = process.argv.slice(2);
const apply = args.includes("--apply");

const SUBSCRIPTION = "9351508c-abc9-4e06-8b7d-4fe5627557ad";
const RESOURCE =
  `/subscriptions/${SUBSCRIPTION}/resourceGroups/f0-resources` +
  `/providers/Microsoft.CognitiveServices/accounts/f0-speech-eastasia`;
const F0_LIMIT = Number(process.env.F0_MONTHLY_CHAR_LIMIT ?? 500000);

const now = new Date();
const month = `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, "0")}`;
const monthStart = `${month}-01T00:00:00Z`;
const end = now.toISOString().replace(/\.\d+Z$/, "Z");

function azureTotal() {
  const out = execFileSync(
    "az",
    [
      "monitor", "metrics", "list",
      "--resource", RESOURCE,
      "--metric", "SynthesizedCharacters",
      "--aggregation", "Total",
      "--interval", "PT1H",
      "--start-time", monthStart,
      "--end-time", end,
      "-o", "json",
    ],
    { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 },
  );
  const data = JSON.parse(out);
  let sum = 0;
  for (const series of data.value ?? []) {
    for (const point of series.timeseries?.[0]?.data ?? []) sum += point.total ?? 0;
  }
  return Math.round(sum);
}

const namespaceId = kvId("TTS_MCP_STATE");
const usageRaw = kvGet(namespaceId, `usage:${month}`);
const usage = usageRaw ? JSON.parse(usageRaw) : { total: 0, agents: {} };
const offsetRaw = kvGet(namespaceId, `offset:${month}`);
const offset = Number(offsetRaw ?? 0) || 0;

const az = azureTotal();
const ours = usage.total ?? 0;
const drift = az - (ours + offset);

console.log(`月份            ${month}（UTC）`);
console.log(`Azure 官方       ${az} 字`);
console.log(`我哋帳本         ${ours} 字`);
console.log(`已補 offset      ${offset} 字`);
console.log(`差額 (Azure-我)  ${drift} 字`);
console.log(`F0 上限          ${F0_LIMIT} 字`);
console.log(`實際剩餘        ${Math.max(0, F0_LIMIT - az)} 字`);
console.log("");

const agents = Object.entries(usage.agents ?? {});
if (agents.length) {
  console.log("各 agent 本月用量：");
  for (const [id, chars] of agents.sort((a, b) => b[1] - a[1])) {
    console.log(`  ${id.padEnd(20)} ${chars} 字`);
  }
}

if (Math.abs(drift) > 50) {
  console.log("");
  if (apply) {
    const next = Math.max(0, az - ours);
    kvPut(namespaceId, `offset:${month}`, String(next));
    console.log(`✔ 已寫入 offset:${month} = ${next}（quota_remain 會即時反映）`);
  } else {
    console.log(`⚠️  差 ${drift} 字（>50）。可能係有人直接用 Azure key，或者 KV 帳本寫入被限流。`);
    console.log("   要同步就再跑一次加 --apply。");
  }
} else {
  console.log("\n✔ 帳本同 Azure 一致（差額 ≤ 50 字）");
}