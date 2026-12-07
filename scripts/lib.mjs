// 共用工具：讀 wrangler.toml 取 namespace id、呼叫 wrangler、本機設定目錄。
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync, existsSync, chmodSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

export const ROOT = fileURLToPath(new URL("..", import.meta.url));
export const CONFIG_DIR = join(homedir(), ".config", "nine-tts-mcp");

export function ensureConfigDir() {
  mkdirSync(CONFIG_DIR, { recursive: true, mode: 0o700 });
}

export function kvId(binding) {
  const toml = readFileSync(join(ROOT, "wrangler.toml"), "utf8");
  const blocks = toml.split("[[kv_namespaces]]").slice(1);
  for (const block of blocks) {
    const bind = /binding\s*=\s*"([^"]+)"/.exec(block)?.[1];
    const id = /id\s*=\s*"([^"]+)"/.exec(block)?.[1];
    if (bind === binding) return id;
  }
  throw new Error(`wrangler.toml 搵唔到 KV binding: ${binding}`);
}

export function wrangler(args, opts = {}) {
  try {
    return execFileSync("npx", ["wrangler", ...args], {
      cwd: ROOT,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      ...opts,
    });
  } catch (err) {
    const stderr = err.stderr?.toString?.() ?? "";
    throw new Error(`wrangler ${args.join(" ")} 失敗：${stderr.slice(0, 800) || err.message}`);
  }
}

export function kvPut(namespaceId, key, value, extraArgs = []) {
  return wrangler(["kv", "key", "put", `--namespace-id=${namespaceId}`, "--remote", key, value, ...extraArgs]);
}

export function kvGet(namespaceId, key) {
  try {
    return wrangler(["kv", "key", "get", `--namespace-id=${namespaceId}`, "--remote", key]);
  } catch {
    return null;
  }
}

export function kvList(namespaceId, prefix) {
  const out = wrangler(["kv", "key", "list", `--namespace-id=${namespaceId}`, "--remote", `--prefix=${prefix}`]);
  const parsed = JSON.parse(out);
  return Array.isArray(parsed) ? parsed.map((k) => k.name) : [];
}

export function kvDelete(namespaceId, key) {
  return wrangler(["kv", "key", "delete", `--namespace-id=${namespaceId}`, "--remote", key]);
}

export function writePrivateFile(path, content) {
  writeFileSync(path, content, { mode: 0o600 });
  chmodSync(path, 0o600);
}

export function readIfExists(path) {
  return existsSync(path) ? readFileSync(path, "utf8") : null;
}

export function agentEnvPath(agentId) {
  return join(CONFIG_DIR, `agent-${agentId}.env`);
}

export function gatesPath() {
  return join(CONFIG_DIR, "gates.tsv");
}

export function readGates() {
  const raw = readIfExists(gatesPath());
  if (!raw) return [];
  return raw
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith("#"))
    .map((line) => {
      const [machine, gate] = line.split(/\t+/);
      return { machine, gate };
    })
    .filter((g) => g.machine && g.gate);
}

export function baseUrlFromToml() {
  const toml = readFileSync(join(ROOT, "wrangler.toml"), "utf8");
  const host = /pattern\s*=\s*"([^"]+)"/.exec(toml)?.[1];
  return host ? `https://${host}` : "https://nine-tts-mcp.gee2046.com";
}