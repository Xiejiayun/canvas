import { createContext, useEffect, useLayoutEffect } from "react";

// The authenticated shell stays mounted while Activity suspends the Home
// editor for revalidation. It only needs a flag, never the draft itself.
export const HomeDraftReporter = createContext<((dirty: boolean) => void) | undefined>(undefined);

export function guardHomeSignOut(signOut: () => Promise<void>, dirty: boolean) {
  return dirty ? async () => {
    if (window.confirm("退出登录会丢弃首页尚未提交的文字和图片。确定退出吗？")) await signOut();
  } : signOut;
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
