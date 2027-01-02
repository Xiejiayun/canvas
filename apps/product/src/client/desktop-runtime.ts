import type { WorkspaceSnapshot } from "./model";
import type { GitHubCopilotApi } from "./github-copilot-client";
import type { GenerationInteraction, GenerationInteractionResponse } from "@societas/product-runtime/generation-interaction";
import type { PrototypeGenerationProgress } from "./generation-progress";
import type { LocalGeneratedArtifactResources } from "../../../desktop/src/shared/artifact-storage";

export interface DesktopSessionSummary {
  sessionId: string;
  projectId: string;
  title: string;
  updatedAt: string;
  prototypeCount: number;
  conversationCount: number;
  localRevision: number;
  accountId?: string;
}

export interface DesktopSessionRecord extends DesktopSessionSummary {
  snapshot: WorkspaceSnapshot;
}

export type DesktopModelProtocol = "openai-chat-completions" | "openai-responses";

export interface DesktopModelSettings {
  protocol: DesktopModelProtocol;
  baseUrl: string;
  model: string;
  timeoutMs: number;
  hasApiKey: boolean;
}

export interface DesktopModelSettingsDraft extends Omit<DesktopModelSettings, "hasApiKey"> {
  apiKey?: string;
  clearApiKey?: boolean;
}

export interface DesktopModelConnectionResult {
  ok: true;
  models: string[];
  message: string;
}

export interface AccountModelSettings extends DesktopModelSettings {
  version: number;
  verifiedAt: string;
  updatedAt: string;
}

export interface ModelConnectionApi {
  getSettings(): Promise<DesktopModelSettings>;
  saveSettings(input: DesktopModelSettingsDraft): Promise<DesktopModelSettings>;
  testConnection(input: DesktopModelSettingsDraft): Promise<DesktopModelConnectionResult>;
  getAccountSettings?(): Promise<AccountModelSettings | undefined>;
  saveAccountSettings?(input: DesktopModelSettingsDraft): Promise<AccountModelSettings>;
  removeAccountSettings?(): Promise<void>;
}

export interface DesktopGoogleAccount {
  actorId: string;
  subject: string;
  email: string;
  displayName: string;
  pictureUrl?: string;
  authMethod: "google";
}

export interface DesktopAccountState {
  account?: DesktopGoogleAccount;
  googleClientId: string;
}

export interface CanvasDesktopBridge {
  readonly artifacts?: import("../../../desktop/src/shared/artifact-storage").LocalArtifactStorageApi;
  readonly copilot: GitHubCopilotApi;
  readonly platform: "win32" | "darwin" | "linux";
  getVersion(): Promise<string>;
  readonly sessions: {
    list(): Promise<DesktopSessionSummary[]>;
    read(sessionId: string): Promise<DesktopSessionRecord | undefined>;
    save(input: { sessionId: string; snapshot: WorkspaceSnapshot; expectedAccountId?: string | null; expectedLocalRevision?: number }): Promise<DesktopSessionSummary>;
    saveChanges?(input: { sessionId: string; baseSnapshot: WorkspaceSnapshot; snapshot: WorkspaceSnapshot; expectedAccountId: string | null }): Promise<DesktopSessionRecord>;
    archive(sessionId: string): Promise<void>;
  };
  readonly lifecycle: {
    ready(): void;
    onBeforeClose(handler: () => Promise<void | "confirm-discard">): () => void;
    onNewSession(handler: () => void): () => void;
    onOpenModelSettings(handler: () => void): () => void;
    onOpenAccount(handler: () => void): () => void;
  };
  readonly models: ModelConnectionApi & {
    retainedGeneration?: {
      prepare(input: { submissionId: string; generation: Record<string, unknown>; presentation?: import("../../../desktop/src/shared/generation-recovery").DesktopGenerationPresentation; expectedAccountId?: string | null }): Promise<import("../../../desktop/src/shared/generation-recovery").DesktopGenerationRecord>;
      list(input: { sessionId: string }): Promise<{ records: import("../../../desktop/src/shared/generation-recovery").DesktopGenerationRecord[]; unreadable: number }>;
      read(input: { sessionId: string; submissionId: string }): Promise<import("../../../desktop/src/shared/generation-recovery").DesktopGenerationRecord>;
      deliver?(input: { sessionId: string; submissionId: string; expectedLocalRevision: number; resolution?: "original" | "copy" }): Promise<{ session: DesktopSessionRecord; replayed: boolean }>;
      prepareNewAttempt?(input: { sessionId: string; submissionId: string; newSubmissionId: string }): Promise<import("../../../desktop/src/shared/generation-recovery").DesktopGenerationRecord>;
      resume(input: { sessionId: string; submissionId: string }, onProgress?: (progress: PrototypeGenerationProgress) => void, onInteraction?: (interaction: GenerationInteraction) => void): Promise<import("../../../desktop/src/shared/generation-recovery").DesktopRecoveryOutcome>;
    };
    respondToGenerationInteraction(id: string, response: GenerationInteractionResponse): Promise<void>;
    generatePrototype(input: { intent: string; prototypeId: string; artifactKind: "mobile" | "web" | "diagram" | string; sessionId?: string; purpose?: "design" | "prototype"; artifactEdit?: import("@societas/product-runtime/artifact-edit-input").ArtifactEditInput; referenceImages?: import("./generation-image-attachments").GenerationImageAttachment[]; imageReferences?: import("./generation-image-attachments").GenerationImageReference[] }, onProgress?: (progress: PrototypeGenerationProgress) => void, onInteraction?: (interaction: GenerationInteraction) => void): Promise<{ document: unknown; providerId: string; progress?: PrototypeGenerationProgress } & LocalGeneratedArtifactResources>;
  };
  readonly accounts: {
    getState(): Promise<DesktopAccountState>;
    saveGoogleClientId(clientId: string): Promise<DesktopAccountState>;
    signInWithGoogle(): Promise<DesktopAccountState>;
    disconnect(): Promise<DesktopAccountState>;
  };
}

declare global {
  interface Window {
    canvasDesktop?: CanvasDesktopBridge;
  }
}

export function isCanvasDesktop(): boolean {
  return typeof window !== "undefined" && window.canvasDesktop !== undefined;
}
