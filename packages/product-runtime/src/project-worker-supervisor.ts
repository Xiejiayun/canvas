import type { RuntimeWorker } from "./runtime.js";

/** Keeps project workers alive as homes are created, including on another replica. */
export class ProjectWorkerSupervisor implements RuntimeWorker {
  readonly #workers = new Map<string, RuntimeWorker>();
  readonly #runs = new Set<Promise<void>>();
  #running = false;
  #stopping = false;
  #failure: unknown;
  #wake: (() => void) | undefined;

  constructor(private readonly discover: () => Promise<void>, private readonly pollMs = 30_000) {}

  add(projectId: string, worker: RuntimeWorker): void {
    if (this.#stopping) throw new Error("Project workers are stopping.");
    if (this.#workers.has(projectId)) return;
    this.#workers.set(projectId, worker);
    if (this.#running) this.#start(worker);
  }

  #start(worker: RuntimeWorker): void {
    const run = Promise.resolve().then(() => worker.run()).then(() => {
      if (!this.#stopping) throw new Error("A project worker stopped unexpectedly.");
    }).catch((error: unknown) => {
      this.#failure ??= error;
      this.#wake?.();
    });
    this.#runs.add(run);
    void run.finally(() => this.#runs.delete(run));
  }

  async run(): Promise<void> {
    if (this.#running || this.#stopping) throw new Error("Project workers cannot be started twice.");
    this.#running = true;
    for (const worker of this.#workers.values()) this.#start(worker);
    while (!this.#stopping) {
      if (this.#failure !== undefined) throw this.#failure;
      try { await this.discover(); } catch (error) {
        if (this.#stopping) break;
        throw error;
      }
      if (this.#stopping) break;
      if (this.#failure !== undefined) throw this.#failure;
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, this.pollMs);
        this.#wake = () => { clearTimeout(timer); resolve(); };
      });
      this.#wake = undefined;
    }
  }

  async stop(): Promise<void> {
    this.#stopping = true;
    this.#wake?.();
    const stopped = await Promise.allSettled([...this.#workers.values()].map((worker) => worker.stop()));
    await Promise.all(this.#runs);
    const errors = stopped.flatMap((result) => result.status === "rejected" ? [result.reason as unknown] : []);
    if (errors.length > 0) throw new AggregateError(errors, "Project workers could not stop.");
  }
}
