/** One renderer acknowledgement covers every dirty editor and the workspace snapshot. */
export function createCloseCoordinator(send: (channel: "app:close-ready" | "app:close-failed", requestId: string, message?: string) => void) {
  const handlers = new Set<() => Promise<void>>();
  let generation = 0;
  const attempts = new Set<string>();
  return {
    register(handler: () => Promise<void>): () => void {
      handlers.add(handler); generation++;
      return () => { if (handlers.delete(handler)) generation++; };
    },
    async flush(requestId: unknown): Promise<void> {
      if (typeof requestId !== "string" || requestId.length > 100 || attempts.has(requestId)) return;
      attempts.add(requestId);
      const current = generation;
      try {
        const results = await Promise.allSettled([...handlers].map(handler => Promise.resolve().then(handler)));
        const failure = results.find(result => result.status === "rejected");
        if (failure?.status === "rejected") throw failure.reason;
        if (current !== generation) throw new Error("An editor changed while saving. Please close the window again.");
        send("app:close-ready", requestId);
      } catch (error) {
        send("app:close-failed", requestId, error instanceof Error ? error.message : "A local draft could not be saved.");
      } finally { attempts.delete(requestId); }
    },
  };
}
