import { createContext, useEffect, useLayoutEffect } from "react";

// The authenticated shell outlives both Activity boundaries. Keep only
// dirty flags here so a paused editor never needs to expose its contents.
export const SessionDraftReporter = createContext<{
  home(dirty: boolean): void;
  workspace(dirty: boolean): void;
} | undefined>(undefined);

export type SessionSignOut = (from?: "access-screen") => Promise<void>;

export function guardSessionSignOut(signOut: () => Promise<void>, homeDirty: boolean, workspaceDirty = false): SessionSignOut {
  if (!homeDirty && !workspaceDirty) return signOut;
  return async from => {
    // Active workspaces already run their own editor-specific leave check.
    const warning = from === "access-screen" && workspaceDirty
      ? "退出登录会丢弃未保存的工作区修改和未提交的输入。确定退出吗？"
      : homeDirty ? "退出登录会丢弃首页尚未提交的文字和图片。确定退出吗？" : undefined;
    if (warning === undefined || window.confirm(warning)) await signOut();
  };
}

export function useWorkspaceDraftGuard(atRisk: boolean, onDirtyChange?: (dirty: boolean) => void) {
  useLayoutEffect(() => { onDirtyChange?.(atRisk); }, [atRisk, onDirtyChange]);
  useEffect(() => {
    if (!atRisk) return;
    // Electron closes through the main process after all draft saves settle.
    // A second Chromium beforeunload prompt can strand an approved window.
    if (window.canvasDesktop !== undefined) {
      return window.canvasDesktop.lifecycle.onBeforeClose(async () => "confirm-discard" as const);
    }
    const warn = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = ""; };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [atRisk]);
}
