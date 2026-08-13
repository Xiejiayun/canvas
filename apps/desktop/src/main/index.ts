import { app, BrowserWindow, ipcMain, safeStorage, shell } from "electron";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { LocalSessionStore } from "./local-session-store.js";
import { DesktopModelService } from "./desktop-model-service.js";
import { ModelSettingsStore, type ModelSettingsDraft } from "./model-settings.js";
import { isExternalUrl } from "./navigation.js";

const moduleDirectory = dirname(fileURLToPath(import.meta.url));
const developmentRenderer = join(moduleDirectory, "../../../product/dist/desktop/index.html");
const packagedRenderer = join(process.resourcesPath, "renderer/index.html");
let localSessions: LocalSessionStore | undefined;
let desktopModels: DesktopModelService | undefined;

function modelService(): DesktopModelService {
  if (desktopModels === undefined) throw new Error("Desktop model service is not ready.");
  return desktopModels;
}

function rendererEntry(): string {
  return app.isPackaged ? packagedRenderer : developmentRenderer;
}

function createWindow(): BrowserWindow {
  const window = new BrowserWindow({
    width: 1440,
    height: 920,
    minWidth: 1040,
    minHeight: 680,
    show: false,
    backgroundColor: "#f7f8fa",
    autoHideMenuBar: true,
    title: "Canvas",
    webPreferences: {
      contextIsolation: true,
      devTools: !app.isPackaged,
      nodeIntegration: false,
      preload: join(moduleDirectory, "../preload/index.cjs"),
      sandbox: true,
      spellcheck: true,
      webSecurity: true,
    },
  });

  window.webContents.setWindowOpenHandler(({ url }) => {
    if (isExternalUrl(url)) void shell.openExternal(url);
    return { action: "deny" };
  });
  window.webContents.on("will-navigate", (event, url) => {
    if (url === window.webContents.getURL()) return;
    event.preventDefault();
    if (isExternalUrl(url)) void shell.openExternal(url);
  });
  window.webContents.on("will-attach-webview", (event) => event.preventDefault());
  let closeApproved = false;
  let closeFallback: NodeJS.Timeout | undefined;
  const closeReady = (event: Electron.IpcMainEvent) => {
    if (event.sender !== window.webContents) return;
    closeApproved = true;
    if (closeFallback !== undefined) clearTimeout(closeFallback);
    window.close();
  };
  ipcMain.on("app:close-ready", closeReady);
  window.on("close", (event) => {
    if (closeApproved || window.webContents.isDestroyed()) return;
    event.preventDefault();
    window.webContents.send("app:before-close");
    closeFallback ??= setTimeout(() => {
      closeApproved = true;
      window.close();
    }, 4_000);
  });
  window.on("closed", () => {
    ipcMain.removeListener("app:close-ready", closeReady);
    if (closeFallback !== undefined) clearTimeout(closeFallback);
  });
  window.once("ready-to-show", () => window.show());
  void window.loadFile(rendererEntry());
  return window;
}

const ownsInstance = app.requestSingleInstanceLock();
if (!ownsInstance) {
  app.quit();
} else {
  ipcMain.handle("app:get-version", () => app.getVersion());
  ipcMain.handle("sessions:list", () => localSessions?.list() ?? []);
  ipcMain.handle("sessions:read", (_event, sessionId: unknown) => {
    if (typeof sessionId !== "string") throw new Error("Session id must be a string.");
    return localSessions?.read(sessionId);
  });
  ipcMain.handle("sessions:save", (_event, input: unknown) => {
    if (typeof input !== "object" || input === null || Array.isArray(input)) {
      throw new Error("Save session input must be an object.");
    }
    return localSessions?.save(input as Parameters<LocalSessionStore["save"]>[0]);
  });
  ipcMain.handle("sessions:archive", (_event, sessionId: unknown) => {
    if (typeof sessionId !== "string") throw new Error("Session id must be a string.");
    localSessions?.archive(sessionId);
  });
  ipcMain.handle("models:get-settings", () => modelService().getSettings());
  ipcMain.handle("models:save-settings", (_event, input: unknown) => modelService().saveSettings(input as ModelSettingsDraft));
  ipcMain.handle("models:test-connection", (_event, input: unknown) => modelService().testConnection(input));
  ipcMain.handle("models:generate-prototype", (_event, input: unknown) => modelService().generatePrototype(input));
  app.on("second-instance", () => {
    const window = BrowserWindow.getAllWindows()[0];
    if (window === undefined) return;
    if (window.isMinimized()) window.restore();
    window.focus();
  });
  void app.whenReady().then(() => {
    const userData = app.getPath("userData");
    localSessions = new LocalSessionStore(join(userData, "canvas.sqlite3"));
    desktopModels = new DesktopModelService(new ModelSettingsStore(join(userData, "settings"), {
      isAvailable: () => safeStorage.isEncryptionAvailable(),
      encrypt: (value) => safeStorage.encryptString(value),
      decrypt: (value) => safeStorage.decryptString(value),
    }));
    createWindow();
    app.on("activate", () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow();
    });
  });
  app.on("will-quit", () => {
    localSessions?.close();
    localSessions = undefined;
    desktopModels = undefined;
  });
  app.on("window-all-closed", () => {
    if (process.platform !== "darwin") app.quit();
  });
}
