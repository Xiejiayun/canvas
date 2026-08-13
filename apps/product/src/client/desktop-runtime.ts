import type { WorkspaceSnapshot } from "./model";

export interface DesktopSessionSummary {
  sessionId: string;
  projectId: string;
  title: string;
  updatedAt: string;
  prototypeCount: number;
  conversationCount: number;
  localRevision: number;
}

export interface DesktopSessionRecord extends DesktopSessionSummary {
  snapshot: WorkspaceSnapshot;
}

export interface CanvasDesktopBridge {
  readonly platform: "win32" | "darwin" | "linux";
  getVersion(): Promise<string>;
  readonly sessions: {
    list(): Promise<DesktopSessionSummary[]>;
    read(sessionId: string): Promise<DesktopSessionRecord | undefined>;
    save(input: { sessionId: string; snapshot: WorkspaceSnapshot }): Promise<DesktopSessionSummary>;
    archive(sessionId: string): Promise<void>;
  };
  readonly lifecycle: {
    onBeforeClose(handler: () => Promise<void>): () => void;
  };
}

declare global {
  interface Window {
    canvasDesktop?: CanvasDesktopBridge;
  }
}

export function isCanvasDesktop(): boolean {
  return typeof window !== "undefined" && window.canvasDesktop !== undefined;
}
