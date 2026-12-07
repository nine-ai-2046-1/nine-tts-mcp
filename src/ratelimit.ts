/**
 * per-agent 固定窗口限流（Durable Object）
 *
 * 為什麼唔用 Workers 內建 RateLimit binding：
 *   實測（2026-12-07，HKG colo）連續 38 個獨立請求，每個只 call limit() 一次，
 *   全部 200、0 個拒絕；而同一個請求內連續 call 35 次就會在 31 次後開始拒絕。
 *   即係 binding 的計數唔會跨請求累積 → 對「每個請求只檢查一次」的真實流量無效。
 *   → 改用 Durable Object：單一實例、強一致、記憶體內計數 + storage alarm 清理。
 *
 * 一個 agent = 一個 DO 實例（idFromName(agent.id)）。
 */
import { DurableObject } from "cloudflare:workers";

type Window = { start: number; count: number };

export class RateLimiter extends DurableObject {
  private mem: Window | null = null;

  async take(limit: number, periodMs: number): Promise<{ success: boolean; count: number; resetIn: number }> {
    const now = Date.now();
    let w = this.mem ?? ((await this.ctx.storage.get<Window>("w")) ?? null);

    if (!w || now - w.start >= periodMs) {
      w = { start: now, count: 0 };
    }

    const resetIn = Math.max(0, w.start + periodMs - now);

    if (w.count >= limit) {
      this.mem = w;
      return { success: false, count: w.count, resetIn };
    }

    w.count += 1;
    this.mem = w;
    // 唔等寫入完成（best effort），記憶體係即時來源
    this.ctx.storage.put("w", w).catch(() => {});
    if (w.count === 1) {
      this.ctx.storage.setAlarm(w.start + periodMs).catch(() => {});
    }
    return { success: true, count: w.count, resetIn };
  }

  async alarm(): Promise<void> {
    // 窗口過期後清走舊計數，順手釋放 storage
    const w = this.mem ?? ((await this.ctx.storage.get<Window>("w")) ?? null);
    if (!w || Date.now() - w.start >= 60_000) {
      this.mem = null;
      await this.ctx.storage.delete("w");
      return;
    }
    await this.ctx.storage.setAlarm(w.start + 60_000);
  }
}