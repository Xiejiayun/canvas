import type { ID, ISODateTime } from "@societas/board-schema";

export interface ContextEntry {
  id: ID;
  topic: string;
  rationale: string;
  sourceRefs: string[];
}

export interface AccessibilityPolicy {
  minimumContrastRatio: number;
  requireKeyboardNavigation: boolean;
  respectReducedMotion: boolean;
  minimumTargetSizePx: number;
  requireAltText: boolean;
}

export interface ProjectContextRevision {
  id: ID;
  projectId: ID;
  revisionNumber: number;
  parentRevisionId?: ID;
  projectGoals: string[];
  targetAudiences: string[];
  brandVoice: string[];
  semanticRationale: ContextEntry[];
  accessibilityPolicy: AccessibilityPolicy;
  forbiddenPatterns: string[];
  designSystemRevisionId?: ID;
  createdBy: ID;
  createdAt: ISODateTime;
}

export type DesignTokenType =
  | "color"
  | "dimension"
  | "fontFamily"
  | "fontWeight"
  | "duration"
  | "number"
  | "string"
  | "boolean";

export interface DesignToken {
  type: DesignTokenType;
  value: string | number | boolean;
  description?: string;
}

export type ComponentPropertyKind = "string" | "number" | "boolean" | "enum";

export interface ComponentPropertyDefinition {
  name: string;
  kind: ComponentPropertyKind;
  required: boolean;
  enumValues?: string[];
}

export interface ComponentDefinition {
  id: ID;
  name: string;
  description?: string;
  properties: ComponentPropertyDefinition[];
  slotNames: string[];
}

export interface DesignSystemRevision {
  id: ID;
  projectId: ID;
  revisionNumber: number;
  parentRevisionId?: ID;
  tokens: Record<string, DesignToken>;
  componentDefinitions: ComponentDefinition[];
  assetLibraryRefs: ID[];
  createdBy: ID;
  createdAt: ISODateTime;
}
