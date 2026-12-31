import { nextClientId } from "./client-id";
import { isNativePrototype, prototypeSize, type Point, type Prototype, type WorkspaceSnapshot } from "./model";
import type { WorkspaceAction, WorkspaceState } from "./workspace-state";
import { ProductApiError, prototypeFromRevisionResponse } from "./product-adapter";
import { NATIVE_ARTIFACT_HEADERS } from "./native-artifact-capabilities";
import type { EditableArtifactRevisionRecord } from "@societas/editable-artifact-contracts/browser";
import type { LocalArtifactStorageApi } from "../../../desktop/src/shared/artifact-storage";

export const RESOURCE_DRAG_TYPE = "application/x-canvas-artifact-revision";
export interface ResourceSource { artifactId: string; revisionId: string; viewId?: string }
export interface ResourceCapabilities { read: boolean; place: boolean; fork: boolean; pin: boolean }
export interface LibraryResource {
  artifactId: string; kind: string; name: string; headRevisionId: string; revisionNumber: number; createdAt: string; updatedAt: string;
  documentSupport: "editable" | "readonly" | "unsupported";
  capabilities: ResourceCapabilities;
  placements: Array<{ boardId: string; placementId: string; revisionId: string }>;
}
export interface LibraryRevision {
  revisionId: string; revisionNumber: number; status: string; createdAt: string; parentRevisionId?: string; restoredFromRevisionId?: string;
  documentSupport: LibraryResource["documentSupport"]; capabilities: ResourceCapabilities;
}
export interface LibraryPage<T> { items: T[]; nextCursor?: string }
export type ResourceAction =
  | { operation: "place" | "fork"; source: ResourceSource; anchor?: Point }
  | { operation: "pin"; target: Prototype; revisionId: string }
  | { operation: "restore"; target: Prototype; sourceRevisionId: string; expectedHeadRevisionId: string }
  | { operation: "remove"; target: Prototype }
  | { operation: "update"; target: Prototype; patch: { x: number; y: number } };
export interface ResourceMutationReceipt { mutationId: string; boardRevision: number; transactionId: string | null; placementId?: string }
export interface ResourceLookup {
  item: LibraryResource;
  readRevision(): Promise<EditableArtifactRevisionRecord>;
}
export interface ResourceLibraryApi {
  list(cursor?: string): Promise<LibraryPage<LibraryResource>>;
  revisions(artifactId: string, cursor?: string): Promise<LibraryPage<LibraryRevision>>;
  readResource(source: ResourceSource): Promise<ResourceLookup>;
  preview(source: ResourceSource): Promise<Prototype>;
  readRevision(source: ResourceSource): Promise<EditableArtifactRevisionRecord>;
  revisionUrl(source: ResourceSource): string | undefined;
  mutate(action: ResourceAction, anchor: Point): Promise<ResourceMutationReceipt>;
  completeMutation(mutationId: string): void;
}

export function resourceReconciliation(state: WorkspaceState, snapshot: WorkspaceSnapshot, action: ResourceAction, receipt: ResourceMutationReceipt): WorkspaceAction {
  return {
    type: "workspaceReconciled", snapshot, basePrototypes: state.prototypes, expectedSessionId: state.sessionId,
    ...(receipt.placementId !== undefined && (action.operation === "place" || action.operation === "fork")
      ? { newPlacement: { prototypeId: receipt.placementId, focus: action.anchor === undefined, selectionAtStart: state.selection } }
      : {}),
  };
}

