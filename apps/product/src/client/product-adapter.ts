import {
  createBlankPrototype,
  createDiagramPrototype,
  createMobilePrototype,
  createWebPrototype,
  type EntryRequest,
  type GenerationRequest,
  type Prototype,
  type UiNode,
  type UiPrototype,
  type WorkspaceSnapshot,
} from "./model";

export interface ProductAdapter {
  loadWorkspace(): Promise<WorkspaceSnapshot>;
  createWorkspace(request: EntryRequest): Promise<WorkspaceSnapshot>;
  generate(request: GenerationRequest): Promise<Prototype>;
  keep(prototype: Prototype): Promise<Prototype>;
  discard(prototype: Prototype): Promise<void>;
}

export interface FixtureAdapterOptions {
  delayMs?: number;
  now?: () => string;
}

function wait(delayMs: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, delayMs));
}

function generatedPrototype(request: EntryRequest): Prototype {
  if (request.preset === "mobile") return createMobilePrototype(request.placeholderId, request.intent, request.anchor);
  if (request.preset === "web") return createWebPrototype(request.placeholderId, request.intent, request.anchor);
  if (request.customOutput === "software-diagram") {
    return createDiagramPrototype(request.placeholderId, request.intent, request.anchor, request.diagramType ?? "architecture");
  }
  return createBlankPrototype(request.placeholderId, request.intent, request.anchor, request.customSize);
}

function revisedPrototype(prototype: Prototype, prompt: string, selectedNodeIds: string[]): Prototype {
  const next = structuredClone(prototype);
  next.version += 1;
  next.status = "draft";
  next.title = `${prototype.title.replace(/ · v\d+$/, "")} · v${next.version}`;
  if (next.kind === "mobile" || next.kind === "web") {
    const selected = new Set(selectedNodeIds);
    let changed = false;
    for (const page of next.pages) {
      for (const node of page.nodes) {
        if (selected.size === 0 || selected.has(node.id)) {
          if (node.text !== undefined) node.text = `${node.text} · ${prompt.slice(0, 28)}`;
          node.fill = node.fill === "#ffffff" ? "#eef3ff" : node.fill;
          changed = true;
          if (selected.size === 0) break;
        }
      }
      if (changed && selected.size === 0) break;
    }
  } else if (next.kind === "diagram") {
    const selected = new Set(selectedNodeIds);
    const target = next.nodes.find((node) => selected.has(node.id)) ?? next.nodes[0];
    if (target !== undefined) target.label = `${target.label} · ${prompt.slice(0, 24)}`;
  } else {
    next.nodes.push({
      id: `${next.id}:node:${next.nodes.length + 1}`,
      kind: "text",
      label: "Prompt result",
      x: 48,
      y: 48 + next.nodes.length * 64,
      width: 320,
      height: 44,
      fill: "#ffffff",
      color: "#1f2933",
      text: prompt,
      borderRadius: 12,
    });
  }
  return next;
}

function variantPrototype(source: Prototype, placeholderId: string, anchor: { x: number; y: number }, variantNumber: number): Prototype {
  if (source.kind === "mobile") return createMobilePrototype(placeholderId, source.title, anchor, variantNumber);
  if (source.kind === "web") return createWebPrototype(placeholderId, source.title, anchor, variantNumber);
  const next = structuredClone(source);
  next.id = placeholderId;
  next.title = `${source.title} · variant ${variantNumber}`;
  next.x = anchor.x;
  next.y = anchor.y;
  next.status = "draft";
  next.variantOf = source.id;
  next.version = 1;
  if (next.kind === "diagram") {
    next.nodes.forEach((node, index) => { node.fill = index % 2 === 0 ? "#dfe9f7" : "#f2e5da"; });
  }
  return next;
}

