/* eslint-disable react-refresh/only-export-components -- this entrypoint owns its route-level lazy component */
import { lazy, StrictMode, Suspense } from "react";
import { createRoot } from "react-dom/client";

import "@fontsource-variable/inter";
import { App, rendererAcceptanceWorkspaceAccess } from "./App";
import { AuthGate } from "./auth-client";
import { WorkspaceAccessGate } from "./WorkspaceAccessGate";
import { isCanvasDesktop } from "./desktop-runtime";
import "./styles.css";
import "./workspace.css";
import "./workspace-theme.css";

const root = document.getElementById("root");
const SharedLinkPage = lazy(() => import("./share-links").then((module) => ({ default: module.SharedLinkPage })));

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
    {desktop
      ? <App />
      : rendererAcceptanceAccess !== undefined
      ? <App initialWorkspaceAccess={rendererAcceptanceAccess} />
      : sharedLinkId === undefined
      ? import.meta.env.DEV
        ? <App />
        : <AuthGate anonymous={(signIn) => <App key="anonymous" onConnectGoogle={signIn} />}>{(user, signOut) => <WorkspaceAccessGate user={user} onSignOut={signOut}>{(access) => <App key={user.actorId} authUser={user} initialWorkspaceAccess={access} onSignOut={signOut} />}</WorkspaceAccessGate>}</AuthGate>
      : import.meta.env.DEV
        ? <Suspense fallback={<div className="session-loading">Opening shared view…</div>}><SharedLinkPage linkId={sharedLinkId} user={{ actorId: "development-local", email: "local@development.invalid", displayName: "Local Developer", authMethod: "development" }} onSignOut={async () => undefined} /></Suspense>
        : <AuthGate>{(user, signOut) => <Suspense fallback={<div className="session-loading">Opening shared view…</div>}><SharedLinkPage linkId={sharedLinkId} user={user} onSignOut={signOut} /></Suspense>}</AuthGate>}
  </StrictMode>,
);
