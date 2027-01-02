import { Activity, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { guardSessionSignOut, SessionDraftReporter, useWorkspaceDraftGuard, type SessionSignOut } from "./use-workspace-draft-guard";
import { ArrowRight, LoaderCircle, RefreshCw } from "lucide-react";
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
  | { status: "loading"; pausedUser?: AuthUser }
  | { status: "authenticated"; user: AuthUser }
  | { status: "anonymous"; config: AuthConfig; message?: string }
  | { status: "error"; message: string; pausedUser?: AuthUser };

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
    || typeof item["actorId"] !== "string" || item["actorId"].trim() === ""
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

class SessionUnavailable extends Error {}

async function json(response: Response): Promise<unknown> {
  // A refusal is definitive even when the server sends a non-JSON error.
  // A broken success body cannot tell us whether the account changed.
  if (response.status === 408 || response.status === 429 || response.status >= 500) {
    throw new SessionUnavailable("Canvas is temporarily unavailable. Please try again in a moment.");
  }
  if (!response.ok) throw new Error("Canvas could not confirm access. If this continues, contact your administrator.");
  try {
    return await response.json() as unknown;
  } catch (cause) {
    throw new SessionUnavailable("Canvas could not read the sign-in response. Please try again.", { cause });
  }
}

async function loadSessionUser(): Promise<AuthUser | undefined> {
  const response = await fetch("/api/auth/me", { cache: "no-store", credentials: "same-origin" }).catch((cause: unknown) => {
    throw new SessionUnavailable("Could not reach Canvas to check your session.", { cause });
  });
  if (response.status === 401) return undefined;
  const user = authUser(await json(response));
  if (user === undefined) throw new SessionUnavailable("Canvas could not verify your account details. Please try again.");
  return user;
}

function workspaceUser(state: AuthState): AuthUser | undefined {
  if (state.status === "authenticated") return state.user;
  if (state.status === "error" || state.status === "loading") return state.pausedUser;
  return undefined;
}

function callbackMessage(): string | undefined {
  if (typeof window === "undefined") return undefined;
  const url = new URL(window.location.href);
  if (url.searchParams.get("authError") !== "google_login_failed") return undefined;
  url.searchParams.delete("authError");
  window.history.replaceState(null, "", `${url.pathname}${url.search}${url.hash}`);
  return "Google sign-in could not be completed. Please try again or ask an administrator to check access policy.";
}

function authUserEqual(left: AuthUser, right: AuthUser): boolean {
  return left.actorId === right.actorId
    && left.email === right.email
    && left.displayName === right.displayName
    && left.authMethod === right.authMethod;
}

function authConfigEqual(left: AuthConfig, right: AuthConfig): boolean {
  return left.googleEnabled === right.googleEnabled
    && left.developmentAuth === right.developmentAuth
    && left.accessRestricted === right.accessRestricted;
}

function authStateEqual(left: AuthState, right: AuthState): boolean {
  if (left.status !== right.status) return false;
  if (left.status === "authenticated" && right.status === "authenticated") return authUserEqual(left.user, right.user);
  if (left.status === "anonymous" && right.status === "anonymous") return authConfigEqual(left.config, right.config) && left.message === right.message;
  if (left.status === "error" && right.status === "error") return left.message === right.message && left.pausedUser === right.pausedUser;
  return true;
}

const SESSION_REFRESH_COOLDOWN_MS = 1_500;
let cachedAuthConfig: AuthConfig | undefined;
let inFlightAuthConfig: Promise<AuthConfig> | undefined;

async function loadAuthConfig(forceRefresh = false): Promise<AuthConfig> {
  if (!forceRefresh && cachedAuthConfig !== undefined) return cachedAuthConfig;
  if (!forceRefresh && inFlightAuthConfig !== undefined) return inFlightAuthConfig;
  const request = fetch("/api/auth/config", { cache: "no-store", credentials: "same-origin" })
    .catch((cause: unknown) => {
      throw new SessionUnavailable("Could not load sign-in settings. Check your connection and try again.", { cause });
    })
    .then(async (response) => {
      const config = authConfig(await json(response));
      if (config === undefined) throw new SessionUnavailable("Canvas could not read the sign-in settings. Please try again.");
      cachedAuthConfig = config;
      return config;
    })
    .finally(() => {
      if (inFlightAuthConfig === request) inFlightAuthConfig = undefined;
    });
  inFlightAuthConfig = request;
  return request;
}

/** Reset cached auth configuration between isolated test cases. */
// eslint-disable-next-line react-refresh/only-export-components -- test helper resets module-scoped auth config cache
export function resetAuthConfigCache(): void {
  cachedAuthConfig = undefined;
  inFlightAuthConfig = undefined;
}

type WorkspaceContent = (user: AuthUser, signOut: SessionSignOut) => ReactNode;

function SessionWorkspace({ user, active, children, signOut }: {
  user: AuthUser; active: boolean; children: WorkspaceContent; signOut(): Promise<void>;
}) {
  const [homeDirty, setHomeDirty] = useState(false);
  const [workspaceDirty, setWorkspaceDirty] = useState(false);
  const reporter = useMemo(() => ({ home: setHomeDirty, workspace: setWorkspaceDirty }), []);
  useWorkspaceDraftGuard(homeDirty || workspaceDirty);
  return <SessionDraftReporter value={reporter}>
    <Activity mode={active ? "visible" : "hidden"}>{children(user, guardSessionSignOut(signOut, homeDirty, workspaceDirty))}</Activity>
  </SessionDraftReporter>;
}

export function AuthGate({ children, anonymous, retainWorkspaceOnDisconnect = false }: {
  retainWorkspaceOnDisconnect?: boolean;
  children: WorkspaceContent;
  anonymous?: (signIn?: () => void) => ReactNode;
}) {
  const [state, setState] = useState<AuthState>({ status: "loading" });
  const latestRequest = useRef(0);
  const currentActorId = useRef<string | undefined>(undefined);
  const inFlightRefresh = useRef<Promise<void> | undefined>(undefined);
  const lastRefreshAt = useRef<number>(-Infinity);
  const updateAccountNavigation = useCallback((actorId: string | undefined) => {
    const current = new URL(window.location.href);
    const next = workspaceUrlAfterAccountChange(current, currentActorId.current, actorId);
    if (next.href !== current.href) window.history.replaceState(window.history.state, "", next);
    currentActorId.current = actorId;
  }, []);

  const refreshSession = useCallback(async (options?: { force?: boolean }) => {
    if (inFlightRefresh.current !== undefined) return inFlightRefresh.current;
    if (!options?.force && Date.now() - lastRefreshAt.current < SESSION_REFRESH_COOLDOWN_MS) return;
    const request = ++latestRequest.current;
    // A retry must keep the paused workspace mounted until identity and
    // membership have been checked, even when another attempt fails.
    setState(previous => previous.status === "error" ? { status: "loading", pausedUser: previous.pausedUser } : previous);
    const operation = Promise.all([loadAuthConfig(), loadSessionUser()]).then(([config, user]) => {
      if (request !== latestRequest.current) return;
      lastRefreshAt.current = Date.now();
      updateAccountNavigation(user?.actorId);
      const nextState: AuthState = user === undefined
        ? { status: "anonymous", config, message: callbackMessage() }
        : { status: "authenticated", user };
      setState((previous) => (authStateEqual(previous, nextState) ? previous : nextState));
    }).catch((error: unknown) => {
      if (request === latestRequest.current) {
        const message = error instanceof Error ? error.message : "Authentication is unavailable.";
        setState((previous) => {
          const user = workspaceUser(previous);
          const nextState: AuthState = error instanceof SessionUnavailable && retainWorkspaceOnDisconnect && user !== undefined
            ? { status: "error", message, pausedUser: user }
            : { status: "error", message };
          return authStateEqual(previous, nextState) ? previous : nextState;
        });
      }
    }).finally(() => {
      if (inFlightRefresh.current === operation) inFlightRefresh.current = undefined;
    });
    inFlightRefresh.current = operation;
    return operation;
  }, [retainWorkspaceOnDisconnect, updateAccountNavigation]);

  useEffect(() => {
    void refreshSession({ force: true });
    const refresh = () => {
      if (document.visibilityState === "hidden") return;
      void refreshSession();
    };
    const visible = () => { if (document.visibilityState === "visible") refresh(); };
    window.addEventListener("focus", refresh);
    window.addEventListener("pageshow", refresh);
    document.addEventListener("visibilitychange", visible);
    return () => {
      latestRequest.current += 1;
      inFlightRefresh.current = undefined;
      window.removeEventListener("focus", refresh);
      window.removeEventListener("pageshow", refresh);
      document.removeEventListener("visibilitychange", visible);
    };
  }, [refreshSession]);

  const signOut = async () => {
    latestRequest.current += 1;
    inFlightRefresh.current = undefined;
    lastRefreshAt.current = -Infinity;
    const response = await fetch("/api/auth/logout", {
      method: "POST",
      credentials: "same-origin",
      headers: { accept: "application/json" },
    });
    if (!response.ok && response.status !== 204) throw new Error("Sign out failed");
    const request = ++latestRequest.current;
    updateAccountNavigation(undefined);
    setState({ status: "loading" });
    const config = await loadAuthConfig();
    if (request === latestRequest.current) setState({ status: "anonymous", config });
  };

  if (state.status === "anonymous" && anonymous !== undefined) {
    return anonymous(state.config.googleEnabled ? () => { window.location.assign("/api/auth/google/start"); } : undefined);
  }

  // Disconnect effects and hide the entire workspace until this account is verified again.
  const user = workspaceUser(state);
  const workspace = user === undefined ? null : (
    <SessionWorkspace key={user.actorId} user={user} active={state.status === "authenticated"} signOut={signOut}>{children}</SessionWorkspace>
  );
  const screen = state.status === "authenticated" ? null : <main className="auth-shell">
    <section className="auth-card" aria-live="polite">
      <header><span><CanvasBrandIcon size={42} /></span><div><strong>Canvas</strong><small>Secure AI workspace</small></div></header>
      {state.status === "loading" ? <div className="auth-loading" role="status"><LoaderCircle size={22} aria-hidden="true" /><strong>Checking your session…</strong></div> : state.status === "error" ? <>
        <div className="auth-intro">
          <h1>Session check failed</h1>
          <p role="alert">{state.message}</p>
          {state.pausedUser === undefined ? null : <p>Keep this tab open to preserve unsent changes.</p>}
        </div>
        <button autoFocus type="button" className="auth-retry" onClick={() => void refreshSession({ force: true })}>
          <RefreshCw size={17} aria-hidden="true" />Retry session check
        </button>
      </> : <>
        <div className="auth-intro"><h1>Welcome back</h1><p>Sign in with your verified Google account to open projects, workflows, and Agent runs.</p></div>
        {state.message === undefined ? null : <p className="auth-error" role="alert">{state.message}</p>}
        {state.config.googleEnabled ? <><a className="google-sign-in" href="/api/auth/google/start"><span>G</span><strong>Continue with Google</strong><ArrowRight size={16} /></a><small className="auth-policy">{state.config.accessRestricted ? "Access is limited to approved Google accounts." : "Any verified Google account may sign in."}</small></> : <p className="auth-error" role="alert">Google sign-in is not configured. Ask an administrator to configure a Google Cloud OAuth Web client.</p>}
      </>}
    </section>
  </main>;
  return <>{workspace}{screen}</>;
}
