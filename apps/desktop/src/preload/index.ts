import { contextBridge, ipcRenderer } from "electron";
import { generatePrototypeWithProgress } from "./generation-ipc.js";
import type { GenerationInteraction, GenerationInteractionResponse } from "@societas/product-runtime/generation-interaction";
import type { PrototypeGenerationProgress } from "@societas/product-runtime/prototype-generation-provider";
import type { LocalArtifactStorageApi } from "../shared/artifact-storage.js";
import { createCloseCoordinator } from "./close-coordinator.js";

const closeCoordinator = createCloseCoordinator((channel, requestId, message) => ipcRenderer.send(channel, requestId, message));
ipcRenderer.on("app:before-close", (_event, requestId: unknown) => { void closeCoordinator.flush(requestId); });

const artifacts = Object.freeze<LocalArtifactStorageApi>({
  getUserReview: input => ipcRenderer.invoke("artifacts:get-user-review", input),
  submitUserReview: input => ipcRenderer.invoke("artifacts:submit-user-review", input),
  mutate: input => ipcRenderer.invoke("artifacts:mutate", input),
  list: input => ipcRenderer.invoke("artifacts:list", input),
  listRevisions: input => ipcRenderer.invoke("artifacts:list-revisions", input),
  getRevision: input => ipcRenderer.invoke("artifacts:get-revision", input),
  stageResource: input => ipcRenderer.invoke("artifacts:stage-resource", input),
  readResource: input => ipcRenderer.invoke("artifacts:read-resource", input),
  openDraft: input => ipcRenderer.invoke("artifacts:open-draft", input),
  writeDraft: input => ipcRenderer.invoke("artifacts:write-draft", input),
  clearDraft: input => ipcRenderer.invoke("artifacts:clear-draft", input),
});

contextBridge.exposeInMainWorld("canvasDesktop", Object.freeze({
  platform: process.platform,
  artifacts,
  getVersion: (): Promise<string> => ipcRenderer.invoke("app:get-version") as Promise<string>,
  sessions: Object.freeze({
    list: (): Promise<unknown> => ipcRenderer.invoke("sessions:list") as Promise<unknown>,
    read: (sessionId: string): Promise<unknown> => ipcRenderer.invoke("sessions:read", sessionId) as Promise<unknown>,
    save: (input: unknown): Promise<unknown> => ipcRenderer.invoke("sessions:save", input) as Promise<unknown>,
    saveChanges: (input: unknown): Promise<unknown> => ipcRenderer.invoke("sessions:save-changes", input),
    archive: (sessionId: string): Promise<void> => ipcRenderer.invoke("sessions:archive", sessionId) as Promise<void>,
  }),
  lifecycle: Object.freeze({
    ready: (): void => ipcRenderer.send("app:renderer-ready"),
    onBeforeClose: (handler: () => Promise<void>): (() => void) => closeCoordinator.register(handler),
    onNewSession: (handler: () => void): (() => void) => {
      ipcRenderer.on("app:new-session", handler);
      return () => ipcRenderer.removeListener("app:new-session", handler);
    },
    onOpenModelSettings: (handler: () => void): (() => void) => {
      ipcRenderer.on("app:open-model-settings", handler);
      return () => ipcRenderer.removeListener("app:open-model-settings", handler);
    },
    onOpenAccount: (handler: () => void): (() => void) => {
      ipcRenderer.on("app:open-account", handler);
      return () => ipcRenderer.removeListener("app:open-account", handler);
    },
  }),
  models: Object.freeze({
    retainedGeneration: Object.freeze({
      prepare: (input: unknown): Promise<unknown> => ipcRenderer.invoke("models:prepare-generation", input),
      list: (input: unknown): Promise<unknown> => ipcRenderer.invoke("models:list-generations", input),
      read: (input: unknown): Promise<unknown> => ipcRenderer.invoke("models:read-generation", input),
      deliver: (input: unknown): Promise<unknown> => ipcRenderer.invoke("models:deliver-generation", input),
      prepareNewAttempt: (input: unknown): Promise<unknown> => ipcRenderer.invoke("models:prepare-new-generation", input),
      resume: (input: unknown, onProgress?: (progress: PrototypeGenerationProgress) => void, onInteraction?: (interaction: GenerationInteraction) => void): Promise<unknown> => generatePrototypeWithProgress(ipcRenderer, input, onProgress, onInteraction, "models:resume-generation"),
    }),
    getSettings: (): Promise<unknown> => ipcRenderer.invoke("models:get-settings") as Promise<unknown>,
    saveSettings: (input: unknown): Promise<unknown> => ipcRenderer.invoke("models:save-settings", input) as Promise<unknown>,
    testConnection: (input: unknown): Promise<unknown> => ipcRenderer.invoke("models:test-connection", input) as Promise<unknown>,
    generatePrototype: (input: unknown, onProgress?: (progress: PrototypeGenerationProgress) => void, onInteraction?: (interaction: GenerationInteraction) => void): Promise<unknown> => generatePrototypeWithProgress(ipcRenderer, input, onProgress, onInteraction),
    editNative: (input: unknown, onProgress?: (progress: PrototypeGenerationProgress) => void, onInteraction?: (interaction: GenerationInteraction) => void): Promise<unknown> => generatePrototypeWithProgress(ipcRenderer, input, onProgress, onInteraction, "models:edit-native"),
    respondToGenerationInteraction: (id: string, response: GenerationInteractionResponse): Promise<void> => ipcRenderer.invoke("models:respond-generation-interaction", id, response) as Promise<void>,
    getAccountSettings: (): Promise<unknown> => ipcRenderer.invoke("models:get-account-settings") as Promise<unknown>,
    saveAccountSettings: (input: unknown): Promise<unknown> => ipcRenderer.invoke("models:save-account-settings", input) as Promise<unknown>,
    removeAccountSettings: (): Promise<void> => ipcRenderer.invoke("models:remove-account-settings") as Promise<void>,
  }),
  copilot: Object.freeze({
    getConnection: (): Promise<unknown> => ipcRenderer.invoke("copilot:get-connection") as Promise<unknown>,
    startAuthorization: (): Promise<void> => ipcRenderer.invoke("copilot:start-authorization") as Promise<void>,
    getModels: (): Promise<unknown> => ipcRenderer.invoke("copilot:get-models") as Promise<unknown>,
    testConnection: (input: unknown): Promise<unknown> => ipcRenderer.invoke("copilot:test-connection", input) as Promise<unknown>,
    saveConnection: (version: number, input: unknown): Promise<unknown> => ipcRenderer.invoke("copilot:save-connection", version, input) as Promise<unknown>,
    disconnect: (version: number): Promise<void> => ipcRenderer.invoke("copilot:disconnect", version) as Promise<void>,
    deactivate: (): Promise<void> => ipcRenderer.invoke("copilot:deactivate") as Promise<void>,
  }),
  accounts: Object.freeze({
    getState: (): Promise<unknown> => ipcRenderer.invoke("accounts:get-state") as Promise<unknown>,
    saveGoogleClientId: (clientId: string): Promise<unknown> => ipcRenderer.invoke("accounts:save-google-client", clientId) as Promise<unknown>,
    signInWithGoogle: (): Promise<unknown> => ipcRenderer.invoke("accounts:sign-in-google") as Promise<unknown>,
    disconnect: (): Promise<unknown> => ipcRenderer.invoke("accounts:disconnect") as Promise<unknown>,
  }),
}));