function object(value: unknown): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw new Error("Resource library returned an invalid object.");
  return value as Record<string, unknown>;
}
function text(value: unknown): string { if (typeof value !== "string" || value.trim() === "") throw new Error("Resource library returned an invalid identity."); return value; }
function integer(value: unknown): number { if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) throw new Error("Resource library returned an invalid revision."); return value; }
function support(value: unknown): LibraryResource["documentSupport"] { if (value !== "editable" && value !== "readonly" && value !== "unsupported") throw new Error("Resource support is unknown."); return value; }
function capabilities(value: unknown): ResourceCapabilities {
  const record = object(value);
  if (["read", "place", "fork", "pin"].some((key) => typeof record[key] !== "boolean")) throw new Error("Resource library returned invalid capabilities.");
  return { read: record["read"] === true, place: record["place"] === true, fork: record["fork"] === true, pin: record["pin"] === true };
}
function page<T>(value: unknown, parse: (value: unknown) => T): LibraryPage<T> {
  const record = object(value);
  if (record["schemaVersion"] !== 1 || !Array.isArray(record["items"])) throw new Error("Resource library schema is unsupported.");
  return { items: record["items"].map(parse), ...(record["nextCursor"] === undefined ? {} : { nextCursor: text(record["nextCursor"]) }) };
}
function resource(value: unknown): LibraryResource {
  const record = object(value);
  if (!Array.isArray(record["placements"])) throw new Error("Resource placements are missing.");
  return { artifactId: text(record["artifactId"]), kind: text(record["kind"]), name: text(record["name"]), headRevisionId: text(record["headRevisionId"]), revisionNumber: integer(record["revisionNumber"]), createdAt: text(record["createdAt"]), updatedAt: text(record["updatedAt"]), documentSupport: support(record["documentSupport"]), capabilities: capabilities(record["capabilities"]), placements: record["placements"].map((value) => { const placement = object(value); return { boardId: text(placement["boardId"]), placementId: text(placement["placementId"]), revisionId: text(placement["revisionId"]) }; }) };
}
function revision(value: unknown): LibraryRevision {
  const record = object(value);
  return { revisionId: text(record["revisionId"]), revisionNumber: integer(record["revisionNumber"]), status: text(record["status"]), createdAt: text(record["createdAt"]), documentSupport: support(record["documentSupport"]), capabilities: capabilities(record["capabilities"]), ...(record["parentRevisionId"] === undefined ? {} : { parentRevisionId: text(record["parentRevisionId"]) }), ...(record["restoredFromRevisionId"] === undefined ? {} : { restoredFromRevisionId: text(record["restoredFromRevisionId"]) }) };
}
export function parseResourceDrag(value: string): ResourceSource | undefined {
  try { const record = object(JSON.parse(value)); return { artifactId: text(record["artifactId"]), revisionId: text(record["revisionId"]) }; } catch { return undefined; }
}

