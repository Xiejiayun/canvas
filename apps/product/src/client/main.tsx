import { StrictMode, Suspense } from "react";
import { recoverableLazy } from "./recoverable-lazy";
import { createRoot } from "react-dom/client";

import { App, rendererAcceptanceWorkspaceAccess } from "./App";
import { AuthGate } from "./auth-client";
import { ErrorBoundary } from "./ErrorBoundary";
import { WorkspaceAccessGate } from "./WorkspaceAccessGate";
import { isCanvasDesktop } from "./desktop-runtime";
import "./styles.css";

const root = document.getElementById("root");
const SharedLinkPage = recoverableLazy(() => import("./share-links").then((module) => ({ default: module.SharedLinkPage })), { title: "分享页面" });

if (!root) {
  throw new Error("Product root element was not found.");
}

const sharedPath = /^\/share\/([^/]+)$/u.exec(window.location.pathname);
const sharedLinkId = (() => {
  if (sharedPath?.[1] === undefined) return undefined;
  try { return decodeURIComponent(sharedPath[1]); } catch { return undefined; }
})();
const rendererAcceptanceAccess = rendererAcceptanceWorkspaceAccess(import.meta.env.MODE, new URL(window.location.href));
const desktop = isCanvasDesktop();

createRoot(root).render(
  <StrictMode>
    <ErrorBoundary title="Canvas">
      {desktop
        ? <App />
        : rendererAcceptanceAccess !== undefined
        ? <App initialWorkspaceAccess={rendererAcceptanceAccess} />
        : sharedLinkId === undefined
        ? import.meta.env.DEV
          ? <App />
          : <AuthGate retainWorkspaceOnDisconnect anonymous={(signIn) => <App key="anonymous" onConnectGoogle={signIn} />}>{(user, signOut) => <WorkspaceAccessGate user={user} onSignOut={signOut}>{(access) => <App key={user.actorId} authUser={user} initialWorkspaceAccess={access} onSignOut={signOut} />}</WorkspaceAccessGate>}</AuthGate>
        : import.meta.env.DEV
          ? <Suspense fallback={<div className="session-loading">Opening shared view…</div>}><SharedLinkPage linkId={sharedLinkId} user={{ actorId: "development-local", email: "local@development.invalid", displayName: "Local Developer", authMethod: "development" }} onSignOut={async () => undefined} /></Suspense>
          : <AuthGate>{(user, signOut) => <Suspense fallback={<div className="session-loading">Opening shared view…</div>}><SharedLinkPage linkId={sharedLinkId} user={user} onSignOut={signOut} /></Suspense>}</AuthGate>}
    </ErrorBoundary>
  </StrictMode>,
);

// Signal startup before DOMContentLoaded. React's first commit can happen later.
document.getElementById("startup-recovery")?.remove();
