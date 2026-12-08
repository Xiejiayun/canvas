/** Shared sanitized structured logging and capped exponential backoff utilities for runtime loops. */

export function sanitizeRuntimeError(error: unknown): { name: string; code?: string; message: string } {
  if (error instanceof Error) {
    const code = "code" in error && typeof error.code === "string"
      ? error.code.replace(/[\r\n\t]+/gu, " ").slice(0, 64)
      : undefined;
    const message = error.message
      .replace(/postgres(?:ql)?:\/\/[^\s'"]+/giu, "postgres://[redacted]")
      .replace(/Bearer\s+[A-Za-z0-9._~+/=-]+/giu, "Bearer [redacted]")
      .replace(/[\r\n\t]+/gu, " ")
      .slice(0, 300);
    return {
      name: error.name.slice(0, 64),
      ...(code === undefined ? {} : { code }),
      message,
    };
  }
  return {
    name: typeof error,
    message: String(error).replace(/[\r\n\t]+/gu, " ").slice(0, 300),
  };
}

export function logRuntimeLoopError(
  component: string,
  error: unknown,
  detail: Record<string, string | number | boolean> = {},
): void {
  const sanitized = sanitizeRuntimeError(error);
  console.error(JSON.stringify({
    level: "error",
    component,
    ...detail,
    error: sanitized,
    at: new Date().toISOString(),
  }));
}

export function nextBackoffMs(currentMs: number, baseMs: number, maxMs: number): number {
  const normalizedBase = Math.max(1, baseMs);
  const normalizedMax = Math.max(normalizedBase, maxMs);
  const next = currentMs <= 0 ? normalizedBase : currentMs * 2;
  return Math.min(Math.max(next, normalizedBase), normalizedMax);
}
