import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { ArrowRight, LoaderCircle } from "lucide-react";
import { CanvasBrandIcon } from "./CanvasBrandIcon";
import { workspaceUrlAfterAccountChange } from "./workspace-browser-cache";

export interface AuthUser {
  actorId: string;
  email: string;
  displayName: string;
  authMethod: "google" | "development";
}

interface AuthConfig {
  googleEnabled: boolean;
  developmentAuth: boolean;
  accessRestricted: boolean;
}

type AuthState =
  | { status: "loading" }
  | { status: "authenticated"; user: AuthUser }
  | { status: "anonymous"; config: AuthConfig; message?: string }
  | { status: "error"; message: string };

function record(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined;
}

function authConfig(value: unknown): AuthConfig | undefined {
  const item = record(value);
  return item !== undefined
    && typeof item["googleEnabled"] === "boolean"
    && typeof item["developmentAuth"] === "boolean"
    && typeof item["accessRestricted"] === "boolean"
    ? {
      googleEnabled: item["googleEnabled"],
      developmentAuth: item["developmentAuth"],
      accessRestricted: item["accessRestricted"],
    }
    : undefined;
}

function authUser(value: unknown): AuthUser | undefined {
  const item = record(record(value)?.["user"]);
  if (
    item === undefined
    || typeof item["actorId"] !== "string"
    || typeof item["email"] !== "string"
    || typeof item["displayName"] !== "string"
    || (item["authMethod"] !== "google" && item["authMethod"] !== "development")
  ) return undefined;
  return {
    actorId: item["actorId"],
    email: item["email"],
    displayName: item["displayName"],
    authMethod: item["authMethod"],
  };
}

async function json(response: Response): Promise<unknown> {
  const body = await response.json() as unknown;
  if (!response.ok) throw new Error(`Authentication request failed with HTTP ${response.status}`);
  return body;
}

function callbackMessage(): string | undefined {
  if (typeof window === "undefined") return undefined;
  const url = new URL(window.location.href);
  if (url.searchParams.get("authError") !== "google_login_failed") return undefined;
  url.searchParams.delete("authError");
  window.history.replaceState(null, "", `${url.pathname}${url.search}${url.hash}`);
  return "Google sign-in could not be completed. Please try again or ask an administrator to check access policy.";
}

export function AuthGate({ children, anonymous }: {
  children(user: AuthUser, signOut: () => Promise<void>): ReactNode;
  anonymous?: (signIn?: () => void) => ReactNode;
}) {
  const [state, setState] = useState<AuthState>({ status: "loading" });
  const latestRequest = useRef(0);
  const currentActorId = useRef<string | undefined>(undefined);
  const updateAccountNavigation = useCallback((actorId: string | undefined) => {
    const current = new URL(window.location.href);
    const next = workspaceUrlAfterAccountChange(current, currentActorId.current, actorId);
    if (next.href !== current.href) window.history.replaceState(window.history.state, "", next);
    currentActorId.current = actorId;
  }, []);

  const refreshSession = useCallback(async () => {
    const request = ++latestRequest.current;
    await Promise.all([
      fetch("/api/auth/config", { cache: "no-store", credentials: "same-origin" }),
      fetch("/api/auth/me", { cache: "no-store", credentials: "same-origin" }),
    ]).then(async ([configResponse, meResponse]) => {
      const config = authConfig(await json(configResponse));
      if (config === undefined) throw new Error("Authentication configuration is invalid");
      const user = meResponse.status === 401 ? undefined : authUser(await json(meResponse));
      if (meResponse.status !== 401 && user === undefined) throw new Error("Authenticated user response is invalid");
      if (request !== latestRequest.current) return;
      updateAccountNavigation(user?.actorId);
      setState(user === undefined
        ? { status: "anonymous", config, message: callbackMessage() }
        : { status: "authenticated", user });
    }).catch((error: unknown) => {
      if (request === latestRequest.current) setState({
        status: "error",
        message: error instanceof Error ? error.message : "Authentication is unavailable.",
      });
    });
  }, [updateAccountNavigation]);

  useEffect(() => {
    void refreshSession();
    const refresh = () => { void refreshSession(); };
    const visible = () => { if (document.visibilityState === "visible") refresh(); };
    window.addEventListener("focus", refresh);
    window.addEventListener("pageshow", refresh);
    document.addEventListener("visibilitychange", visible);
    return () => {
      latestRequest.current += 1;
      window.removeEventListener("focus", refresh);
      window.removeEventListener("pageshow", refresh);
      document.removeEventListener("visibilitychange", visible);
    };
  }, [refreshSession]);

  const signOut = async () => {
    latestRequest.current += 1;
    const response = await fetch("/api/auth/logout", {
      method: "POST",
      credentials: "same-origin",
      headers: { accept: "application/json" },
    });
    if (!response.ok && response.status !== 204) throw new Error("Sign out failed");
    const request = ++latestRequest.current;
    updateAccountNavigation(undefined);
    setState({ status: "loading" });
    const configResponse = await fetch("/api/auth/config", { cache: "no-store", credentials: "same-origin" });
    const config = authConfig(await json(configResponse));
    if (config === undefined) throw new Error("Authentication configuration is invalid");
    if (request === latestRequest.current) setState({ status: "anonymous", config });
  };

  // eslint-disable-next-line react-hooks/refs -- children receives a sign-out event handler; it does not call it while rendering.
  if (state.status === "authenticated") return children(state.user, signOut);
  if (state.status === "anonymous" && anonymous !== undefined) {
    return anonymous(state.config.googleEnabled ? () => { window.location.assign("/api/auth/google/start"); } : undefined);
  }

  return <main className="auth-shell">
    <section className="auth-card" aria-live="polite">
      <header><span><CanvasBrandIcon size={42} /></span><div><strong>Canvas</strong><small>Secure AI workspace</small></div></header>
      {state.status === "loading" ? <div className="auth-loading"><LoaderCircle size={22} /><strong>Checking your session…</strong></div> : <>
        <div className="auth-intro"><h1>Welcome back</h1><p>Sign in with your verified Google account to open projects, workflows, and Agent runs.</p></div>
        {state.status === "error" ? <p className="auth-error" role="alert">{state.message}</p> : <>
          {state.message === undefined ? null : <p className="auth-error" role="alert">{state.message}</p>}
          {state.config.googleEnabled ? <><a className="google-sign-in" href="/api/auth/google/start"><span>G</span><strong>Continue with Google</strong><ArrowRight size={16} /></a><small className="auth-policy">{state.config.accessRestricted ? "Access is limited to approved Google accounts." : "Any verified Google account may sign in."}</small></> : <p className="auth-error" role="alert">Google sign-in is not configured. Ask an administrator to configure a Google Cloud OAuth Web client.</p>}
        </>}
      </>}
    </section>
  </main>;
}
