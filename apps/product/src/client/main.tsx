import { StrictMode } from "react";
import { createRoot } from "react-dom/client";

import "@fontsource-variable/inter";
import { App } from "./App";
import { AuthGate } from "./auth-client";
import { WorkspaceAccessGate } from "./WorkspaceAccessGate";
import "./styles.css";

const root = document.getElementById("root");

if (!root) {
  throw new Error("Product root element was not found.");
}

createRoot(root).render(
  <StrictMode>
    {import.meta.env.DEV
      ? <App />
      : <AuthGate>{(user, signOut) => <WorkspaceAccessGate user={user} onSignOut={signOut}>{(access) => <App authUser={user} initialWorkspaceAccess={access} onSignOut={signOut} />}</WorkspaceAccessGate>}</AuthGate>}
  </StrictMode>,
);
