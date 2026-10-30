import type { BoardElement } from "@societas/board-schema";
import type { PrototypeArtifactDocument, PrototypeArtifactRecord, PrototypeArtifactRevisionRecord } from "@societas/prototype-artifacts";
import { readArtifactDocument } from "./compatibility.js";
import { ArtifactValidationError, plainRecord } from "./registry.js";
import { collectArtifactResourceRefs } from "./registry.js";
import type { EditableArtifactDocument, EditableArtifactRecord, EditableArtifactRevisionRecord } from "./contracts.js";
import { parseArtifactResourceBindings, type ArtifactResourceBinding } from "./artifact-resources.js";

export interface PlacementMutationTarget {
  placementId: string;
  artifactId: string;
  revisionId: string;
  elementRevision: number;
}
export interface PlacementSource { artifactId: string; revisionId: string }
export interface NewPlacement {
  placementId: string;
  x: number;
  y: number;
  width: number;
  height: number;
  parentId?: string;
}
export interface PlacementPatch {
  x?: number;
  y?: number;
  width?: number;
  height?: number;
  locked?: boolean;
  bookmarked?: boolean;
}
interface MutationBase { mutationId: string; clientTimestamp: string }
/** v1 only opens the four established document kinds. Native resources need their own validated boundary. */
export type PlacementMutation = MutationBase & (
  | { operation: "place"; source: PlacementSource; placement: NewPlacement }
  | { operation: "fork"; source: PlacementSource; placement: NewPlacement; name?: string }
  | { operation: "pin"; target: PlacementMutationTarget; revisionId: string }
  | { operation: "remove"; target: PlacementMutationTarget }
  | { operation: "update"; target: PlacementMutationTarget; patch: PlacementPatch }
  | { operation: "save"; target: PlacementMutationTarget; expectedHeadRevisionId: string; document: PrototypeArtifactDocument }
  | { operation: "restore"; target: PlacementMutationTarget; expectedHeadRevisionId: string; sourceRevisionId: string }
);
export interface PlacementMutationResult {
  schemaVersion: 1;
  mutationId: string;
  operation: PlacementMutation["operation"];
  replayed: boolean;
  changed: boolean;
  transactionId: string | null;
  boardRevision: number;
  placement: BoardElement | null;
  artifact?: PrototypeArtifactRecord;
  revision?: PrototypeArtifactRevisionRecord;
  forkedFrom?: PlacementSource;
}

/** Native-aware protocol has an explicit resource adoption boundary and preserves placement identity. */
export type ArtifactPlacementMutation = Exclude<PlacementMutation, { operation: "save" }> | (MutationBase & (
  | { operation: "create"; document: EditableArtifactDocument; placement: NewPlacement; resources: ArtifactResourceBinding[] }
  | { operation: "save"; target: PlacementMutationTarget; expectedHeadRevisionId: string; document: EditableArtifactDocument; resources: ArtifactResourceBinding[]; keepPreviousPlacement?: NewPlacement }
));
export interface ArtifactPlacementMutationResult extends Omit<PlacementMutationResult, "operation" | "artifact" | "revision"> {
  operation: ArtifactPlacementMutation["operation"];
  artifact?: EditableArtifactRecord;
  revision?: EditableArtifactRevisionRecord;
}

