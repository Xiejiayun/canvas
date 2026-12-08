import type { RuntimeWorker } from "./runtime.js";
import { logRuntimeLoopError, nextBackoffMs } from "./runtime-logging.js";

export interface ProjectWorkerSupervisorOptions {
  pollMs?: number;
  maxActiveWorkers?: number;
  idleEvictMs?: number;
  maxBackoffMs?: number;
  now?: () => number;
  onWorkerError?: (projectId: string, error: unknown, backoffMs: number) => void;
  onDiscoverError?: (error: unknown, backoffMs: number) => void;
  onEvict?: (projectId: string) => void;
}

interface ManagedProjectWorker {
  projectId: string;
  worker: RuntimeWorker;
  lastActiveAt: number;
  evicted: boolean;
  wake?: (() => void) | undefined;
  loop?: Promise<void> | undefined;
}

/** Keeps project workers alive as homes are created, with fault isolation and bounded retention. */
export class ProjectWorkerSupervisor implements RuntimeWorker {
  readonly #workers = new Map<string, ManagedProjectWorker>();
  readonly #pollMs: number;
  readonly #maxActiveWorkers: number;
  readonly #idleEvictMs: number;
  readonly #maxBackoffMs: number;
  readonly #now: () => number;
  readonly #onWorkerError: ((projectId: string, error: unknown, backoffMs: number) => void) | undefined;
  readonly #onDiscoverError: ((error: unknown, backoffMs: number) => void) | undefined;
  readonly #onEvict: ((projectId: string) => void) | undefined;
  #running = false;
  #stopping = false;
  #wake: (() => void) | undefined;

  constructor(
    private readonly discover: () => Promise<void>,
    pollMsOrOptions: number | ProjectWorkerSupervisorOptions = 30_000,
  ) {
    const options: ProjectWorkerSupervisorOptions = typeof pollMsOrOptions === "number"
      ? { pollMs: pollMsOrOptions }
      : pollMsOrOptions;
    this.#pollMs = options.pollMs ?? 30_000;
    this.#maxActiveWorkers = Math.max(1, options.maxActiveWorkers ?? 64);
    this.#idleEvictMs = options.idleEvictMs ?? 15 * 60_000;
    this.#maxBackoffMs = Math.max(100, options.maxBackoffMs ?? 5_000);
    this.#now = options.now ?? Date.now;
    this.#onWorkerError = options.onWorkerError;
    this.#onDiscoverError = options.onDiscoverError;
    this.#onEvict = options.onEvict;
  }

  get activeCount(): number {
    return this.#workers.size;
  }

  has(projectId: string): boolean {
    return this.#workers.has(projectId);
  }

  touch(projectId: string): void {
    const entry = this.#workers.get(projectId);
    if (entry !== undefined) entry.lastActiveAt = this.#now();
  }

  add(projectId: string, worker: RuntimeWorker): void {
    if (this.#stopping) throw new Error("Project workers are stopping.");
    const existing = this.#workers.get(projectId);
    if (existing !== undefined) {
      existing.lastActiveAt = this.#now();
      return;
    }
    const entry: ManagedProjectWorker = {
      projectId,
      worker,
      lastActiveAt: this.#now(),
      evicted: false,
    };
    this.#workers.set(projectId, entry);
    if (this.#running) this.#start(entry);
    this.#evictOverflow();
  }

  async evict(projectId: string): Promise<void> {
    const entry = this.#workers.get(projectId);
    if (entry === undefined) return;
    this.#workers.delete(projectId);
    entry.evicted = true;
    entry.wake?.();
    this.#onEvict?.(projectId);
    try { await entry.worker.stop(); } catch (error) {
      logRuntimeLoopError("project-worker-supervisor.evict", error, { projectId });
    }
    await entry.loop?.catch(() => undefined);
  }

  #evictOverflow(): void {
    if (this.#workers.size <= this.#maxActiveWorkers) return;
    const candidates = [...this.#workers.values()].sort((left, right) => left.lastActiveAt - right.lastActiveAt);
    while (this.#workers.size > this.#maxActiveWorkers && candidates.length > 0) {
      const oldest = candidates.shift()!;
      void this.evict(oldest.projectId);
    }
  }

  #evictIdle(): void {
    if (!Number.isFinite(this.#idleEvictMs) || this.#idleEvictMs <= 0) return;
    const cutoff = this.#now() - this.#idleEvictMs;
    for (const entry of [...this.#workers.values()]) {
      if (entry.lastActiveAt <= cutoff) {
        void this.evict(entry.projectId);
      }
    }
  }

  #start(entry: ManagedProjectWorker): void {
    if (entry.loop !== undefined) return;
    const loop = (async () => {
      let backoffMs = 100;
      while (!this.#stopping && !entry.evicted) {
        try {
          await Promise.resolve().then(() => entry.worker.run());
          if (this.#stopping || entry.evicted) return;
          throw new Error("A project worker stopped unexpectedly.");
        } catch (error: unknown) {
          if (this.#stopping || entry.evicted) return;
          const waitMs = Math.min(backoffMs, this.#maxBackoffMs);
          backoffMs = nextBackoffMs(backoffMs, 100, this.#maxBackoffMs);
          logRuntimeLoopError("project-worker-supervisor.worker", error, {
            projectId: entry.projectId,
            backoffMs: waitMs,
          });
          this.#onWorkerError?.(entry.projectId, error, waitMs);
          await new Promise<void>((resolve) => {
            const timer = setTimeout(resolve, waitMs);
            timer.unref?.();
            entry.wake = () => { clearTimeout(timer); resolve(); };
          });
          entry.wake = undefined;
        }
      }
    })();
    entry.loop = loop;
    void loop.finally(() => {
      if (entry.loop === loop) entry.loop = undefined;
    });
  }

  async run(): Promise<void> {
    if (this.#running || this.#stopping) throw new Error("Project workers cannot be started twice.");
    this.#running = true;
    for (const entry of this.#workers.values()) this.#start(entry);
    let discoverErrorDelayMs = 100;
    while (!this.#stopping) {
      let waitMs = this.#pollMs;
      try {
        await this.discover();
        discoverErrorDelayMs = 100;
        this.#evictIdle();
        this.#evictOverflow();
      } catch (error) {
        if (this.#stopping) break;
        waitMs = Math.min(discoverErrorDelayMs, this.#maxBackoffMs);
        discoverErrorDelayMs = nextBackoffMs(discoverErrorDelayMs, 100, this.#maxBackoffMs);
        logRuntimeLoopError("project-worker-supervisor.discover", error, { backoffMs: waitMs });
        this.#onDiscoverError?.(error, waitMs);
      }
      if (this.#stopping) break;
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, waitMs);
        timer.unref?.();
        this.#wake = () => { clearTimeout(timer); resolve(); };
      });
      this.#wake = undefined;
    }
  }

  async stop(): Promise<void> {
    this.#stopping = true;
    this.#wake?.();
    const entries = [...this.#workers.values()];
    for (const entry of entries) {
      entry.evicted = true;
      entry.wake?.();
    }
    const stopped = await Promise.allSettled(entries.map((entry) => entry.worker.stop()));
    await Promise.all(entries.map((entry) => entry.loop).filter((loop): loop is Promise<void> => loop !== undefined));
    const errors = stopped.flatMap((result) => result.status === "rejected" ? [result.reason as unknown] : []);
    if (errors.length > 0) throw new AggregateError(errors, "Project workers could not stop.");
  }
}
