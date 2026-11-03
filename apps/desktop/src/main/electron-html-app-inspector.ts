import { randomUUID } from "node:crypto";
import { BrowserWindow, session, type WebFrameMain } from "electron";
import type { HtmlAppInspectionProbe } from "@societas/browser-protocol";
import { inspectionSource, inspectHtmlApp, INSPECTION_FRAME_READY_SCRIPT, inspectionProbePreparation, inspectionFillScript, inspectionSelectScript } from "@societas/browser-protocol/html-app-inspection";
import type { HtmlAppInspector } from "@societas/product-runtime";

const RENDERER_VERSION = "canvas-electron-inspector@1";
const KEYS = {
  Enter: { key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, text: "\r" },
  Escape: { key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 },
  Tab: { key: "Tab", code: "Tab", windowsVirtualKeyCode: 9 },
  Space: { key: " ", code: "Space", windowsVirtualKeyCode: 32, text: " " },
  ArrowUp: { key: "ArrowUp", code: "ArrowUp", windowsVirtualKeyCode: 38 },
  ArrowDown: { key: "ArrowDown", code: "ArrowDown", windowsVirtualKeyCode: 40 },
  ArrowLeft: { key: "ArrowLeft", code: "ArrowLeft", windowsVirtualKeyCode: 37 },
  ArrowRight: { key: "ArrowRight", code: "ArrowRight", windowsVirtualKeyCode: 39 },
} as const;

/** Main-process capability only. Generated Apps receive neither preload nor an IPC bridge. */
export class ElectronHtmlAppInspector implements HtmlAppInspector {
  constructor(private readonly timeoutMs = 60_000) {}

  async inspect(raw: Parameters<HtmlAppInspector["inspect"]>[0]) {
    const bytes = Buffer.from(raw.html);
    const { input, html } = inspectionSource({ schemaVersion: 1, inspectionId: raw.inspectionId,
      htmlBase64: bytes.toString("base64"), htmlBytes: bytes.length, htmlContentHash: raw.htmlContentHash,
      viewport: raw.viewport, probes: raw.probes ?? [], maxOutputBytes: 8_000_000 });
    const signal = AbortSignal.any([AbortSignal.timeout(this.timeoutMs), ...(raw.signal === undefined ? [] : [raw.signal])]);
    signal.throwIfAborted();
    const isolated = session.fromPartition(`canvas-html-inspection-${randomUUID()}`, { cache: false });
    isolated.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
    isolated.setPermissionCheckHandler(() => false);
    isolated.webRequest.onBeforeRequest((details, callback) => callback({ cancel: !/^(?:data:|blob:|about:(?:blank|srcdoc)$)/u.test(details.url) }));
    isolated.on("will-download", (event, item) => { event.preventDefault(); item.cancel(); });
    const window = new BrowserWindow({ show: false, width: input.viewport.width, height: input.viewport.height, useContentSize: true,
      frame: false, skipTaskbar: true, focusable: false, backgroundColor: "#ffffff",
      webPreferences: { session: isolated, sandbox: true, contextIsolation: true, nodeIntegration: false, webSecurity: true,
        webviewTag: false, backgroundThrottling: false, spellcheck: false } });
    const contents = window.webContents, errors: string[] = [];
    const abort = () => { if (!window.isDestroyed()) window.destroy(); };
    signal.addEventListener("abort", abort, { once: true });
    try {
      signal.throwIfAborted();
      contents.setWindowOpenHandler(() => ({ action: "deny" }));
      contents.on("will-navigate", event => event.preventDefault());
      contents.on("will-attach-webview", event => event.preventDefault());
      contents.on("console-message", details => { if (details.level === "error" && errors.length < 20) errors.push(details.message.slice(0, 900)); });
      contents.setZoomFactor(1);
      await window.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`);
      contents.debugger.attach("1.3");
      await contents.debugger.sendCommand("Emulation.setDeviceMetricsOverride", { ...input.viewport, deviceScaleFactor: 1, mobile: false });
      await contents.debugger.sendCommand("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: "light" }, { name: "prefers-reduced-motion", value: "reduce" }] });
      const appFrame = async (): Promise<WebFrameMain> => {
        signal.throwIfAborted();
        await contents.mainFrame.executeJavaScript(INSPECTION_FRAME_READY_SCRIPT);
        const frames = contents.mainFrame.frames.filter(frame => !frame.detached && !frame.isDestroyed());
        if (frames.length !== 1) throw new Error("Desktop inspection requires the actual opaque App frame.");
        const runtimeError = await contents.mainFrame.executeJavaScript("document.getElementById('canvas-html-app').dataset.canvasHtmlError");
        if (typeof runtimeError === "string" && runtimeError && !errors.includes(runtimeError) && errors.length < 20) errors.push(runtimeError);
        return frames[0]!;
      };
      const probe = async (action: HtmlAppInspectionProbe) => {
        const frame = await appFrame();
        const point = await frame.executeJavaScript(inspectionProbePreparation(action)) as { x: number; y: number };
        if (action.type === "fill") { await frame.executeJavaScript(inspectionFillScript(action)); return; }
        if (action.type === "select") { await frame.executeJavaScript(inspectionSelectScript(action)); return; }
        // CDP input acts on this hidden renderer; sendInputEvent would require OS focus.
        if (action.type === "click") {
          await contents.debugger.sendCommand("Input.dispatchMouseEvent", { type: "mousePressed", ...point, button: "left", clickCount: 1 });
          await contents.debugger.sendCommand("Input.dispatchMouseEvent", { type: "mouseReleased", ...point, button: "left", clickCount: 1 });
        } else {
          const key = KEYS[action.key];
          await contents.debugger.sendCommand("Input.dispatchKeyEvent", { type: "keyDown", ...key });
          await contents.debugger.sendCommand("Input.dispatchKeyEvent", { type: "keyUp", ...key });
        }
      };
      return await inspectHtmlApp(input, RENDERER_VERSION, {
        evaluate: async <T>(expression: string) => (await appFrame()).executeJavaScript(expression) as Promise<T>,
        probe,
        screenshot: async () => {
          signal.throwIfAborted();
          const image = await contents.capturePage({ x: 0, y: 0, ...input.viewport }, { stayHidden: true, stayAwake: true });
          // Native captures carry OS display-scale representations; inspection
          // evidence is normalized to one PNG pixel per reviewed CSS pixel.
          return image.resize({ ...input.viewport, quality: "best" }).toPNG({ scaleFactor: 1 });
        },
        runtimeErrors: () => errors,
      });
    } catch (error) {
      if (signal.aborted) throw signal.reason;
      throw error;
    } finally {
      signal.removeEventListener("abort", abort);
      if (!window.isDestroyed()) window.destroy();
      await isolated.closeAllConnections();
      await isolated.clearStorageData();
    }
  }
}