export function createFixtureProductAdapter(options: FixtureAdapterOptions = {}): ProductAdapter {
  const delayMs = options.delayMs ?? 260;
  const now = options.now ?? (() => new Date().toISOString());
  let variantNumber = 1;
  return {
    async loadWorkspace() {
      return { projectId: "project-demo", projectName: "Untitled project", intent: "", prototypes: [], conversations: [] };
    },
    async createWorkspace(request) {
      await wait(delayMs);
      const prototype = generatedPrototype(request);
      return {
        projectId: `project:${request.placeholderId}`,
        projectName: request.intent.trim().slice(0, 42) || "Untitled project",
        intent: request.intent,
        prototypes: [prototype],
        conversations: [
          { id: `${request.placeholderId}:prompt`, role: "user", text: request.intent, createdAt: now() },
          { id: `${request.placeholderId}:result`, role: "assistant", text: `Created a structured ${prototype.kind} draft.`, createdAt: now() },
        ],
      };
    },
    async generate(request) {
      await wait(delayMs);
      if (request.currentPrototype !== undefined && request.createVariant === true) {
        const result = variantPrototype(request.currentPrototype, request.placeholderId, request.anchor, variantNumber);
        variantNumber += 1;
        return result;
      }
      if (request.currentPrototype !== undefined && request.scope !== "canvas" && request.scope !== "generate-here") {
        const revised = revisedPrototype(request.currentPrototype, request.prompt, request.selectedNodeIds);
        revised.id = request.placeholderId;
        revised.x = request.anchor.x;
        revised.y = request.anchor.y;
        revised.variantOf = request.currentPrototype.id;
        return revised;
      }
      const normalized = request.prompt.toLowerCase();
      if (normalized.includes("mobile") || normalized.includes("app")) return createMobilePrototype(request.placeholderId, request.prompt, request.anchor);
      if (normalized.includes("web") || normalized.includes("dashboard") || normalized.includes("site")) return createWebPrototype(request.placeholderId, request.prompt, request.anchor);
      if (normalized.includes("diagram") || normalized.includes("architecture") || normalized.includes("flow") || normalized.includes("sequence")) {
        const type = normalized.includes("sequence") ? "sequence" : normalized.includes("flow") ? "flowchart" : "architecture";
        return createDiagramPrototype(request.placeholderId, request.prompt, request.anchor, type);
      }
      return createBlankPrototype(request.placeholderId, request.prompt, request.anchor);
    },
    async keep(prototype) { return { ...structuredClone(prototype), status: "kept" }; },
    async discard() {},
  };
}

type FetchLike = (input: string, init?: RequestInit) => Promise<{ ok: boolean; status: number; json(): Promise<unknown> }>;

interface HttpAdapterOptions {
  projectId?: string;
  fetch?: FetchLike;
  now?: () => string;
}

type ArtifactDocument =
  | { kind: "ui"; prototypeId: string; name: string; preset: "mobile" | "web"; defaultViewport: { width: number; height: number }; pageOrder: string[]; pages: Record<string, { id: string; name: string; width: number; height: number; rootNodeIds?: string[]; nodes: Record<string, Record<string, unknown>> }> }
  | { kind: "diagram"; prototypeId: string; name: string; diagramType: "architecture" | "flowchart" | "sequence"; nodeOrder: string[]; nodes: Record<string, Record<string, unknown>>; edgeOrder: string[]; edges: Record<string, Record<string, unknown>> }
  | { kind: "blank"; prototypeId: string; name: string };

interface RevisionPayload { revisionId: string; revisionNumber: number; status: "draft" | "kept"; document: ArtifactDocument }
interface PlacementPayload { transform?: { x?: number; y?: number }; width?: number; height?: number; locked?: boolean; revision?: RevisionPayload }
interface DraftPayload { generationId: string; revision: RevisionPayload; placement?: PlacementPayload }

function object(value: unknown): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw new Error("Product API returned a malformed response.");
  return value as Record<string, unknown>;
}

function string(value: unknown): string {
  if (typeof value !== "string" || value.length === 0) throw new Error("Product API returned a malformed string.");
  return value;
}

function number(value: unknown, fallback = 0): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

function revision(value: unknown): RevisionPayload {
  const record = object(value);
  const document = object(record["document"]) as unknown as ArtifactDocument;
  if (document.kind !== "ui" && document.kind !== "diagram" && document.kind !== "blank") throw new Error("Product API returned an unsupported artifact kind.");
  const status = record["status"];
  if (status !== "draft" && status !== "kept") throw new Error("Product API returned an unsupported revision status.");
  return { revisionId: string(record["revisionId"]), revisionNumber: number(record["revisionNumber"], 1), status, document };
}

function placement(value: unknown): PlacementPayload {
  const record = object(value);
  const transform = typeof record["transform"] === "object" && record["transform"] !== null ? object(record["transform"]) : undefined;
  return {
    ...(transform === undefined ? {} : { transform: { x: number(transform["x"]), y: number(transform["y"]) } }),
    width: number(record["width"]),
    height: number(record["height"]),
    locked: record["locked"] === true,
    ...(record["revision"] === undefined ? {} : { revision: revision(record["revision"]) }),
  };
}