function fail(path: string, message: string): never { throw new ArtifactValidationError(path, message); }
function object(value: unknown, path: string, required: string[], optional: string[] = []): Record<string, unknown> {
  const record = plainRecord(value, path);
  if (required.some(key => !Object.hasOwn(record, key)) || Object.keys(record).some(key => !required.includes(key) && !optional.includes(key))) fail(path, "has missing or unexpected fields");
  return record;
}
function id(value: unknown, path: string): void {
  if (typeof value !== "string" || value.trim().length === 0 || value.length > 240) fail(path, "requires a non-empty string of at most 240 characters");
}
function number(value: unknown, path: string, positive = false): void {
  if (typeof value !== "number" || !Number.isFinite(value) || (positive && value <= 0)) fail(path, "requires a finite number" + (positive ? " greater than zero" : ""));
}
function parseMutation(value: unknown, native: boolean): Record<string, unknown> {
  const initial = plainRecord(value, "mutation");
  const operation = initial["operation"];
  const common = ["operation", "mutationId", "clientTimestamp"];
  const fields: Record<string, string[]> = {
    place: ["source", "placement"], fork: ["source", "placement"], pin: ["target", "revisionId"],
    remove: ["target"], update: ["target", "patch"], save: ["target", "expectedHeadRevisionId", "document"],
    restore: ["target", "expectedHeadRevisionId", "sourceRevisionId"],
  };
  if (native) { fields["create"] = ["document", "placement", "resources"]; fields["save"] = [...fields["save"]!, "resources"]; }
  if (typeof operation !== "string" || !Object.hasOwn(fields, operation)) fail("mutation.operation", "is unsupported");
  const record = object(value, "mutation", [...common, ...fields[operation]!], operation === "fork" ? ["name"] : native && operation === "save" ? ["keepPreviousPlacement"] : []);
  id(record["mutationId"], "mutation.mutationId");
  const timestamp = record["clientTimestamp"];
  if (typeof timestamp !== "string" || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/.test(timestamp)
    || !Number.isFinite(Date.parse(timestamp)) || new Date(timestamp).toISOString() !== timestamp.replace(/Z$/, timestamp.includes(".") ? "Z" : ".000Z")) fail("mutation.clientTimestamp", "requires an ISO UTC timestamp");
  if (Object.hasOwn(record, "target")) {
    const target = object(record["target"], "mutation.target", ["placementId", "artifactId", "revisionId", "elementRevision"]);
    for (const key of ["placementId", "artifactId", "revisionId"]) id(target[key], `mutation.target.${key}`);
    if (!Number.isSafeInteger(target["elementRevision"]) || (target["elementRevision"] as number) < 1) fail("mutation.target.elementRevision", "requires a positive safe integer");
  }
  if (Object.hasOwn(record, "source")) {
    const source = object(record["source"], "mutation.source", ["artifactId", "revisionId"]);
    id(source["artifactId"], "mutation.source.artifactId"); id(source["revisionId"], "mutation.source.revisionId");
  }
  for (const field of ["placement", "keepPreviousPlacement"]) if (Object.hasOwn(record, field)) {
    const placement = object(record[field], `mutation.${field}`, ["placementId", "x", "y", "width", "height"], ["parentId"]);
    id(placement["placementId"], `mutation.${field}.placementId`);
    if (Object.hasOwn(placement, "parentId")) id(placement["parentId"], `mutation.${field}.parentId`);
    for (const key of ["x", "y", "width", "height"]) number(placement[key], `mutation.${field}.${key}`, key === "width" || key === "height");
  }
  for (const key of ["expectedHeadRevisionId", "sourceRevisionId", "revisionId", "name"]) if (Object.hasOwn(record, key)) id(record[key], `mutation.${key}`);
  if (operation === "update") {
    const patch = object(record["patch"], "mutation.patch", [], ["x", "y", "width", "height", "locked", "bookmarked"]);
    if (Object.keys(patch).length === 0) fail("mutation.patch", "requires at least one field");
    for (const [key, field] of Object.entries(patch)) {
      if (key === "locked" || key === "bookmarked") { if (typeof field !== "boolean") fail(`mutation.patch.${key}`, "requires a boolean"); }
      else number(field, `mutation.patch.${key}`, key === "width" || key === "height");
    }
  }
  if (operation === "save" || operation === "create") {
    const document = readArtifactDocument(record["document"]);
    if (document.status !== "supported" || !native && (document.document.kind === "poster" || document.document.kind === "scene")) fail("mutation.document", "The mutation requires a supported document kind and schema");
    if (native) {
      const bindings = parseArtifactResourceBindings(record["resources"]), refs = collectArtifactResourceRefs(document.document);
      if (bindings.length !== refs.length || refs.some(ref => !bindings.some(binding => binding.hash === ref.hash))) fail("mutation.resources", "must exactly cover document resource hashes");
    }
  }
  return structuredClone(record);
}

export function parsePlacementMutation(value: unknown): PlacementMutation { return parseMutation(value, false) as unknown as PlacementMutation; }
export function parseArtifactPlacementMutation(value: unknown): ArtifactPlacementMutation { return parseMutation(value, true) as unknown as ArtifactPlacementMutation; }
