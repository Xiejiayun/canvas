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
    save(input: { sessionId: string; snapshot: WorkspaceSnapshot }): Promise<DesktopSessionSummary>;
    archive(sessionId: string): Promise<void>;
  };
  readonly lifecycle: {
    ready(): void;
    onBeforeClose(handler: () => Promise<void>): () => void;
    onNewSession(handler: () => void): () => void;
    onOpenModelSettings(handler: () => void): () => void;
    onOpenAccount(handler: () => void): () => void;
  };
  readonly models: ModelConnectionApi & {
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
