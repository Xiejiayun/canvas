import { contextBridge, ipcRenderer } from "electron";

contextBridge.exposeInMainWorld("canvasDesktop", Object.freeze({
  platform: process.platform,
  getVersion: (): Promise<string> => ipcRenderer.invoke("app:get-version") as Promise<string>,
}));
