import { Activity, useCallback, useContext, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { SessionDraftReporter, type SessionSignOut } from "./use-workspace-draft-guard";
import { ArrowRight, CheckCircle2, Clock3, Eye, LoaderCircle, LockKeyhole, LogOut, MessageSquare, PencilLine, RefreshCw, XCircle } from "lucide-react";

import type { AuthUser } from "./auth-client";
import { CanvasBrandIcon } from "./CanvasBrandIcon";
import { nextClientId } from "./client-id";
import {
  loadWorkspaceEntryAccess,
  requestWorkspaceAccess,
  type RequestedWorkspaceRole,
  type WorkspaceAccess,
  type WorkspaceAccessRequest,
  type WorkspaceEntryAccess,
} from "./workspace-access";

interface WorkspaceAccessGateProps {
  user: AuthUser;
  onSignOut: SessionSignOut;
  children(access: NonNullable<WorkspaceEntryAccess["membership"]>): ReactNode;
}

type GateState =
  | { status: "loading" }
  | { status: "ready"; access: WorkspaceEntryAccess }
  | { status: "error"; message: string; access?: WorkspaceEntryAccess };

function accessFailure(current: GateState, message: string): GateState {
  const access = current.status === "loading" ? undefined : current.access;
  return access === undefined ? { status: "error", message } : { status: "error", message, access };
}

const ROLE_OPTIONS: Array<{
  role: RequestedWorkspaceRole;
  title: string;
  description: string;
  icon: typeof PencilLine;
}> = [
  { role: "editor", title: "Editor", description: "Create, edit, run Agents, and manage Canvas content.", icon: PencilLine },
  { role: "commenter", title: "Commenter", description: "Review the workspace and participate in discussions.", icon: MessageSquare },
  { role: "viewer", title: "Viewer", description: "Inspect the workspace without changing its content.", icon: Eye },
];
const ACCESS_DATE_FORMATTER = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" });

export function AccessRequestScreen({
  user,
  access,
  selectedRole,
  busy,
  message,
  onRoleChange,
  onRequest,
  onRefresh,
  onSignOut,
}: {
  user: AuthUser;
  access: WorkspaceEntryAccess;
  selectedRole: RequestedWorkspaceRole;
  busy: boolean;
  message?: string;
  onRoleChange(role: RequestedWorkspaceRole): void;
  onRequest(): void;
  onRefresh(): void;
  onSignOut(): void;
}) {
  const pending = access.accessRequests.find((request) => request.status === "pending");
  const latest = access.accessRequests[0];
  return <main className="access-shell">
    <a className="skip-link" href="#access-content">Skip to main content</a>
    <header className="access-header"><div><span><CanvasBrandIcon size={34} /></span><strong>Canvas</strong></div><div className="access-account"><span>{user.displayName.slice(0, 1)}</span><div><strong>{user.displayName}</strong><small>{user.email}</small></div><button type="button" onClick={onSignOut} aria-label="Sign out"><LogOut size={15} /></button></div></header>
    <section className="access-card" id="access-content" aria-live="polite">
      <div className="access-intro"><span><LockKeyhole size={22} /></span><small>Protected workspace</small><h1>Request access to Canvas</h1><p>You are signed in, but this Google account is not a member of the workspace yet. Choose the role you need and an Owner can approve it.</p></div>
      {latest === undefined ? null : <div className={`access-status ${latest.status}`}>
        {latest.status === "pending" ? <Clock3 size={18} /> : latest.status === "approved" ? <CheckCircle2 size={18} /> : <XCircle size={18} />}
        <div><strong>{latest.status === "pending" ? "Waiting for an Owner" : latest.status === "approved" ? "Previously approved" : "Previous request declined"}</strong><span>{latest.status === "approved" ? `Approved as ${latest.resolvedRole}` : latest.status === "denied" ? "You can submit a new request with a different role." : `Requested ${latest.requestedRole} · ${ACCESS_DATE_FORMATTER.format(new Date(latest.createdAt))}`}</span></div>
      </div>}
      <fieldset className="access-role-picker" disabled={busy || pending !== undefined}>
        <legend>Requested role</legend>
        {ROLE_OPTIONS.map((option) => {
          const RoleIcon = option.icon;
          return <button type="button" key={option.role} className={selectedRole === option.role ? "selected" : ""} aria-pressed={selectedRole === option.role} onClick={() => onRoleChange(option.role)}><span><RoleIcon size={15} aria-hidden="true" /></span><div><strong>{option.title}</strong><small>{option.description}</small></div>{selectedRole === option.role ? <CheckCircle2 size={17} aria-hidden="true" /> : null}</button>;
        })}
      </fieldset>
      {message === undefined ? null : <p className="access-message" role="alert">{message}</p>}
      <footer><button type="button" className="access-refresh" disabled={busy} onClick={onRefresh}>{busy ? <LoaderCircle size={15} className="spin" aria-hidden="true" /> : <RefreshCw size={15} aria-hidden="true" />}Check access</button><button type="button" className="access-submit" disabled={busy || pending !== undefined} onClick={onRequest}>{busy ? <LoaderCircle size={15} className="spin" aria-hidden="true" /> : <ArrowRight size={15} aria-hidden="true" />}{pending === undefined ? "Send request" : "Request pending"}</button></footer>
      <small className="access-project-id">Workspace · {access.projectId}</small>
    </section>
  </main>;
}

function workspaceAccessEqual(left: WorkspaceAccess | undefined, right: WorkspaceAccess | undefined): boolean {
  if (left === right) return true;
  if (left === undefined || right === undefined) return false;
  return left.projectId === right.projectId
    && left.role === right.role
    && left.actor.actorId === right.actor.actorId
    && left.actor.email === right.actor.email
    && left.actor.displayName === right.actor.displayName
    && left.capabilities.read === right.capabilities.read
    && left.capabilities.edit === right.capabilities.edit
    && left.capabilities.comment === right.capabilities.comment
    && left.capabilities.manageMembers === right.capabilities.manageMembers;
}

function accessRequestEqual(left: WorkspaceAccessRequest, right: WorkspaceAccessRequest): boolean {
  return left.projectId === right.projectId
    && left.requestId === right.requestId
    && left.requesterActorId === right.requesterActorId
    && left.email === right.email
    && left.displayName === right.displayName
    && left.requestedRole === right.requestedRole
    && left.status === right.status
    && left.createdAt === right.createdAt
    && left.resolvedAt === right.resolvedAt
    && left.resolvedBy === right.resolvedBy
    && left.resolvedRole === right.resolvedRole;
}

// eslint-disable-next-line react-refresh/only-export-components -- structural equality helper is unit-tested independently from the gate component
export function workspaceEntryAccessEqual(left: WorkspaceEntryAccess, right: WorkspaceEntryAccess): boolean {
  if (left === right) return true;
  if (left.projectId !== right.projectId) return false;
  if (!workspaceAccessEqual(left.membership, right.membership)) return false;
  if (left.accessRequests.length !== right.accessRequests.length) return false;
  for (let index = 0; index < left.accessRequests.length; index += 1) {
    if (!accessRequestEqual(left.accessRequests[index]!, right.accessRequests[index]!)) return false;
  }
  return true;
}

function stabilizeEntryAccess(previous: WorkspaceEntryAccess, next: WorkspaceEntryAccess): WorkspaceEntryAccess {
  if (workspaceEntryAccessEqual(previous, next)) return previous;
  const membership = workspaceAccessEqual(previous.membership, next.membership) ? previous.membership : next.membership;
  return membership === next.membership ? next : { ...next, ...(membership === undefined ? {} : { membership }) };
}

export function WorkspaceAccessGate(props: WorkspaceAccessGateProps) {
  return <AccountWorkspaceAccessGate key={props.user.actorId} {...props} />;
}

function AccountWorkspaceAccessGate({ user, onSignOut, children }: WorkspaceAccessGateProps) {
  const [state, setState] = useState<GateState>({ status: "loading" });
  // AuthGate keeps the user object stable across healthy checks. A reconnect
  // must verify membership before any editor effects or controls resume.
  const [checkedUser, setCheckedUser] = useState(user);
  const [selectedRole, setSelectedRole] = useState<RequestedWorkspaceRole>("editor");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string>();
  const inFlightRefresh = useRef<Promise<boolean> | undefined>(undefined);
  const lastRefreshAt = useRef(0);

  useEffect(() => () => {
    // Ignore polls started before the workspace was paused.
    inFlightRefresh.current = undefined;
  }, [user]);

  const applyReadyAccess = useCallback((access: WorkspaceEntryAccess) => {
    setState((current) => {
      if (current.status !== "ready") return { status: "ready", access };
      const stable = stabilizeEntryAccess(current.access, access);
      return stable === current.access ? current : { status: "ready", access: stable };
    });
  }, []);

  const refresh = useCallback(async (failureMode: "screen" | "message" = "message"): Promise<boolean> => {
    if (inFlightRefresh.current !== undefined && failureMode === "message") return inFlightRefresh.current;
    const operation = loadWorkspaceEntryAccess().then((access) => {
      if (inFlightRefresh.current !== operation) return false;
      lastRefreshAt.current = Date.now();
      applyReadyAccess(access);
      setMessage(undefined);
      return true;
    }, (error: unknown) => {
      if (inFlightRefresh.current !== operation) return false;
      const nextMessage = error instanceof Error ? error.message : "Workspace access could not be checked.";
      if (failureMode === "message") setMessage(nextMessage);
      else setState((current) => accessFailure(current, nextMessage));
      return false;
    }).finally(() => {
      if (inFlightRefresh.current === operation) inFlightRefresh.current = undefined;
    });
    inFlightRefresh.current = operation;
    return operation;
  }, [applyReadyAccess]);

  useEffect(() => {
    let active = true;
    void loadWorkspaceEntryAccess().then((access) => {
      if (!active) return;
      applyReadyAccess(access);
      setCheckedUser(user);
    }, (error: unknown) => {
      if (!active) return;
      setState((current) => accessFailure(current, error instanceof Error ? error.message : "Workspace access could not be checked."));
      setCheckedUser(user);
    });
    return () => { active = false; };
  }, [applyReadyAccess, user]);

  const checkAccess = () => {
    if (busy) return;
    setBusy(true);
    setMessage(undefined);
    void refresh("screen").finally(() => setBusy(false));
  };

  const checking = state.status === "loading" || checkedUser !== user;
  const pending = !checking && state.status === "ready"
    && state.access.membership === undefined
    && state.access.accessRequests.some((request) => request.status === "pending");
  const admitted = !checking && state.status === "ready" && state.access.membership !== undefined;
  const pollIntervalMs = pending ? 10_000 : admitted ? 30_000 : undefined;
  useEffect(() => {
    if (pollIntervalMs === undefined) return;
    const FOCUS_COOLDOWN_MS = 5_000;
    let active = true;
    let timer: number | undefined;
    let failures = 0;
    const schedule = (delayMs: number) => {
      if (!active || document.hidden) return;
      if (timer !== undefined) window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        timer = undefined;
        void runRefresh();
      }, delayMs);
    };
    const runRefresh = async () => {
      if (!active || document.hidden) return;
      const ok = await refresh();
      if (!active) return;
      if (ok) {
        failures = 0;
        schedule(pollIntervalMs);
      } else {
        const delay = Math.min(pollIntervalMs * 2 ** failures, 120_000);
        failures = Math.min(failures + 1, 4);
        schedule(delay);
      }
    };
    const onVisibility = () => {
      if (!active) return;
      if (document.hidden) {
        if (timer !== undefined) {
          window.clearTimeout(timer);
          timer = undefined;
        }
        return;
      }
      const elapsed = Date.now() - lastRefreshAt.current;
      if (elapsed >= FOCUS_COOLDOWN_MS) {
        void runRefresh();
      } else if (timer === undefined) {
        schedule(Math.max(1_000, pollIntervalMs - elapsed));
      }
    };
    if (!document.hidden) schedule(pollIntervalMs);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      active = false;
      if (timer !== undefined) window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [pollIntervalMs, refresh]);

  const submit = () => {
    if (state.status !== "ready" || busy) return;
    setBusy(true);
    setMessage(undefined);
    void requestWorkspaceAccess(state.access.projectId, selectedRole, nextClientId("access-request")).then(
      (accessRequest) => {
        setState((current) => current.status !== "ready" ? current : {
          status: "ready",
          access: {
            ...current.access,
            accessRequests: [accessRequest, ...current.access.accessRequests.filter((item) => item.requestId !== accessRequest.requestId)],
          },
        });
        return refresh();
      },
      (error: unknown) => setMessage(error instanceof Error ? error.message : "Access request could not be sent."),
    ).finally(() => setBusy(false));
  };

  const membership = state.status === "loading" ? undefined : state.access?.membership;
  const draftReporter = useContext(SessionDraftReporter);
  useLayoutEffect(() => {
    // A revoked membership removes the workspace. A transient error keeps it.
    if (membership?.actor.actorId !== user.actorId) {
      draftReporter?.home(false);
      draftReporter?.workspace(false);
    }
  }, [membership, draftReporter, user.actorId]);
  const workspace = membership?.actor.actorId !== user.actorId ? null : (
    <Activity key={membership.projectId} mode={checking || state.status === "error" ? "hidden" : "visible"}>
      {children(membership)}
    </Activity>
  );
  if (checking) return <>{workspace}<main className="access-shell"><div className="access-loading"><LoaderCircle size={23} className="spin" aria-hidden="true" /><strong>Checking workspace access…</strong></div></main></>;
  if (state.status === "error") return <>{workspace}<main className="access-shell"><section className="access-card access-failure"><div className="access-intro"><span><XCircle size={22} aria-hidden="true" /></span><small>Access check unavailable</small><h1>Canvas could not verify membership</h1><p>{state.message}</p></div><footer><button type="button" className="access-refresh" disabled={busy} onClick={checkAccess}>{busy ? <LoaderCircle size={15} className="spin" aria-hidden="true" /> : <RefreshCw size={15} aria-hidden="true" />}Try again</button><button type="button" onClick={() => void onSignOut("access-screen")}><LogOut size={15} aria-hidden="true" />Sign out</button></footer></section></main></>;
  if (state.access.membership !== undefined) {
    if (state.access.membership.actor.actorId !== user.actorId) {
      return <main className="access-shell"><section className="access-card access-failure"><div className="access-intro"><span><LockKeyhole size={22} aria-hidden="true" /></span><small>Session updated</small><h1>Account changed</h1><p role="alert">Your Canvas account changed. Reload to open its workspace.</p></div><footer><button type="button" className="access-submit" onClick={() => window.location.reload()}><RefreshCw size={15} aria-hidden="true" />Reload Canvas</button></footer></section></main>;
    }
    return workspace;
  }
  return <AccessRequestScreen user={user} access={state.access} selectedRole={selectedRole} busy={busy} message={message} onRoleChange={setSelectedRole} onRequest={submit} onRefresh={checkAccess} onSignOut={() => void onSignOut()} />;
}
