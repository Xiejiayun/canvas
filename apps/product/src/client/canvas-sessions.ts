export interface CanvasGenerationActivity { running: number; interrupted: number; failed: number }

export interface CanvasCategoryCounts {
  app: number;
  web: number;
  diagram: number;
  poster: number;
  scene: number;
}

export interface CanvasSession {
  canvasId: string;
  projectId: string;
  title: string;
  intent: string;
  createdAt: string;
  updatedAt: string;
  prototypeCount: number;
  generationActivity?: CanvasGenerationActivity;
  categoryCounts?: CanvasCategoryCounts;
}

export function withBoardScope(path: string, boardId?: string): string {
  if (boardId === undefined) return path;
  const url = new URL(path, "http://canvas.local");
  url.searchParams.set("boardId", boardId);
  return `${url.pathname}${url.search}${url.hash}`;
}

function object(value: unknown): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw new Error("Canvas response is invalid.");
  return value as Record<string, unknown>;
}

function text(value: unknown): string {
  if (typeof value !== "string" || value.trim() === "") throw new Error("Canvas response contains invalid text.");
  return value;
}

function session(value: unknown, projectId: string): CanvasSession {
  const record = object(value);
  if (record["projectId"] !== projectId) throw new Error("Canvas response belongs to another project.");
  const createdAt = text(record["createdAt"]);
  const updatedAt = text(record["updatedAt"]);
  if (!Number.isFinite(Date.parse(createdAt)) || !Number.isFinite(Date.parse(updatedAt))) throw new Error("Canvas response contains an invalid date.");
  const prototypeCount = record["prototypeCount"];
  if (typeof prototypeCount !== "number" || !Number.isSafeInteger(prototypeCount) || prototypeCount < 0) throw new Error("Canvas response contains an invalid surface count.");
  if (typeof record["intent"] !== "string") throw new Error("Canvas response contains an invalid prompt.");
  let generationActivity: CanvasGenerationActivity | undefined;
  if (record["generationActivity"] !== undefined) {
    const activity = object(record["generationActivity"]);
    for (const key of ["running", "interrupted", "failed"] as const) {
      if (typeof activity[key] !== "number" || !Number.isSafeInteger(activity[key]) || activity[key] < 0) throw new Error("Canvas response contains invalid generation activity.");
    }
    generationActivity = { running: activity["running"] as number, interrupted: activity["interrupted"] as number, failed: activity["failed"] as number };
  }
  let categoryCounts: CanvasCategoryCounts | undefined;
  if (record["categoryCounts"] !== undefined) {
    const counts = object(record["categoryCounts"]);
    for (const key of ["app", "web", "diagram", "poster", "scene"] as const) {
      if (typeof counts[key] !== "number" || !Number.isSafeInteger(counts[key]) || counts[key] < 0) {
        throw new Error("Canvas response contains invalid category counts.");
      }
    }
    categoryCounts = {
      app: counts["app"] as number,
      web: counts["web"] as number,
      diagram: counts["diagram"] as number,
      poster: counts["poster"] as number,
      scene: counts["scene"] as number,
    };
  }
  return {
    canvasId: text(record["canvasId"]),
    projectId,
    title: text(record["title"]),
    intent: record["intent"],
    createdAt,
    updatedAt,
    prototypeCount,
    ...(generationActivity === undefined ? {} : { generationActivity }),
    ...(categoryCounts === undefined ? {} : { categoryCounts }),
  };
}

export function createCanvasSessionsClient(projectId: string, fetcher: typeof fetch = fetch) {
  const path = `/api/projects/${encodeURIComponent(projectId)}/canvases`;
  let cachedList: { etag: string; sessions: CanvasSession[] } | undefined;
  const request = async (init?: RequestInit, requestPath = path) => {
    const response = await fetcher(requestPath, { cache: "no-store", credentials: "same-origin", ...init });
    const body = object(await response.json());
    if (!response.ok) {
      const rejection = body["rejection"];
      const message = typeof rejection === "object" && rejection !== null ? object(rejection)["message"] : undefined;
      throw new Error(typeof message === "string" ? message : "Canvases could not be loaded. Try again.");
    }
    return body;
  };
  return {
    async list(): Promise<CanvasSession[]> {
      const init: RequestInit = cachedList === undefined
        ? { cache: "no-store", credentials: "same-origin" }
        : { cache: "no-store", credentials: "same-origin", headers: { "if-none-match": cachedList.etag } };
      const response = await fetcher(path, init);
      if (response.status === 304 && cachedList !== undefined) return cachedList.sessions;
      const body = object(await response.json());
      if (!response.ok) {
        const rejection = body["rejection"];
        const message = typeof rejection === "object" && rejection !== null ? object(rejection)["message"] : undefined;
        throw new Error(typeof message === "string" ? message : "Canvases could not be loaded. Try again.");
      }
      const records = body["canvases"];
      if (!Array.isArray(records)) throw new Error("Canvas list is invalid.");
      const sessions = records.map((value) => session(value, projectId));
      if (new Set(sessions.map((value) => value.canvasId)).size !== sessions.length) throw new Error("Canvas list contains duplicate records.");
      const etag = response.headers?.get("etag");
      if (etag) cachedList = { etag, sessions };
      return sessions;
    },
    async create(input: { canvasId: string; title: string; intent: string }): Promise<CanvasSession> {
      cachedList = undefined;
      const created = session((await request({ method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(input) }))["canvas"], projectId);
      if (created.canvasId !== input.canvasId) throw new Error("Created canvas does not match the requested canvas.");
      return created;
    },
    async delete(canvasId: string): Promise<void> {
      cachedList = undefined;
      const result = await request({ method: "DELETE" }, `${path}/${encodeURIComponent(canvasId)}`);
      if (result["deleted"] !== true || result["canvasId"] !== canvasId) throw new Error("Canvas deletion could not be confirmed. Try again.");
    },
  };
}
