import { mkdir, readdir, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";

export async function finalizeRendererCapture(primaryError: Error | undefined, finalize: () => Promise<void>): Promise<void> {
  try { await finalize(); }
  catch (error) {
    if (primaryError === undefined) throw error;
    Object.assign(primaryError, { traceFinalizationError: error instanceof Error ? error.message : String(error) });
  }
}

/** Failed captures remain failures, but retain the data needed to diagnose them. */
export async function writeRendererFailure(directory: string, context: { runId: string; phase: string; gitSha?: string; gitDirty?: boolean }, error: unknown): Promise<void> {
  await mkdir(directory, { recursive: true });
  const artifacts = [];
  for (const path of (await readdir(directory)).sort()) {
    if (path === "failure.json") continue;
    const entry = await stat(join(directory, path));
    if (entry.isFile()) artifacts.push({ path, bytes: entry.size });
  }
  const failure = {
    schema: "canvas-performance-failure@1",
    verdict: "failed",
    complete: false,
    ...context,
    generatedAt: new Date().toISOString(),
    error: {
      message: error instanceof Error ? error.message : String(error),
      ...(error instanceof Error ? { stack: error.stack } : {}),
      ...(error instanceof Error && "probe" in error ? { probe: error.probe } : {}),
      ...(error instanceof Error && "objectPoint" in error ? { objectPoint: error.objectPoint } : {}),
      ...(error instanceof Error && "traceFinalizationError" in error ? { traceFinalizationError: error.traceFinalizationError } : {}),
    },
    artifacts,
  };
  await writeFile(join(directory, "failure.json"), JSON.stringify(failure, null, 2));
}