function draft(value: unknown): DraftPayload {
  const record = object(value);
  return {
    generationId: string(record["generationId"]),
    revision: revision(record["revision"]),
    ...(record["placement"] === undefined ? {} : { placement: placement(record["placement"]) }),
  };
}

function uiNodeFromArtifact(value: Record<string, unknown>): UiNode {
  const type = string(value["type"]);
  const layout = value["layout"];
  const kind = type === "text" ? "text" : type === "image" ? "image" : type === "container" ? "container" : "component";
  const alt = type === "image" ? string(value["alt"]) : undefined;
  const text = type === "text" ? string(value["text"]) : type === "button" ? string(value["label"]) : type === "input" ? String(value["placeholder"] ?? "Input") : undefined;
  const fill = typeof value["fill"] === "string" ? value["fill"] : type === "text" ? "transparent" : type === "button" ? "#6b5ce7" : type === "input" ? "#f8fafc" : type === "image" ? "#e9edf6" : "#ffffff";
  const color = typeof value["color"] === "string" ? value["color"] : type === "button" ? "#ffffff" : "#1f2933";
  return {
    id: string(value["id"]), kind, label: text ?? alt ?? type, x: number(value["x"]), y: number(value["y"]),
    width: number(value["width"], 120), height: number(value["height"], 48), fill, color, ...(text === undefined ? {} : { text }),
    ...(type === "text" ? { fontSize: number(value["fontSize"], 16) } : {}),
    ...(typeof value["parentId"] === "string" ? { parentId: value["parentId"] } : {}),
    ...(Array.isArray(value["childIds"]) ? { childIds: value["childIds"].map(string) } : {}),
    ...(layout === "free" || layout === "horizontal" || layout === "vertical" ? { layout } : {}),
    ...(typeof value["gap"] === "number" ? { gap: value["gap"] } : {}),
    ...(typeof value["padding"] === "number" ? { padding: value["padding"] } : {}),
    ...(alt === undefined ? {} : { alt }),
    ...(typeof value["assetId"] === "string" ? { assetId: value["assetId"] } : {}),
    ...(typeof value["navigateToPageId"] === "string" ? { targetPageId: value["navigateToPageId"] } : {}), borderRadius: type === "button" ? 14 : type === "input" ? 12 : type === "container" || type === "image" ? 18 : 4,
  };
}

function prototypeFromRevision(input: RevisionPayload, placed: PlacementPayload = {}, generationId?: string): Prototype {
  const document = input.document;
  const x = placed.transform?.x ?? 0;
  const y = placed.transform?.y ?? 0;
  const base = { id: document.prototypeId, artifactRevisionId: input.revisionId, ...(generationId === undefined ? {} : { generationId }), title: document.name, status: input.status, x, y, version: input.revisionNumber, locked: placed.locked === true } as const;
  if (document.kind === "ui") {
    const pages = document.pageOrder.map((pageId) => {
      const page = document.pages[pageId];
      if (page === undefined) throw new Error("Product API returned a missing UI page.");
      const nodes = Object.values(page.nodes).map(uiNodeFromArtifact).sort((left, right) => Number(left.kind !== "container") - Number(right.kind !== "container"));
      return { id: page.id, name: page.name, width: page.width, height: page.height, background: "#f8fafc", rootNodeIds: page.rootNodeIds ?? nodes.filter((node) => node.parentId === undefined).map((node) => node.id), nodes };
    });
    return { ...base, kind: document.preset, pages, activePageId: pages[0]?.id ?? "" };
  }
  if (document.kind === "diagram") {
    const nodes = document.nodeOrder.map((nodeId) => {
      const node = object(document.nodes[nodeId]);
      const type = string(node["type"]);
      return { id: string(node["id"]), label: string(node["label"]), x: number(node["x"]), y: number(node["y"]), width: number(node["width"], 160), height: number(node["height"], 80), shape: type === "lifeline" ? "lifeline" : type === "decision" ? "diamond" : type === "actor" ? "ellipse" : "rounded", fill: "#e7e0f5", color: "#1f2933" } as const;
    });
    const edges = document.edgeOrder.map((edgeId) => {
      const edge = object(document.edges[edgeId]);
      return { id: string(edge["id"]), sourceId: string(edge["sourceNodeId"]), targetId: string(edge["targetNodeId"]), ...(typeof edge["label"] === "string" ? { label: edge["label"] } : {}), dashed: edge["kind"] === "dependency" };
    });
    return { ...base, kind: "diagram", diagramType: document.diagramType, width: placed.width || 960, height: placed.height || 620, nodes, edges };
  }
  return { ...base, kind: "blank", width: placed.width || 720, height: placed.height || 480, nodes: [] };
}

