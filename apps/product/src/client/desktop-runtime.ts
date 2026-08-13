export interface CanvasDesktopBridge {
  readonly platform: "win32" | "darwin" | "linux";
  getVersion(): Promise<string>;
}

declare global {
  interface Window {
    canvasDesktop?: CanvasDesktopBridge;
  }
}

export function isCanvasDesktop(): boolean {
  return typeof window !== "undefined" && window.canvasDesktop !== undefined;
}
