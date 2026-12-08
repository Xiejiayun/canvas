import type { CanvasSummary } from "@societas/persistence-postgres";

export interface CanvasCollectionPort {
  list(): Promise<CanvasSummary[]>;
  create(input: { canvasId: string; title: string; intent: string; createdBy: string; createdAt: string }): Promise<{ canvas: CanvasSummary; replayed: boolean }>;
  delete(canvasId: string): Promise<boolean>;
}

export function canvasView(canvas: CanvasSummary) {
  const { canvasId, projectId, title, intent, createdAt, updatedAt, prototypeCount, categoryCounts, generationActivity } = canvas;
  return {
    canvasId,
    projectId,
    title,
    intent,
    createdAt,
    updatedAt,
    prototypeCount,
    ...(categoryCounts === undefined ? {} : { categoryCounts }),
    ...(generationActivity === undefined ? {} : { generationActivity }),
  };
}

export function requestPath(raw: unknown): string | undefined {
  return typeof raw === "object" && raw !== null && "path" in raw && typeof raw.path === "string" ? raw.path : undefined;
}

export function isCanvasCollectionRequest(raw: unknown): boolean {
  return /^\/api\/projects\/[^/]+\/canvases(?:\/|\?|$)/u.test(requestPath(raw) ?? "");
}

export function withoutCanvasBoardQuery(raw: unknown): unknown {
  const path = requestPath(raw);
  if (path === undefined || typeof raw !== "object" || raw === null) return raw;
  const url = new URL(path, "http://canvas.local");
  if (!url.searchParams.has("boardId")) return raw;
  url.searchParams.delete("boardId");
  return { ...raw, path: `${url.pathname}${url.search}` };
}

export function canvasBoardScope(raw: unknown, defaultBoardId: string): { boardId: string; explicit: boolean } | undefined {
  const path = requestPath(raw);
  if (path === undefined) return undefined;
  try {
    const url = new URL(path, "http://canvas.local");
    const values = url.searchParams.getAll("boardId");
    if (values.length > 1) return undefined;
    const match = /^\/api\/boards\/([^/]+)(?:\/|$)/u.exec(url.pathname);
    const pathBoard = match === null ? undefined : decodeURIComponent(match[1]!);
    const body = typeof raw === "object" && raw !== null && "body" in raw && typeof raw.body === "object" && raw.body !== null ? raw.body : undefined;
    const bodyBoard = /^\/api\/projects\/[^/]+\/presence\/sessions$/u.test(url.pathname) && body !== undefined && "boardId" in body ? body.boardId : undefined;
    const boardId = pathBoard ?? values[0] ?? bodyBoard ?? defaultBoardId;
    if (typeof boardId !== "string" || boardId.trim() !== boardId || boardId.length === 0 || boardId.length > 240) return undefined;
    if ((values[0] !== undefined && values[0] !== boardId) || (bodyBoard !== undefined && bodyBoard !== boardId)) return undefined;
    return { boardId, explicit: pathBoard !== undefined || values.length > 0 || bodyBoard !== undefined };
  } catch { return undefined; }
}

export function createCanvasCollectionHandler(port: CanvasCollectionPort, config: { projectId: string; actorId: string; now(): string }) {
  return async (raw: unknown): Promise<{ statusCode: number; body: unknown; headers?: Record<string, string> }> => {
    const reject = (statusCode: number, code: string, message: string) => ({ statusCode, body: { rejection: { code, message } } });
    if (typeof raw !== "object" || raw === null || !("method" in raw)) return reject(400, "invalid_request", "Canvas request is invalid.");
    try {
      const match = /^\/api\/projects\/([^/]+)\/canvases(?:\/([^/]+))?$/u.exec((requestPath(raw) ?? "").split("?", 1)[0]!);
      if (match === null || decodeURIComponent(match[1]!) !== config.projectId) return reject(404, "resource_not_found", "Resource not found.");
      if (match[2] !== undefined) {
        if (raw.method !== "DELETE") return reject(405, "method_not_allowed", "Individual canvases support DELETE.");
        if ("body" in raw && raw.body !== undefined) return reject(400, "invalid_request", "Canvas deletion cannot contain a body.");
        const canvasId = decodeURIComponent(match[2]);
        if (canvasId.trim() !== canvasId || canvasId.length === 0 || canvasId.length > 240) return reject(400, "invalid_canvas", "Canvas id is invalid.");
        return await port.delete(canvasId)
          ? { statusCode: 200, body: { deleted: true, canvasId }, headers: { "cache-control": "no-store" } }
          : reject(404, "resource_not_found", "Canvas was not found.");
      }
      if (raw.method === "GET") {
        if ("body" in raw && raw.body !== undefined) return reject(400, "invalid_request", "GET Canvas requests cannot contain a body.");
        return { statusCode: 200, body: { canvases: (await port.list()).map(canvasView) }, headers: { "cache-control": "no-store" } };
      }
      if (raw.method !== "POST") return reject(405, "method_not_allowed", "Canvases support GET and POST.");
      const body = "body" in raw ? raw.body : undefined;
      if (typeof body !== "object" || body === null || Array.isArray(body) || Object.keys(body).some((key) => !["canvasId", "title", "intent"].includes(key))) return reject(400, "invalid_canvas", "Canvas must include an id, title and intent.");
      const { canvasId, title, intent } = body as Record<string, unknown>;
      if (typeof canvasId !== "string" || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu.test(canvasId)
        || typeof title !== "string" || title.trim().length === 0 || title.length > 240
        || typeof intent !== "string" || intent.length > 20_000) return reject(400, "invalid_canvas", "Canvas id, title or intent is invalid.");
      const result = await port.create({ canvasId, title: title.trim(), intent, createdBy: config.actorId, createdAt: config.now() });
      return { statusCode: result.replayed ? 200 : 201, body: { canvas: canvasView(result.canvas) }, headers: { "cache-control": "no-store" } };
    } catch (error) {
      if (typeof error === "object" && error !== null && "code" in error) {
        if (error.code === "idempotency_conflict") return reject(409, "canvas_already_exists", "Canvas id was already used with different details.");
        if (error.code === "invalid_input") return reject(400, "invalid_canvas", "Canvas details are invalid.");
        if (error.code === "canvas_busy") return reject(409, "canvas_busy", "This canvas is still generating. Wait for it to finish or stop generation before deleting it.");
      }
      if (error instanceof URIError) return reject(400, "invalid_request", "Canvas path is invalid.");
      throw error;
    }
  };
}
