import { app, BrowserWindow, dialog, ipcMain, Menu, safeStorage, session, shell } from "electron";
import { randomUUID } from "node:crypto";
import { dirname, join } from "node:path";
import { setImmediate } from "node:timers";
import { fileURLToPath, pathToFileURL } from "node:url";

import { LocalSessionStore } from "./local-session-store.js";
import { DesktopGenerationController } from "./desktop-generation-controller.js";
import { artifactIpcInput, assertArtifactIpcSender } from "./artifact-ipc.js";
import type { LocalArtifactResources } from "./local-artifact-resources.js";
import type { LocalNativeArtifacts } from "./local-native-artifacts.js";
import { createNodePosterFontValidator } from "@societas/poster-core/node";
import { DesktopAccountStore } from "./desktop-account-store.js";
import { DesktopGoogleOAuthService } from "./desktop-google-oauth.js";
import { DesktopModelService } from "./desktop-model-service.js";
import { ElectronHtmlAppInspector } from "./electron-html-app-inspector.js";
import { applicationMenuTemplate } from "./application-menu.js";
import { ModelSettingsStore, type CredentialCipher, type ModelSettingsDraft } from "./model-settings.js";
import { isExternalUrl, shouldCancelGenerationNavigation } from "./navigation.js";
import { AccountModelClient } from "./account-model-client.js";
import { DesktopCopilotService } from "./desktop-copilot-service.js";
import type { GitHubCopilotDraft } from "../../../product/src/client/github-copilot-client.js";

declare const CANVAS_GOOGLE_CLIENT_ID: string;
declare const CANVAS_ACCOUNT_ORIGIN: string;

const moduleDirectory = dirname(fileURLToPath(import.meta.url));
const applicationIcon = join(moduleDirectory, "../../assets", process.platform === "win32" ? "icon.ico" : "icon.png");
const developmentRenderer = join(moduleDirectory, "../../../product/dist/desktop/index.html");
const packagedRenderer = join(process.resourcesPath, "renderer/index.html");
let localSessions: LocalSessionStore | undefined;
let desktopModels: DesktopModelService | undefined;
let desktopGenerations: DesktopGenerationController | undefined;
let desktopCopilot: DesktopCopilotService | undefined;
let desktopAccounts: DesktopAccountStore | undefined;
let googleOAuth: DesktopGoogleOAuthService | undefined;
let accountMutationQueue = Promise.resolve();
let quitRequested = false;

interface ApplicationWindowState {
  rendererReady: boolean;
  pendingChannels: string[];
}

const applicationWindows = new Map<number, ApplicationWindowState>();
const generationInteractionOwners = new Map<string, { senderId: number; frameId: string; service: DesktopModelService }>();

function modelService(): DesktopModelService {
  if (desktopModels === undefined) throw new Error("Desktop model service is not ready.");
  return desktopModels;
}

function generationController(): DesktopGenerationController {
  if (desktopGenerations === undefined) throw new Error("Desktop generation recovery is not ready.");
  return desktopGenerations;
}

function accountStore(): DesktopAccountStore {
  if (desktopAccounts === undefined) throw new Error("Desktop account store is not ready.");
  return desktopAccounts;
}

