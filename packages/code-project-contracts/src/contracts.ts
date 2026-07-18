import type { ID, ISODateTime } from "@societas/board-schema";

export type Digest = string;
export type CodeProjectFileMode = "text" | "binary";
export type EnvironmentValueType = "string" | "number" | "boolean" | "url";
export type RuntimeCapability = "client-react-vite-typescript" | "browse-export-only";
export type CodeProjectProvenanceSource = "human" | "agent" | "promotion" | "system";

export interface CodeProjectArtifact {
  artifactId: ID;
  projectId: ID;
  kind: "code_project";
  createdBy: ID;
  createdAt: ISODateTime;
  deletedAt?: ISODateTime;
}

export interface CodeProjectTreeEntry {
  path: string;
  mode: CodeProjectFileMode;
  blobHash: Digest;
  mediaType: string;
  sizeBytes: number;
}

export interface CodeProjectEnvironmentVariable {
  name: string;
  type: EnvironmentValueType;
  required: boolean;
  description?: string;
}

export interface CodeProjectEntrypoint {
  name: string;
  path: string;
  kind: "application" | "preview" | "test";
}

export interface CodeProjectManifest {
  schemaVersion: 1;
  framework: "react";
  buildTool: "vite";
  language: "typescript";
  packageManager: "pnpm";
  packageManagerVersion: string;
  runtime: "node";
  runtimeVersion: string;
  executorImageDigest: Digest;
  dependencyManifestPath: string;
  lockfilePath: string;
  entrypoints: CodeProjectEntrypoint[];
  environment: CodeProjectEnvironmentVariable[];
  runtimeCapability: RuntimeCapability;
}

export interface CodeProjectProvenance {
  source: CodeProjectProvenanceSource;
  inputRevisionIds: ID[];
  toolDigests: Record<string, Digest>;
  recipeDigest?: Digest;
}

export interface CodeProjectRevision {
  revisionId: ID;
  artifactId: ID;
  projectId: ID;
  revisionNumber: number;
  parentRevisionId?: ID;
  tree: CodeProjectTreeEntry[];
  treeHash: Digest;
  manifestHash: Digest;
  manifest: CodeProjectManifest;
  assetBlobHashes: Digest[];
  provenance: CodeProjectProvenance;
  createdBy: ID;
  createdAt: ISODateTime;
}

export type { ID, ISODateTime } from "@societas/board-schema";