function artifactDocument(prototype: Prototype): ArtifactDocument & { schemaVersion: 1; createdAt: string; updatedAt: string } {
  const timestamp = new Date().toISOString();
  if (prototype.kind === "mobile" || prototype.kind === "web") {
    const pages = Object.fromEntries(prototype.pages.map((page) => {
      const rootIds = page.rootNodeIds?.filter((rootId) => page.nodes.some((node) => node.id === rootId)) ?? page.nodes.filter((node) => node.parentId === undefined).map((node) => node.id);
      const root = page.nodes.find((node) => rootIds.includes(node.id)) ?? page.nodes.find((node) => node.kind === "container") ?? page.nodes[0];
      const nodes = Object.fromEntries(page.nodes.map((node) => {
        const parentId = node.parentId ?? (node.id === root?.id || root === undefined ? undefined : root.id);
        const base = { id: node.id, x: node.x, y: node.y, width: node.width, height: node.height, ...(parentId === undefined ? {} : { parentId }) };
        if (node.kind === "container") return [node.id, { ...base, type: "container", layout: node.layout ?? "free", childIds: node.childIds ?? page.nodes.filter((item) => item.parentId === node.id).map((item) => item.id), fill: node.fill, ...(node.gap === undefined ? {} : { gap: node.gap }), ...(node.padding === undefined ? {} : { padding: node.padding }) }];
        if (node.kind === "text") return [node.id, { ...base, type: "text", text: node.text ?? node.label, fontSize: node.fontSize ?? 17, color: node.color }];
        if (node.kind === "image") return [node.id, { ...base, type: "image", alt: node.alt ?? node.label, ...(node.assetId === undefined ? {} : { assetId: node.assetId }) }];
        return [node.id, { ...base, type: "button", label: node.text ?? node.label, ...(node.targetPageId === undefined ? {} : { navigateToPageId: node.targetPageId }) }];
      }));
      return [page.id, { id: page.id, name: page.name, width: page.width, height: page.height, rootNodeIds: rootIds.length > 0 ? rootIds : root === undefined ? [] : [root.id], nodes }];
    }));
    return { schemaVersion: 1, kind: "ui", prototypeId: prototype.id, name: prototype.title, preset: prototype.kind, defaultViewport: { width: prototype.pages[0]?.width ?? 390, height: prototype.pages[0]?.height ?? 844 }, pageOrder: prototype.pages.map((page) => page.id), pages, createdAt: timestamp, updatedAt: timestamp };
  }
  if (prototype.kind === "diagram") {
    const nodes = Object.fromEntries(prototype.nodes.map((node) => [node.id, { id: node.id, type: node.shape === "lifeline" ? "lifeline" : node.shape === "diamond" ? "decision" : node.shape === "ellipse" ? "actor" : "service", label: node.label, x: node.x, y: node.y, width: node.width, height: node.height }]));
    const edges = Object.fromEntries(prototype.edges.map((edge) => [edge.id, { id: edge.id, sourceNodeId: edge.sourceId, targetNodeId: edge.targetId, kind: prototype.diagramType === "sequence" ? "message" : prototype.diagramType === "flowchart" ? "flow" : "dependency", ...(edge.label === undefined ? {} : { label: edge.label }) }]));
    return { schemaVersion: 1, kind: "diagram", prototypeId: prototype.id, name: prototype.title, diagramType: prototype.diagramType, nodeOrder: prototype.nodes.map((node) => node.id), nodes, edgeOrder: prototype.edges.map((edge) => edge.id), edges, createdAt: timestamp, updatedAt: timestamp };
  }
  return { schemaVersion: 1, kind: "blank", prototypeId: prototype.id, name: prototype.title, createdAt: timestamp, updatedAt: timestamp };
}