function copilotService(): DesktopCopilotService {
  if (desktopCopilot === undefined) throw new Error("Canvas account server is not configured.");
  return desktopCopilot;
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

function artifactStorage(event: Electron.IpcMainInvokeEvent): LocalArtifactResources {
  assertArtifactIpcSender({ knownSender: applicationWindows.has(event.sender.id), mainFrame: event.senderFrame === event.sender.mainFrame, url: event.senderFrame?.url ?? "" }, pathToFileURL(rendererEntry()).href);
  if (!localSessions) throw new Error("Local artifact storage is not ready.");
  return localSessions.artifacts;
}

function focusWindow(window: BrowserWindow): void {
  if (window.isDestroyed()) return;
  const focus = () => {
    if (window.isDestroyed()) return;
    if (window.isMinimized()) window.restore();
    window.show();
    if (process.platform === "darwin") app.focus({ steal: true });
    window.focus();
  };
  if (!window.isVisible() && window.webContents.isLoadingMainFrame()) window.once("ready-to-show", focus);
  else focus();
}

function ensureWindow(): BrowserWindow {
  const windows = BrowserWindow.getAllWindows().filter(window => applicationWindows.has(window.webContents.id));
  return windows.find(window => window.isFocused()) ?? windows[0] ?? createWindow();
}

function sendToApplication(channel: string): void {
  const send = () => {
    const window = ensureWindow();
    const state = applicationWindows.get(window.webContents.id);
    if (state === undefined) return;
    if (state.rendererReady) window.webContents.send(channel);
    else state.pendingChannels.push(channel);
    focusWindow(window);
  };
  if (app.isReady()) send();
  else void app.whenReady().then(send);
}

function focusOrCreateWindow(): void {
  const focus = () => focusWindow(ensureWindow());
  if (app.isReady()) focus();
  else void app.whenReady().then(focus);
}

function installApplicationMenu(): void {
  const template = applicationMenuTemplate({
    platform: process.platform,
    applicationName: app.name,
    development: !app.isPackaged,
    actions: {
      newSession: () => sendToApplication("app:new-session"),
      openModelSettings: () => sendToApplication("app:open-model-settings"),
      openAccount: () => sendToApplication("app:open-account"),
    },
  });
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
    backgroundColor: "#ffffff",
    autoHideMenuBar: true,
    title: "Canvas",
    icon: applicationIcon,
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
  const webContentsId = window.webContents.id;
  const state: ApplicationWindowState = { rendererReady: false, pendingChannels: [] };
  applicationWindows.set(webContentsId, state);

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
  // Subframes and same-document navigation can start loading after the app is ready.
  // Resetting readiness for those would bypass the draft-flush close handshake.
  window.webContents.on("did-start-navigation", (details) => {
    if (details.isMainFrame && !details.isSameDocument) state.rendererReady = false;
  });
  let closeApproved = false;
  let closeFallback: NodeJS.Timeout | undefined;
  let closeRequestId: string | undefined;
  const completeClose = () => {
    if (closeApproved) return;
    closeApproved = true;
    if (closeFallback !== undefined) {
      clearTimeout(closeFallback);
      closeFallback = undefined;
    }
    setImmediate(() => {
      if (quitRequested) app.quit();
      else if (!window.isDestroyed()) window.close();
    });
  };
  const cancelClose = (message?: string) => {
    if (closeFallback !== undefined) clearTimeout(closeFallback);
    closeFallback = undefined; closeRequestId = undefined; quitRequested = false;
    if (message !== undefined && !window.isDestroyed()) void dialog.showMessageBox(window, { type: "error", title: "Canvas could not save before closing", message: "The window remains open so your edits can be recovered.", detail: message, buttons: ["Keep editing"] });
  };
  const closeReady = (event: Electron.IpcMainEvent, requestId: unknown, action: unknown) => {
    if (event.sender !== window.webContents || event.senderFrame !== window.webContents.mainFrame || requestId !== closeRequestId || closeRequestId === undefined || closeFallback === undefined) return;
    if (action !== "confirm-discard") { completeClose(); return; }
    // The save timeout does not apply to a user's decision. Keep the request
    // active so another Close or Quit cannot start a second confirmation.
    clearTimeout(closeFallback);
    closeFallback = undefined;
    void dialog.showMessageBox(window, {
      type: "warning", title: "Canvas", message: "Discard unsaved changes?",
      detail: "Closing this window will discard unsent text, images and references.",
      buttons: ["Keep editing", "Discard and close"], defaultId: 0, cancelId: 0, noLink: true,
    }).then(({ response }) => {
      if (window.isDestroyed() || closeRequestId !== requestId) return;
      if (response === 1) completeClose();
      else cancelClose();
    }, () => cancelClose("Canvas could not confirm whether to discard your unsaved changes."));
  };
  const closeFailed = (event: Electron.IpcMainEvent, requestId: unknown, message: unknown) => {
    if (event.sender !== window.webContents || event.senderFrame !== window.webContents.mainFrame || requestId !== closeRequestId || closeRequestId === undefined) return;
    cancelClose(typeof message === "string" ? message.slice(0, 2000) : "A local draft could not be saved.");
  };
  ipcMain.on("app:close-ready", closeReady);
  ipcMain.on("app:close-failed", closeFailed);
  window.on("close", (event) => {
    if (closeApproved || window.webContents.isDestroyed() || !state.rendererReady) return;
    event.preventDefault();
    if (closeRequestId !== undefined) return;
    closeRequestId = randomUUID();
    window.webContents.send("app:before-close", closeRequestId);
    closeFallback = setTimeout(() => cancelClose("Saving has not completed. Retry after the editor finishes, or export the draft before closing."), 30_000);
  });
  window.on("closed", () => {
    applicationWindows.delete(webContentsId);
    ipcMain.removeListener("app:close-ready", closeReady);
    ipcMain.removeListener("app:close-failed", closeFailed);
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
  ipcMain.on("app:renderer-ready", (event) => {
    const state = applicationWindows.get(event.sender.id);
    if (state === undefined || state.rendererReady) return;
    state.rendererReady = true;
    for (const channel of state.pendingChannels.splice(0)) event.sender.send(channel);
  });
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
  ipcMain.handle("sessions:save-changes", (event, input: unknown) => {
    artifactStorage(event);
    if (typeof input !== "object" || input === null || Array.isArray(input)) throw new Error("Save changes input must be an object.");
    return localSessions!.saveChanges(input as Parameters<LocalSessionStore["saveChanges"]>[0]);
  });
  ipcMain.handle("sessions:archive", (_event, sessionId: unknown) => {
    if (typeof sessionId !== "string") throw new Error("Session id must be a string.");
    localSessions?.archive(sessionId);
  });
  ipcMain.handle("artifacts:stage-resource", (event, input: unknown) => artifactStorage(event).stageResource(artifactIpcInput<Parameters<LocalArtifactResources["stageResource"]>[0]>(input)));
  ipcMain.handle("artifacts:read-resource", (event, input: unknown) => artifactStorage(event).readResource(artifactIpcInput<Parameters<LocalArtifactResources["readResource"]>[0]>(input)));
  ipcMain.handle("artifacts:open-draft", (event, input: unknown) => artifactStorage(event).openDraft(artifactIpcInput<Parameters<LocalArtifactResources["openDraft"]>[0]>(input)));
  ipcMain.handle("artifacts:write-draft", (event, input: unknown) => artifactStorage(event).writeDraft(artifactIpcInput<Parameters<LocalArtifactResources["writeDraft"]>[0]>(input)));
  ipcMain.handle("artifacts:clear-draft", (event, input: unknown) => artifactStorage(event).clearDraft(artifactIpcInput<Parameters<LocalArtifactResources["clearDraft"]>[0]>(input)));
  ipcMain.handle("artifacts:mutate", (event, input: unknown) => { artifactStorage(event); return localSessions!.nativeArtifacts.mutate(artifactIpcInput<Parameters<LocalNativeArtifacts["mutate"]>[0]>(input)); });
  ipcMain.handle("artifacts:list", (event, input: unknown) => { artifactStorage(event); return localSessions!.nativeArtifacts.list(artifactIpcInput<Parameters<LocalNativeArtifacts["list"]>[0]>(input)); });
  ipcMain.handle("artifacts:list-revisions", (event, input: unknown) => { artifactStorage(event); return localSessions!.nativeArtifacts.listRevisions(artifactIpcInput<Parameters<LocalNativeArtifacts["listRevisions"]>[0]>(input)); });
  ipcMain.handle("artifacts:get-revision", (event, input: unknown) => { artifactStorage(event); return localSessions!.nativeArtifacts.getRevision(artifactIpcInput<Parameters<LocalNativeArtifacts["getRevision"]>[0]>(input)); });
  ipcMain.handle("artifacts:get-user-review", (event, input: unknown) => { artifactStorage(event); return localSessions!.nativeUserReviews.get(input); });
  ipcMain.handle("artifacts:submit-user-review", (event, input: unknown) => { artifactStorage(event); return localSessions!.nativeUserReviews.submit(input); });
  ipcMain.handle("models:get-settings", () => modelService().getSettings());
  ipcMain.handle("models:save-settings", (_event, input: unknown) => modelService().saveSettings(input as ModelSettingsDraft));
  ipcMain.handle("models:test-connection", (_event, input: unknown) => modelService().testConnection(input));
  ipcMain.handle("models:prepare-generation", (event, input: unknown) => { artifactStorage(event); return generationController().prepare(input); });
  ipcMain.handle("models:list-generations", (event, input: unknown) => { artifactStorage(event); return generationController().list(input); });
  ipcMain.handle("models:read-generation", (event, input: unknown) => { artifactStorage(event); return generationController().read(input); });
  ipcMain.handle("models:deliver-generation", (event, input: unknown) => { artifactStorage(event); return generationController().deliver(input); });
  ipcMain.handle("models:prepare-new-generation", (event, input: unknown) => { artifactStorage(event); return generationController().prepareNewAttempt(input); });
  const generateWithWindow = async (event: Electron.IpcMainInvokeEvent, input: unknown, requestId?: unknown, supportsInteraction?: unknown, mode: "generate" | "resume" | "edit-native" = "generate") => {
    // Generation may stage immutable native resources, so it shares the trusted
    // application-frame boundary used by the local artifact IPC methods.
    artifactStorage(event);
    if (requestId !== undefined && (typeof requestId !== "string" || requestId.length > 100)) throw new Error("Generation request id is invalid.");
    const controller = new AbortController();
    const interactionIds = new Set<string>();
    const service = modelService();
    const frameId = `${event.senderFrame?.processId}:${event.senderFrame?.routingId}`;
    const cancel = () => controller.abort(new Error("Canvas generation window closed or navigated."));
    const navigate = (details: { isMainFrame: boolean; isSameDocument: boolean }) => { if (shouldCancelGenerationNavigation(details)) cancel(); };
    event.sender.once("destroyed", cancel);
    event.sender.on("did-start-navigation", navigate);
    try {
      const onProgress: NonNullable<Parameters<DesktopModelService["generatePrototype"]>[1]> = (progress) => {
        if (requestId !== undefined && !controller.signal.aborted && !event.sender.isDestroyed()) event.senderFrame?.send("models:generation-progress", { requestId, progress });
      };
      const onInteraction: Parameters<DesktopModelService["generatePrototype"]>[3] = supportsInteraction !== true ? undefined : (interaction) => {
        if (requestId === undefined || controller.signal.aborted || event.sender.isDestroyed() || !event.senderFrame) throw new Error("The generation window cannot receive user input.");
        interactionIds.add(interaction.id);
        generationInteractionOwners.set(interaction.id, { senderId: event.sender.id, frameId, service });
        event.senderFrame?.send("models:generation-interaction", { requestId, interaction });
      };
      return mode === "resume"
        ? await generationController().resume(input, { onProgress, signal: controller.signal, ...(onInteraction === undefined ? {} : { onInteraction }) })
        : mode === "edit-native"
          ? await service.editNativePrototype(input, onProgress, controller.signal, onInteraction)
          : await service.generatePrototype(input, onProgress, controller.signal, onInteraction);
    } finally {
      for (const id of interactionIds) generationInteractionOwners.delete(id);
      event.sender.removeListener("destroyed", cancel);
      event.sender.removeListener("did-start-navigation", navigate);
    }
  };
  ipcMain.handle("models:generate-prototype", (event, input: unknown, requestId?: unknown, supportsInteraction?: unknown) => generateWithWindow(event, input, requestId, supportsInteraction, "generate"));
  ipcMain.handle("models:resume-generation", (event, input: unknown, requestId?: unknown, supportsInteraction?: unknown) => generateWithWindow(event, input, requestId, supportsInteraction, "resume"));
  ipcMain.handle("models:edit-native", (event, input: unknown, requestId?: unknown, supportsInteraction?: unknown) => generateWithWindow(event, input, requestId, supportsInteraction, "edit-native"));
  ipcMain.handle("models:respond-generation-interaction", async (event, id: unknown, response: unknown) => {
    const pending = typeof id === "string" ? generationInteractionOwners.get(id) : undefined;
    if (pending === undefined || pending.senderId !== event.sender.id || pending.frameId !== `${event.senderFrame?.processId}:${event.senderFrame?.routingId}`) throw new Error("This generation request does not belong to this window.");
    await pending.service.respondToGenerationInteraction(id as string, response as Parameters<DesktopModelService["respondToGenerationInteraction"]>[1]);
    generationInteractionOwners.delete(id as string);
  });
  ipcMain.handle("models:get-account-settings", () => modelService().getAccountSettings());
  ipcMain.handle("models:save-account-settings", (_event, input: unknown) => modelService().saveAccountSettings(input as ModelSettingsDraft));
  ipcMain.handle("models:remove-account-settings", () => modelService().removeAccountSettings());
  ipcMain.handle("copilot:get-connection", () => copilotService().getConnection());
  ipcMain.handle("copilot:start-authorization", () => copilotService().startAuthorization());
  ipcMain.handle("copilot:get-models", () => copilotService().getModels());
  ipcMain.handle("copilot:test-connection", (_event, input: GitHubCopilotDraft) => copilotService().testConnection(input));
  ipcMain.handle("copilot:save-connection", (_event, version: number, input: GitHubCopilotDraft) => copilotService().saveConnection(version, input));
  ipcMain.handle("copilot:disconnect", (_event, version: number) => copilotService().disconnect(version));
  ipcMain.handle("copilot:deactivate", () => copilotService().deactivate());
  ipcMain.handle("accounts:get-state", () => accountStore().state());
  ipcMain.handle("accounts:save-google-client", (_event, clientId: unknown) => serializeAccountMutation(() => {
    const state = accountStore().saveClientId(clientId);
    localSessions?.setActiveAccount(state.account?.actorId);
    return state;
  }));
  ipcMain.handle("accounts:sign-in-google", (event) => {
    const initiatingWindow = BrowserWindow.fromWebContents(event.sender) ?? undefined;
    return serializeAccountMutation(async () => {
      try {
        const clientId = accountStore().clientId();
        if (clientId === "") throw new Error("Configure a Google OAuth Desktop client ID first.");
        const authenticated = await googleAuth().signIn(clientId);
        const state = accountStore().saveAuthenticated(clientId, authenticated);
        localSessions?.setActiveAccount(state.account?.actorId);
        return state;
      } finally {
        if (!quitRequested && initiatingWindow !== undefined && !initiatingWindow.isDestroyed()) focusWindow(initiatingWindow);
      }
    });
  });
  ipcMain.handle("accounts:disconnect", () => serializeAccountMutation(() => {
    const state = accountStore().disconnect();
    localSessions?.setActiveAccount(undefined);
    return state;
  }));
  app.on("second-instance", () => {
    focusOrCreateWindow();
  });
  app.on("before-quit", () => { quitRequested = true; });
  void app.whenReady().then(() => {
    app.setAboutPanelOptions({
      applicationName: "Canvas",
      applicationVersion: app.getVersion(),
      copyright: "Copyright © 2026 Societas",
    });
    if (process.platform === "darwin" && !app.isPackaged && app.dock !== undefined) {
      app.dock.setIcon(applicationIcon);
    }
    const userData = app.getPath("userData");
    localSessions = new LocalSessionStore(join(userData, "canvas.sqlite3"), undefined, {
      validateFontSources: createNodePosterFontValidator({ runtimeDirectory: join(moduleDirectory, "poster-text-runtime") }),
    });
    const cipher: CredentialCipher = {
      isAvailable: () => safeStorage.isEncryptionAvailable(),
      encrypt: (value) => safeStorage.encryptString(value),
      decrypt: (value) => safeStorage.decryptString(value),
    };
    desktopAccounts = new DesktopAccountStore(join(userData, "account"), cipher, CANVAS_GOOGLE_CLIENT_ID);
    googleOAuth = new DesktopGoogleOAuthService({ openExternal: async (url) => { await shell.openExternal(url); } });
    const accountAccessToken = async () => {
      const credentials = accountStore().credentials();
      if (credentials === undefined) throw new Error("Sign in again to use account model settings.");
      if (Date.parse(credentials.accessTokenExpiresAt) > Date.now() + 60_000) return credentials.accessToken;
      if (credentials.refreshToken === undefined) throw new Error("Google session expired. Sign in again.");
      const refreshed = await googleAuth().refreshAccessToken(accountStore().clientId(), credentials.refreshToken);
      const current = accountStore().credentials();
      if (current?.account.actorId !== credentials.account.actorId || current?.refreshToken !== credentials.refreshToken) {
        throw new Error("Canvas account changed. Retry with the current account.");
      }
      accountStore().updateAccessToken(refreshed.accessToken, refreshed.accessTokenExpiresAt);
      return refreshed.accessToken;
    };
    const accountModels = CANVAS_ACCOUNT_ORIGIN === "" ? undefined : new AccountModelClient(
      CANVAS_ACCOUNT_ORIGIN, accountAccessToken, fetch, () => accountStore().state().account?.actorId,
    );
    const modelSettings = new ModelSettingsStore(join(userData, "settings"), cipher);
    desktopCopilot = CANVAS_ACCOUNT_ORIGIN === "" ? undefined : new DesktopCopilotService(
      CANVAS_ACCOUNT_ORIGIN, accountAccessToken, modelSettings, async (url) => { await shell.openExternal(url); },
      fetch, () => accountStore().state().account?.actorId,
    );
    desktopModels = new DesktopModelService(modelSettings, fetch, accountModels, desktopCopilot, new ElectronHtmlAppInspector(), localSessions);
    localSessions.setActiveAccount(desktopAccounts.state().account?.actorId);
    desktopGenerations = new DesktopGenerationController(localSessions, desktopModels, () => accountStore().state().account?.actorId);
    installApplicationMenu();
    installNativeDownloads();
    createWindow();
    app.on("activate", () => {
      if (applicationWindows.size === 0) createWindow();
    });
  });
  app.on("will-quit", () => {
    localSessions?.close();
    localSessions = undefined;
    desktopModels = undefined;
    desktopGenerations = undefined;
    desktopCopilot = undefined;
    desktopAccounts = undefined;
    googleOAuth = undefined;
  });
  app.on("window-all-closed", () => {
    if (process.platform !== "darwin") app.quit();
  });
}
