import type { ID, ISODateTime } from "@societas/board-schema";

export type ArtifactKind = "image" | "diagram" | "ui" | "video" | "model3d";

export interface Artifact {
  id: ID;
  projectId: ID;
  kind: ArtifactKind;
  currentRevisionId: ID;
  createdBy: ID;
  createdAt: ISODateTime;
  deletedAt?: ISODateTime;
}

export type ProvenanceSource = "upload" | "human-edit" | "agent" | "import" | "system";
export type SafetyResultStatus = "passed" | "failed" | "not_run";

export type JsonValue =
  | null
  | boolean
  | number
  | string
  | JsonValue[]
  | { [key: string]: JsonValue };

export interface SafetyResult {
  checkId: string;
  status: SafetyResultStatus;
  details?: { [key: string]: JsonValue };
}

export interface Provenance {
  schemaVersion: number;
  source: ProvenanceSource;
  providerId?: string;
  modelOrAgentId?: string;
  toolVersions: Record<string, string>;
  inputRevisionIds: ID[];
  safetyResults: SafetyResult[];
  recipeSchemaVersion: number;
}

export interface CropImageStep {
  type: "crop";
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface MaskImageStep {
  type: "mask";
  maskBlobId: ID;
}

export type ImageFilterName = "brightness" | "contrast" | "saturation" | "blur";

export interface FilterImageStep {
  type: "filter";
  name: ImageFilterName;
  amount: number;
}

export interface InpaintImageStep {
  type: "inpaint";
  maskBlobId: ID;
  prompt: string;
}

export type ImageExpandFillMode = "transparent" | "edge" | "generate";

export interface ExpandImageStep {
  type: "expand";
  top: number;
  right: number;
  bottom: number;
  left: number;
  fillMode: ImageExpandFillMode;
  prompt?: string;
}

export interface ReplaceImageStep {
  type: "replace";
  replacementBlobId: ID;
}

export type ImageRecipeStep =
  | CropImageStep
  | MaskImageStep
  | FilterImageStep
  | InpaintImageStep
  | ExpandImageStep
  | ReplaceImageStep;

export interface ImageRecipe {
  kind: "image";
  schemaVersion: number;
  sourceBlobId: ID;
  steps: ImageRecipeStep[];
}

export type ArtifactRecipe = ImageRecipe;

export interface ArtifactRevision<TRecipe extends ArtifactRecipe = ImageRecipe> {
  id: ID;
  artifactId: ID;
  revisionNumber: number;
  parentRevisionId?: ID;
  schemaVersion: number;
  recipe: TRecipe;
  sourceBlobIds: ID[];
  outputBlobIds: ID[];
  previewBlobIds: ID[];
  metadata: { [key: string]: JsonValue };
  contentHash: string;
  provenance: Provenance;
  createdBy: ID;
  createdAt: ISODateTime;
}

export type { ID, ISODateTime } from "@societas/board-schema";