function generationKind(intent: string, preset?: EntryRequest["preset"], output?: EntryRequest["customOutput"], diagramType?: EntryRequest["diagramType"]): "mobile" | "web" | "architecture" | "flowchart" | "sequence" {
  if (preset === "mobile") return "mobile";
  if (preset === "web") return "web";
  if (output !== undefined && output !== "software-diagram") throw new Error("The durable backend does not support Blank or custom-size generation yet.");
  if (diagramType !== undefined) return diagramType;
  const normalized = intent.toLowerCase();
  return normalized.includes("sequence") ? "sequence" : normalized.includes("flow") ? "flowchart" : "architecture";
}

export function createHttpProductAdapter(options: HttpAdapterOptions = {}): ProductAdapter {
  const projectId = options.projectId ?? "project-demo";
  const fetcher = options.fetch ?? ((input, init) => fetch(input, init));
  const now = options.now ?? (() => new Date().toISOString());
  const request = async (path: string, init?: RequestInit) => {
    const response = await fetcher(`/api/projects/${encodeURIComponent(projectId)}${path}`, init);
    const body = await response.json();
    if (!response.ok) {
      const rejection = object(body)["rejection"];
      const message = typeof rejection === "object" && rejection !== null && typeof object(rejection)["message"] === "string" ? object(rejection)["message"] as string : `Product API request failed (${response.status}).`;
      throw new Error(message);
    }
    return object(body);
  };
  const create = async (intent: string, kind: ReturnType<typeof generationKind>, scope: string, anchor: { x: number; y: number }, idempotencyKey: string) => {
    const body = await request("/generations", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ idempotencyKey, intent, kind, scope, anchor }) });
    const drafts = body["drafts"];
    if (!Array.isArray(drafts) || drafts[0] === undefined) throw new Error("Product API returned no generated Draft.");
    const generated = draft(drafts[0]);
    return prototypeFromRevision(generated.revision, generated.placement, generated.generationId);
  };
  return {
    async loadWorkspace() {
      const body = await request("/workspace");
      const values = body["prototypes"];
      const prototypes = Array.isArray(values) ? values.map((value) => { const placed = placement(value); if (placed.revision === undefined) throw new Error("Workspace placement is missing its artifact revision."); return prototypeFromRevision(placed.revision, placed); }) : [];
      return { projectId, projectName: prototypes[0]?.title ?? "Untitled project", intent: "", prototypes, conversations: [] };
    },
    async createWorkspace(entry) {
      const prototype = await create(entry.intent, generationKind(entry.intent, entry.preset, entry.customOutput, entry.diagramType), "project", entry.anchor, entry.placeholderId);
      return { projectId, projectName: entry.intent.trim().slice(0, 42) || "Untitled project", intent: entry.intent, prototypes: [prototype], conversations: [
        { id: `${entry.placeholderId}:prompt`, role: "user", text: entry.intent, createdAt: now() },
        { id: `${entry.placeholderId}:result`, role: "assistant", text: `Created a durable ${prototype.kind} Draft.`, createdAt: now() },
      ] };
    },
    async generate(generation) {
      const modifiesExisting = generation.scope === "prototype" || generation.scope === "page" || generation.scope === "selection";
      const kind = modifiesExisting && generation.currentPrototype?.kind === "mobile" ? "mobile" : modifiesExisting && generation.currentPrototype?.kind === "web" ? "web" : modifiesExisting && generation.currentPrototype?.kind === "diagram" ? generation.currentPrototype.diagramType : generationKind(generation.prompt);
      const scope = generation.scope === "canvas" || generation.scope === "generate-here" ? "project" : generation.scope;
      return create(generation.prompt, kind, scope, generation.anchor, generation.placeholderId);
    },
    async keep(prototype) {
      if (prototype.artifactRevisionId === undefined) throw new Error("Draft revision identity is missing.");
      const body = await request(`/drafts/${encodeURIComponent(prototype.artifactRevisionId)}/keep`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ document: artifactDocument(prototype) }) });
      const kept = revision(body["draft"]);
      return prototypeFromRevision(kept, { transform: { x: prototype.x, y: prototype.y }, width: "width" in prototype ? prototype.width : undefined, height: "height" in prototype ? prototype.height : undefined, locked: prototype.locked }, prototype.generationId);
    },
    async discard(prototype) {
      if (prototype.artifactRevisionId === undefined) throw new Error("Draft revision identity is missing.");
      await request(`/drafts/${encodeURIComponent(prototype.artifactRevisionId)}/discard`, { method: "POST" });
    },
  };
}

export function activePage(prototype: UiPrototype) {
  return prototype.pages.find((page) => page.id === prototype.activePageId) ?? prototype.pages[0];
}
