import { selectNativeExportDiagnostics } from "@societas/editable-artifact-contracts";
import { NativeExportStoreError, type NativeExportClaim, type PostgresNativeExportStore } from "@societas/persistence-postgres";
import { NativeExportRenderError, type NativeExportRenderer } from "./native-export-renderer.js";
import type { RuntimeWorker } from "./runtime.js";
import { logRuntimeLoopError, nextBackoffMs } from "./runtime-logging.js";

/** Shared across project workers, before loading any native resource bytes. */
export class NativeExportConcurrency {
  private active = 0;
  constructor(private readonly maximum = 2) {}
  acquire(): (() => void) | undefined {
    if (this.active >= this.maximum) return undefined;
    this.active++;
    return () => { this.active--; };
  }
}
export class NativeExportWorker implements RuntimeWorker {
  private stopped = false;
  private wake: (() => void) | undefined;
  private active: AbortController | undefined;
  private backoffMs = 0;
  constructor(private readonly store: PostgresNativeExportStore, private readonly renderer: NativeExportRenderer,
    private readonly scope: { tenantId: string; projectId: string }, private readonly concurrency: NativeExportConcurrency,
    private readonly pollMs = 250, private readonly timeoutMs = 120_000, private readonly maxBackoffMs = 5_000) {}
  async run(): Promise<void> {
    const baseDelayMs = Math.max(100, this.pollMs);
    const maxDelayMs = Math.max(baseDelayMs, this.maxBackoffMs);
    let idleDelayMs = this.pollMs;
    let errorDelayMs = 100;
    while (!this.stopped) {
      let waitMs = 0;
      try {
        const worked = await this.runOnce();
        errorDelayMs = 100;
        if (this.stopped) break;
        if (worked) {
          idleDelayMs = this.pollMs;
          this.backoffMs = 0;
          continue;
        }
        waitMs = this.backoffMs || idleDelayMs;
        idleDelayMs = nextBackoffMs(idleDelayMs, baseDelayMs, maxDelayMs);
        this.backoffMs = 0;
      } catch (error) {
        if (this.stopped) break;
        waitMs = Math.min(errorDelayMs, maxDelayMs);
        errorDelayMs = nextBackoffMs(errorDelayMs, 100, maxDelayMs);
        logRuntimeLoopError("native-export-worker", error, {
          projectId: this.scope.projectId,
          backoffMs: waitMs,
        });
      }
      if (this.stopped) break;
      await new Promise<void>(resolve => {
        const timer = setTimeout(resolve, waitMs);
        timer.unref?.();
        this.wake = () => { clearTimeout(timer); resolve(); };
      });
      this.wake = undefined;
    }
  }
  async stop(): Promise<void> { this.stopped = true; this.active?.abort(); this.wake?.(); }
  async runOnce(): Promise<boolean> {
    if (this.stopped) return false;
    const release = this.concurrency.acquire(); if (!release) return false;
    let claim: NativeExportClaim | undefined;
    const controller = new AbortController(); this.active = controller;
    let timer: ReturnType<typeof setTimeout> | undefined, heartbeat: Promise<void> | undefined, finished = false;
    const renew = () => {
      timer = setTimeout(() => { heartbeat = this.store.renew(claim!).then(() => { if (!finished) renew(); }).catch(() => { controller.abort(new Error("Export lease lost.")); }); }, Math.max(10, Math.floor(this.store.leaseMs / 3)));
    };
    try {
      claim = await this.store.claim(this.scope); if (!claim) return false;
      renew();
      const source = await this.store.prepare(claim);
      const rendered = await this.renderer.render({ job: claim.job, source, signal: AbortSignal.any([controller.signal, AbortSignal.timeout(this.timeoutMs)]) });
      controller.signal.throwIfAborted();
      await this.store.complete(claim, rendered.result, rendered.bytes);
      return true;
    } catch (error) {
      if (!claim) throw error;
      if (this.stopped) await this.store.release(claim);
      else if (error instanceof NativeExportStoreError && error.code === "artifact_export_workflow_inactive") await this.store.cancelClaim(claim);
      else if (error instanceof NativeExportRenderError && error.code === "native_renderer_busy") {
        await this.store.release(claim); this.backoffMs = 1000; return false;
      }
      else if (!controller.signal.aborted) {
        const code = error instanceof NativeExportRenderError || error instanceof NativeExportStoreError ? error.code
          : error instanceof Error && "code" in error && typeof error.code === "string" && /^[a-z_]{1,120}$/u.test(error.code) ? error.code : "artifact_export_failed";
        const message = error instanceof NativeExportRenderError || error instanceof NativeExportStoreError ? error.message : "The native export could not be completed safely.";
        const diagnostics = code === "native_render_failed" && error instanceof NativeExportRenderError
          ? selectNativeExportDiagnostics(error.details, claim.job) : undefined;
        await this.store.fail(claim, { code, message, ...(diagnostics ? { diagnostics } : {}) });
      }
      return true;
    } finally { finished = true; clearTimeout(timer); await heartbeat; this.active = undefined; release(); }
  }
}
