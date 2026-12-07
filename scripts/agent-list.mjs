#!/usr/bin/env node
// 列出所有 agent（唔會印 key；要 key 去 dashboard KV 睇，或者用 --show-keys）。
import { kvId, kvList, kvGet } from "./lib.mjs";

const showKeys = process.argv.includes("--show-keys");
const namespaceId = kvId("TTS_AGENTS");
const keys = kvList(namespaceId, "agent:");

if (keys.length === 0) {
  console.log("（未有 agent）");
  process.exit(0);
}

const rows = [];
for (const keyName of keys.sort()) {
  const raw = kvGet(namespaceId, keyName);
  if (!raw) continue;
  try {
    const rec = JSON.parse(raw);
    rows.push({
      id: rec.id,
      name: rec.name ?? "",
      enabled: rec.enabled !== false ? "yes" : "NO",
      rpm: rec.rpm ?? 30,
      quota: rec.monthlyQuota ?? 100000,
      created: (rec.createdAt ?? "").slice(0, 10),
      key: showKeys ? rec.key : `${String(rec.key ?? "").slice(0, 6)}…`,
    });
  } catch {
    console.log(`⚠️  ${keyName} 唔係合法 JSON`);
  }
}

const header = ["agent-id", "name", "enabled", "rpm", "quota", "created", "key"];
const widths = header.map((h) => Math.max(h.length, ...rows.map((r) => String(r[h.toLowerCase().replace("-", "")] ?? "").length)));
console.log(header.map((h, i) => h.padEnd(widths[i])).join("  "));
for (const r of rows) {
  const cells = [r.id, r.name, r.enabled, r.rpm, r.quota, r.created, r.key];
  console.log(cells.map((c, i) => String(c).padEnd(widths[i])).join("  "));
}
console.log(`\n共 ${rows.length} 個 agent`);