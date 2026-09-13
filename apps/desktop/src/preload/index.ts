import { contextBridge, ipcRenderer } from "electron";
import { generatePrototypeWithProgress } from "./generation-ipc.js";
import type { GenerationInteraction, GenerationInteractionResponse } from "@societas/product-runtime/generation-interaction";
import type { PrototypeGenerationProgress } from "@societas/product-runtime/prototype-generation-provider";

contextBridge.exposeInMainWorld("canvasDesktop", Object.freeze({
  platform: process.platform,
  getVersion: (): Promise<string> => ipcRenderer.invoke("app:get-version") as Promise<string>,
  sessions: Object.freeze({
    list: (): Promise<unknown> => ipcRenderer.invoke("sessions:list") as Promise<unknown>,
    read: (sessionId: string): Promise<unknown> => ipcRenderer.invoke("sessions:read", sessionId) as Promise<unknown>,
    save: (input: unknown): Promise<unknown> => ipcRenderer.invoke("sessions:save", input) as Promise<unknown>,
    archive: (sessionId: string): Promise<void> => ipcRenderer.invoke("sessions:archive", sessionId) as Promise<void>,
  }),
  lifecycle: Object.freeze({
    ready: (): void => ipcRenderer.send("app:renderer-ready"),
    onBeforeClose: (handler: () => Promise<void>): (() => void) => {
      const listener = () => {
        void Promise.resolve().then(handler).catch(() => undefined).finally(() => ipcRenderer.send("app:close-ready"));
      };
      ipcRenderer.on("app:before-close", listener);
      return () => ipcRenderer.removeListener("app:before-close", listener);
    },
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
    getSettings: (): Promise<unknown> => ipcRenderer.invoke("models:get-settings") as Promise<unknown>,
    saveSettings: (input: unknown): Promise<unknown> => ipcRenderer.invoke("models:save-settings", input) as Promise<unknown>,
    testConnection: (input: unknown): Promise<unknown> => ipcRenderer.invoke("models:test-connection", input) as Promise<unknown>,
    generatePrototype: (input: unknown, onProgress?: (progress: PrototypeGenerationProgress) => void, onInteraction?: (interaction: GenerationInteraction) => void): Promise<unknown> => generatePrototypeWithProgress(ipcRenderer, input, onProgress, onInteraction),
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
