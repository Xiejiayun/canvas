import { contextBridge, ipcRenderer } from "electron";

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
    generatePrototype: (input: unknown): Promise<unknown> => ipcRenderer.invoke("models:generate-prototype", input) as Promise<unknown>,
    getAccountSettings: (): Promise<unknown> => ipcRenderer.invoke("models:get-account-settings") as Promise<unknown>,
    saveAccountSettings: (input: unknown): Promise<unknown> => ipcRenderer.invoke("models:save-account-settings", input) as Promise<unknown>,
    removeAccountSettings: (): Promise<void> => ipcRenderer.invoke("models:remove-account-settings") as Promise<void>,
  }),
  accounts: Object.freeze({
    getState: (): Promise<unknown> => ipcRenderer.invoke("accounts:get-state") as Promise<unknown>,
    saveGoogleClientId: (clientId: string): Promise<unknown> => ipcRenderer.invoke("accounts:save-google-client", clientId) as Promise<unknown>,
    signInWithGoogle: (): Promise<unknown> => ipcRenderer.invoke("accounts:sign-in-google") as Promise<unknown>,
    disconnect: (): Promise<unknown> => ipcRenderer.invoke("accounts:disconnect") as Promise<unknown>,
  }),
}));
