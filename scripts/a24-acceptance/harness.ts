/**
 * A26 acceptance/evidence harness — HTTP client + evidence helpers.
 *
 * Legacy manual A26 HTTP client; generation/Keep calls mutate the test project.
 * See docs/EVIDENCE.md for supported scope. Callers write evidence only under
 * ignored output/a26-acceptance/.
 */

export interface HarnessConfig {
  baseUrl: string;
  projectId: string;
  requestTimeoutMs: number;
}

export const DEFAULT_CONFIG: HarnessConfig = {
  baseUrl: process.env.A26_BASE_URL ?? "http://127.0.0.1:3300",
  projectId: process.env.A26_PROJECT_ID ?? "project-demo",
  requestTimeoutMs: Number(process.env.A26_TIMEOUT_MS ?? 120_000),
};

export type PrototypeKind =
  | "mobile"
  | "web"
  | "architecture"
  | "flowchart"
  | "sequence";

export interface GenerationRequest {
  idempotencyKey: string;
  intent: string;
  kind: PrototypeKind;
  scope?: "project" | "prototype" | "page" | "selection";
  anchor?: { x: number; y: number };
}

export interface HttpResult<T> {
  ok: boolean;
  status: number;
  durationMs: number;
  body: T;
}

async function withTimeout<T>(
  promise: (signal: AbortSignal) => Promise<T>,
  timeoutMs: number,
): Promise<T> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await promise(controller.signal);
  } finally {
    clearTimeout(timer);
  }
}

/** The 3300 Demo is periodically rebuilt/restarted; a mid-flight request can hit
 * ECONNRESET. Retry a small number of times so evidence runs survive a restart. */
async function withReconnect<T>(
  attempt: () => Promise<T>,
  retries = 3,
): Promise<T> {
  let lastErr: unknown;
  for (let i = 0; i <= retries; i += 1) {
    try {
      return await attempt();
    } catch (err) {
      lastErr = err;
      const cause = err instanceof Error ? err.cause : undefined;
      const causeCode = typeof cause === "object" && cause !== null && "code" in cause ? cause.code : "";
      const transient =
        err instanceof Error &&
        /ECONNRESET|fetch failed|ECONNREFUSED|socket hang up/i.test(
          `${err.message}${causeCode ?? ""}`,
        );
      if (!transient || i === retries) throw err;
      await new Promise((r) => setTimeout(r, 1000 * (i + 1)));
    }
  }
  throw lastErr;
}

export class A26Client {
  constructor(private readonly config: HarnessConfig = DEFAULT_CONFIG) {}

  private url(path: string): string {
    const project = encodeURIComponent(this.config.projectId);
    return `${this.config.baseUrl}/api/projects/${project}${path}`;
  }

  async health(): Promise<HttpResult<unknown>> {
    const started = Date.now();
    const res = await withTimeout(
      (signal) => fetch(`${this.config.baseUrl}/health`, { signal }),
      this.config.requestTimeoutMs,
    );
    const body = await res.json().catch(() => null);
    return { ok: res.ok, status: res.status, durationMs: Date.now() - started, body };
  }

  async workspace(): Promise<HttpResult<unknown>> {
    return this.getJson("/workspace");
  }

  async generate(req: GenerationRequest): Promise<HttpResult<GenerationResponse>> {
    const started = Date.now();
    // Retry on transient sockets AND upstream 5xx: under load the aerial-local
    // gateway can return 502/503 mid-generation. A single hiccup should not
    // fail an evidence run, so re-issue up to 2 extra times before recording.
    let res!: Response;
    for (let attempt = 0; attempt <= 2; attempt += 1) {
      res = await withReconnect(() =>
        withTimeout(
          (signal) =>
            fetch(this.url("/generations"), {
              method: "POST",
              headers: { "content-type": "application/json" },
              body: JSON.stringify({
                scope: "project",
                anchor: { x: 100, y: 100 },
                ...req,
              }),
              signal,
            }),
          this.config.requestTimeoutMs,
        ),
      );
      if (res.status < 500 || attempt === 2) break;
      await new Promise((r) => setTimeout(r, 1500 * (attempt + 1)));
    }
    const body = (await res.json().catch(() => null)) as GenerationResponse;
    return { ok: res.ok, status: res.status, durationMs: Date.now() - started, body };
  }

