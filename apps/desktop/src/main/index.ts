import { app, BrowserWindow, ipcMain, shell } from "electron";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { LocalSessionStore } from "./local-session-store.js";
import { isExternalUrl } from "./navigation.js";

const moduleDirectory = dirname(fileURLToPath(import.meta.url));
const developmentRenderer = join(moduleDirectory, "../../../product/dist/desktop/index.html");
const packagedRenderer = join(process.resourcesPath, "renderer/index.html");
let localSessions: LocalSessionStore | undefined;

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
  app.on("second-instance", () => {
    const window = BrowserWindow.getAllWindows()[0];
    if (window === undefined) return;
    if (window.isMinimized()) window.restore();
    window.focus();
  });
  void app.whenReady().then(() => {
    localSessions = new LocalSessionStore(join(app.getPath("userData"), "canvas.sqlite3"));
    createWindow();
    app.on("activate", () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow();
    });
  });
  app.on("will-quit", () => {
    localSessions?.close();
    localSessions = undefined;
  });
  app.on("window-all-closed", () => {
    if (process.platform !== "darwin") app.quit();
  });
}
