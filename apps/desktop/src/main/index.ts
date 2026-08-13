import { app, BrowserWindow, ipcMain, Menu, safeStorage, session, shell, type MenuItemConstructorOptions } from "electron";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { LocalSessionStore } from "./local-session-store.js";
import { DesktopAccountStore } from "./desktop-account-store.js";
import { DesktopGoogleOAuthService } from "./desktop-google-oauth.js";
import { DesktopModelService } from "./desktop-model-service.js";
import { ModelSettingsStore, type CredentialCipher, type ModelSettingsDraft } from "./model-settings.js";
import { isExternalUrl } from "./navigation.js";

const moduleDirectory = dirname(fileURLToPath(import.meta.url));
const developmentRenderer = join(moduleDirectory, "../../../product/dist/desktop/index.html");
const packagedRenderer = join(process.resourcesPath, "renderer/index.html");
let localSessions: LocalSessionStore | undefined;
let desktopModels: DesktopModelService | undefined;
let desktopAccounts: DesktopAccountStore | undefined;
let googleOAuth: DesktopGoogleOAuthService | undefined;
let accountMutationQueue = Promise.resolve();

function modelService(): DesktopModelService {
  if (desktopModels === undefined) throw new Error("Desktop model service is not ready.");
  return desktopModels;
}

function accountStore(): DesktopAccountStore {
  if (desktopAccounts === undefined) throw new Error("Desktop account store is not ready.");
  return desktopAccounts;
}

function googleAuth(): DesktopGoogleOAuthService {
  if (googleOAuth === undefined) throw new Error("Google sign-in is not ready.");
  return googleOAuth;
}

function serializeAccountMutation<T>(operation: () => Promise<T> | T): Promise<T> {
  const result = accountMutationQueue.catch(() => undefined).then(operation);
  accountMutationQueue = result.then(() => undefined, () => undefined);
  return result;
}

function rendererEntry(): string {
  return app.isPackaged ? packagedRenderer : developmentRenderer;
}

function sendToFocusedWindow(channel: string): void {
  (BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0])?.webContents.send(channel);
}

function installApplicationMenu(): void {
  const template: MenuItemConstructorOptions[] = [
    {
      label: "File",
      submenu: [
        { label: "New Canvas", accelerator: "CmdOrCtrl+N", click: () => sendToFocusedWindow("app:new-session") },
        { type: "separator" },
        { label: "Model Settings", accelerator: "CmdOrCtrl+,", click: () => sendToFocusedWindow("app:open-model-settings") },
        { label: "Canvas Account", click: () => sendToFocusedWindow("app:open-account") },
        { type: "separator" },
        { role: "close" },
      ],
    },
    { label: "Edit", submenu: [{ role: "undo" }, { role: "redo" }, { type: "separator" }, { role: "cut" }, { role: "copy" }, { role: "paste" }, { role: "selectAll" }] },
    { label: "View", submenu: [{ role: "resetZoom" }, { role: "zoomIn" }, { role: "zoomOut" }, { type: "separator" }, { role: "togglefullscreen" }, ...(app.isPackaged ? [] : [{ role: "toggleDevTools" as const }])] },
    { label: "Window", submenu: [{ role: "minimize" }] },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

function installNativeDownloads(): void {
  session.defaultSession.on("will-download", (_event, item) => {
    item.setSaveDialogOptions({
      title: "Save Canvas export",
      defaultPath: join(app.getPath("downloads"), item.getFilename()),
    });
  });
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
  ipcMain.handle("accounts:get-state", () => accountStore().state());
  ipcMain.handle("accounts:save-google-client", (_event, clientId: unknown) => serializeAccountMutation(() => {
    const state = accountStore().saveClientId(clientId);
    localSessions?.setActiveAccount(state.account?.actorId);
    return state;
  }));
  ipcMain.handle("accounts:sign-in-google", () => serializeAccountMutation(async () => {
    const clientId = accountStore().clientId();
    if (clientId === "") throw new Error("Configure a Google OAuth Desktop client ID first.");
    const authenticated = await googleAuth().signIn(clientId);
    const state = accountStore().saveAuthenticated(clientId, authenticated);
    localSessions?.setActiveAccount(state.account?.actorId);
    return state;
  }));
  ipcMain.handle("accounts:disconnect", () => serializeAccountMutation(() => {
    const state = accountStore().disconnect();
    localSessions?.setActiveAccount(undefined);
    return state;
  }));
  app.on("second-instance", () => {
    const window = BrowserWindow.getAllWindows()[0];
    if (window === undefined) return;
    if (window.isMinimized()) window.restore();
    window.focus();
  });
  void app.whenReady().then(() => {
    const userData = app.getPath("userData");
    localSessions = new LocalSessionStore(join(userData, "canvas.sqlite3"));
    const cipher: CredentialCipher = {
      isAvailable: () => safeStorage.isEncryptionAvailable(),
      encrypt: (value) => safeStorage.encryptString(value),
      decrypt: (value) => safeStorage.decryptString(value),
    };
    desktopModels = new DesktopModelService(new ModelSettingsStore(join(userData, "settings"), cipher));
    desktopAccounts = new DesktopAccountStore(join(userData, "account"), cipher, process.env["CANVAS_GOOGLE_CLIENT_ID"] ?? "");
    googleOAuth = new DesktopGoogleOAuthService({ openExternal: async (url) => { await shell.openExternal(url); } });
    localSessions.setActiveAccount(desktopAccounts.state().account?.actorId);
    installApplicationMenu();
    installNativeDownloads();
    createWindow();
    app.on("activate", () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow();
    });
  });
  app.on("will-quit", () => {
    localSessions?.close();
    localSessions = undefined;
    desktopModels = undefined;
    desktopAccounts = undefined;
    googleOAuth = undefined;
  });
  app.on("window-all-closed", () => {
    if (process.platform !== "darwin") app.quit();
  });
}