  async exportSvg(
    artifactId: string,
    revisionId: string,
  ): Promise<HttpResult<{ content?: string } | null>> {
    return this.getJson(
      `/artifacts/${encodeURIComponent(artifactId)}/revisions/${encodeURIComponent(revisionId)}/export.svg`,
    );
  }

  async exportPng(
    artifactId: string,
    revisionId: string,
  ): Promise<HttpResult<{ dataUrl?: string } | null>> {
    return this.getJson(
      `/artifacts/${encodeURIComponent(artifactId)}/revisions/${encodeURIComponent(revisionId)}/export.png`,
    );
  }

  async revision(
    artifactId: string,
    revisionId: string,
  ): Promise<HttpResult<{ revision?: { document?: PrototypeDocument; status?: string } } | null>> {
    return this.getJson(
      `/artifacts/${encodeURIComponent(artifactId)}/revisions/${encodeURIComponent(revisionId)}`,
    );
  }

  async keep(revisionId: string): Promise<HttpResult<unknown>> {
    const started = Date.now();
    const res = await withReconnect(() =>
      withTimeout(
        (signal) =>
          fetch(this.url(`/drafts/${encodeURIComponent(revisionId)}/keep`), {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: "{}",
            signal,
          }),
        this.config.requestTimeoutMs,
      ),
    );
    const body = await res.json().catch(() => null);
    return { ok: res.ok, status: res.status, durationMs: Date.now() - started, body };
  }

  private async getJson<T = unknown>(path: string): Promise<HttpResult<T>> {
    const started = Date.now();
    const res = await withReconnect(() =>
      withTimeout(
        (signal) => fetch(this.url(path), { signal }),
        this.config.requestTimeoutMs,
      ),
    );
    const body = await res.json().catch(() => null) as T;
    return { ok: res.ok, status: res.status, durationMs: Date.now() - started, body };
  }
}

export interface GenerationResponse {
  schemaVersion: number;
  generation: {
    generationId: string;
    status: string;
    provider: string;
    intent: string;
    kind: string;
    scope: string;
    createdAt: string;
  };
  drafts: Array<{
    draftId: string;
    generationId: string;
    artifact: { artifactId: string; kind: string };
    revision: { revisionId: string; document: PrototypeDocument };
  }>;
}

export type PrototypeDocument = UiDocument | DiagramDocument;

export interface UiDocument {
  schemaVersion: 1;
  kind: "ui";
  prototypeId: string;
  name: string;
  preset: "mobile" | "web";
  pageOrder: string[];
  pages: Record<string, { id: string; nodeOrder?: string[]; nodes?: Record<string, unknown> }>;
}

export interface DiagramDocument {
  schemaVersion: 1;
  kind: "diagram";
  prototypeId: string;
  name: string;
  diagramType: "architecture" | "flowchart" | "sequence";
  nodeOrder: string[];
  nodes: Record<string, unknown>;
  edgeOrder: string[];
  edges: Record<string, unknown>;
}

/** Structural fingerprint used to prove different prompts yield different topology. */
export interface TopologyFingerprint {
  kind: string;
  name: string;
  pageCount?: number;
  nodeCountPerPage?: number[];
  totalNodes?: number;
  edgeCount?: number;
  signature: string;
}

export function fingerprint(doc: PrototypeDocument): TopologyFingerprint {
  if (doc.kind === "ui") {
    const nodeCountPerPage = doc.pageOrder.map((pid) => {
      const page = doc.pages[pid];
      const order = page?.nodeOrder;
      if (Array.isArray(order)) return order.length;
      return page?.nodes ? Object.keys(page.nodes).length : 0;
    });
    const totalNodes = nodeCountPerPage.reduce((a, b) => a + b, 0);
    return {
      kind: `ui:${doc.preset}`,
      name: doc.name,
      pageCount: doc.pageOrder.length,
      nodeCountPerPage,
      totalNodes,
      signature: `pages=${doc.pageOrder.length};nodes=${nodeCountPerPage.join(",")}`,
    };
  }
  return {
    kind: `diagram:${doc.diagramType}`,
    name: doc.name,
    totalNodes: doc.nodeOrder.length,
    edgeCount: doc.edgeOrder.length,
    signature: `nodes=${doc.nodeOrder.length};edges=${doc.edgeOrder.length}`,
  };
}