export function createResourceLibraryApi(projectId: string, boardId: string, fetcher: typeof fetch = fetch): ResourceLibraryApi {
  const base = `/api/projects/${encodeURIComponent(projectId)}`;
  const revisionUrl = (source: ResourceSource) => `${base}/artifact-library/${encodeURIComponent(source.artifactId)}/revisions/${encodeURIComponent(source.revisionId)}`;
  const request = async (url: string, init?: RequestInit): Promise<Record<string, unknown>> => {
    const response = await fetcher(url, { ...init, headers: { ...NATIVE_ARTIFACT_HEADERS, ...Object.fromEntries(new Headers(init?.headers).entries()) } });
    const body = object(await response.json());
    if (!response.ok) {
      const error = object(body["error"] ?? body["rejection"] ?? {});
      throw new ProductApiError(typeof error["message"] === "string" ? error["message"] : `Resource request failed (${response.status}).`, response.status, typeof error["code"] === "string" ? error["code"] : "resource_request_failed");
    }
    return body;
  };
  return createResourceLibraryClient(projectId, {
    revisionUrl,
    list: cursor => request(`${base}/artifact-library?limit=30${cursor === undefined ? "" : `&cursor=${encodeURIComponent(cursor)}`}`),
    revisions: (artifactId, cursor) => request(`${base}/artifact-library/${encodeURIComponent(artifactId)}/revisions?limit=30${cursor === undefined ? "" : `&cursor=${encodeURIComponent(cursor)}`}`),
    read: source => request(revisionUrl(source)),
    mutate: (body, native) => request(`${base}/${native ? "artifact" : "placement"}-mutations?boardId=${encodeURIComponent(boardId)}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }),
  });
}
export function createDesktopResourceLibraryApi(projectId: string, sessionId: string, api: Pick<LocalArtifactStorageApi, "list" | "listRevisions" | "getRevision" | "mutate">): ResourceLibraryApi {
  return createResourceLibraryClient(projectId, {
    revisionUrl: () => undefined,
    list: cursor => api.list({ sessionId, limit: 30, ...(cursor === undefined ? {} : { cursor }) }),
    revisions: (artifactId, cursor) => api.listRevisions({ sessionId, artifactId, limit: 30, ...(cursor === undefined ? {} : { cursor }) }),
    read: source => api.getRevision({ sessionId, artifactId: source.artifactId, revisionId: source.revisionId }),
    mutate: async (body) => {
      const { parseArtifactPlacementMutation } = await import("@societas/editable-artifact-contracts");
      return api.mutate({ sessionId, mutation: parseArtifactPlacementMutation(body) });
    },
  });
}
interface ResourceLibraryTransport {
  revisionUrl(source: ResourceSource): string | undefined;
  list(cursor?: string): Promise<unknown>;
  revisions(artifactId: string, cursor?: string): Promise<unknown>;
  read(source: ResourceSource): Promise<unknown>;
  mutate(body: Record<string, unknown>, native: boolean): Promise<unknown>;
}
function createResourceLibraryClient(projectId: string, transport: ResourceLibraryTransport): ResourceLibraryApi {
  const read = async (source: ResourceSource) => {
    const cleanSource = { artifactId: source.artifactId, revisionId: source.revisionId };
    const body = object(await transport.read(cleanSource)), artifact = resource(body["artifact"]), selected = object(body["revision"]);
    if (body["schemaVersion"] !== 1 || artifact.artifactId !== cleanSource.artifactId || selected["artifactId"] !== cleanSource.artifactId || selected["projectId"] !== projectId || selected["revisionId"] !== cleanSource.revisionId) throw new Error("Resource revision belongs to another request.");
    return { selected, artifact, capabilities: capabilities(selected["capabilities"]), support: support(selected["documentSupport"]) };
  };
  const validatedRevision = async (result: Awaited<ReturnType<typeof read>>) => {
    if (!result.capabilities.read || result.support !== "editable") throw new Error("This saved resource cannot be read with the current access or Canvas version.");
    const revision = { ...result.selected };
    delete revision["documentSupport"]; delete revision["capabilities"];
    const contracts = await import("@societas/editable-artifact-contracts");
    const validateRevision: (value: unknown) => asserts value is EditableArtifactRevisionRecord = contracts.validateEditableArtifactRevisionRecord;
    validateRevision(revision);
    return revision;
  };
  const editable = (selected: Record<string, unknown>, documentSupport: LibraryResource["documentSupport"]): Prototype => {
    if (documentSupport !== "editable") throw new Error("This resource needs an editor that is not available in this Canvas version.");
    return prototypeFromRevisionResponse(selected);
  };
  // Keep the exact request and receipt through transport or refresh failures.
  // Repeating the same action then reuses its mutation ID and placement ID.
  const attempts = new Map<string, { body: Record<string, unknown>; native: boolean; receipt?: ResourceMutationReceipt }>();
  return {
    revisionUrl: source => transport.revisionUrl({ artifactId: source.artifactId, revisionId: source.revisionId }),
    async list(cursor) { return page(await transport.list(cursor), resource); },
    async revisions(artifactId, cursor) {
      const body = object(await transport.revisions(artifactId, cursor));
      if (body["artifactId"] !== artifactId) throw new Error("Resource versions belong to another artifact.");
      return page(body, revision);
    },
    async readResource(source) {
      const result = await read(source);
      return { item: result.artifact, readRevision: () => validatedRevision(result) };
    },
    async preview(source) { const result = await read(source); return editable(result.selected, result.support); },
    async readRevision(source) { return validatedRevision(await read(source)); },
    completeMutation(mutationId) { for (const [key, attempt] of attempts) if (attempt.body["mutationId"] === mutationId) attempts.delete(key); },
    async mutate(action, anchor) {
      const target = "target" in action ? action.target : undefined;
      if (target !== undefined && (target.placementIdentityUnresolved || target.boardElementId !== target.id || target.artifactRevisionId === undefined || target.elementRevision === undefined)) throw new Error("Reload this placement before changing it.");
      const position = "source" in action ? action.anchor ?? anchor : undefined;
      const cleanSource = "source" in action ? { artifactId: action.source.artifactId, revisionId: action.source.revisionId } : undefined;
      const mutationTarget = target === undefined ? undefined : { placementId: target.id, artifactId: target.artifactId, revisionId: target.artifactRevisionId, elementRevision: target.elementRevision };
      const key = JSON.stringify({ operation: action.operation, source: cleanSource, target: mutationTarget, revisionId: "revisionId" in action ? action.revisionId : undefined, sourceRevisionId: "sourceRevisionId" in action ? action.sourceRevisionId : undefined, expectedHeadRevisionId: "expectedHeadRevisionId" in action ? action.expectedHeadRevisionId : undefined, patch: "patch" in action ? action.patch : undefined, position });
      let attempt = attempts.get(key);
      if (attempt === undefined) {
        const common = { mutationId: nextClientId(`placement-${action.operation}`), operation: action.operation, clientTimestamp: new Date().toISOString() };
        if (cleanSource !== undefined && "source" in action) {
          const result = await read(cleanSource);
          if (!result.capabilities[action.operation]) throw new Error("You cannot place this resource with the current access or Canvas version.");
          const prototype = editable(result.selected, result.support);
          attempt = { native: isNativePrototype(prototype), body: { ...common, source: cleanSource, placement: { placementId: nextClientId("placement"), ...position, ...prototypeSize(prototype) } } };
        } else if ("target" in action) {
          if (action.operation === "pin") {
            const result = await read({ artifactId: action.target.artifactId, revisionId: action.revisionId });
            if (!result.capabilities.pin) throw new Error("This revision cannot be pinned with the current access or Canvas version.");
          } else if (action.operation === "restore") {
            const result = await read({ artifactId: action.target.artifactId, revisionId: action.sourceRevisionId });
            if (!result.capabilities.pin || result.support !== "editable") throw new Error("This revision cannot be restored with the current access or Canvas version.");
          }
          attempt = {
            native: isNativePrototype(action.target),
            body: {
              ...common,
              target: mutationTarget,
              ...(action.operation === "pin"
                ? { revisionId: action.revisionId }
                : action.operation === "restore"
                  ? { sourceRevisionId: action.sourceRevisionId, expectedHeadRevisionId: action.expectedHeadRevisionId }
                  : action.operation === "update"
                    ? { patch: action.patch }
                    : {}),
            },
          };
        } else {
          throw new Error("Unsupported resource mutation.");
        }
        attempts.set(key, attempt);
      }
      if (attempt.receipt !== undefined) return attempt.receipt;
      const body = object(await transport.mutate(attempt.body, attempt.native));
      if (body["schemaVersion"] !== 1 || body["operation"] !== action.operation || body["mutationId"] !== attempt.body["mutationId"]) throw new Error("Placement mutation returned another request's result.");
      let placementId: string | undefined;
      if (action.operation === "remove") { if (body["placement"] !== null) throw new Error("Placement removal was not confirmed."); }
      else {
        const placement = object(body["placement"]);
        placementId = text(placement["id"]);
        const expectedId = mutationTarget?.placementId ?? object(attempt.body["placement"])["placementId"];
        const restoredRevisionId = action.operation === "restore" && body["revision"] !== undefined ? text(object(body["revision"])["revisionId"]) : undefined;
        if (
          placementId !== expectedId
          || (action.operation === "update" && (placement["artifactId"] !== action.target.artifactId || placement["artifactRevisionId"] !== action.target.artifactRevisionId))
          || (action.operation === "pin" && (placement["artifactId"] !== action.target.artifactId || placement["artifactRevisionId"] !== action.revisionId))
          || (action.operation === "restore" && (placement["artifactId"] !== action.target.artifactId || typeof placement["artifactRevisionId"] !== "string" || placement["artifactRevisionId"].trim() === "" || (restoredRevisionId !== undefined && placement["artifactRevisionId"] !== restoredRevisionId)))
          || (action.operation === "place" && (placement["artifactId"] !== action.source.artifactId || placement["artifactRevisionId"] !== action.source.revisionId))
        ) throw new Error("Placement mutation returned another placement's result.");
        if (action.operation === "fork" && (placement["artifactId"] === action.source.artifactId || object(body["forkedFrom"])["artifactId"] !== action.source.artifactId || object(body["forkedFrom"])["revisionId"] !== action.source.revisionId)) throw new Error("Fork did not create an independent resource.");
      }
      const receipt = { mutationId: text(body["mutationId"]), boardRevision: integer(body["boardRevision"]), transactionId: body["transactionId"] === null ? null : text(body["transactionId"]), ...(placementId === undefined ? {} : { placementId }) };
      attempt.receipt = receipt;
      return receipt;
    },
  };
}
