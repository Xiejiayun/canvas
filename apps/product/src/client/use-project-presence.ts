import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { withBoardScope } from "./canvas-sessions";

import type { Viewport } from "./model";
import {
  parseAgentJobPresence,
  parseProjectPresenceSnapshot,
  type AgentJobPresence,
  type ProjectMemberPresence,
  type ProjectPresenceActivity,
  type ProjectPresencePoint,
  type ProjectPresenceSelection,
} from "./project-presence";

const UPDATE_DEBOUNCE_MS = 120;
const HEARTBEAT_MS = 8_000;
const AGENT_POLL_MS = 3_000;
const RETRY_MS = 1_500;
const MAX_RETRY_MS = 30_000;

function waitWithSignal(delayMs: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.resolve();
  return new Promise<void>((resolve) => {
    const finish = () => {
      window.clearTimeout(timer);
      signal.removeEventListener("abort", finish);
      resolve();
    };
    const timer = window.setTimeout(finish, delayMs);
    signal.addEventListener("abort", finish, { once: true });
  });
}

function waitUntilVisible(signal: AbortSignal): Promise<void> {
  if (signal.aborted || typeof document === "undefined" || !document.hidden) return Promise.resolve();
  return new Promise<void>((resolve) => {
    const finish = () => {
      document.removeEventListener("visibilitychange", onVisibility);
      signal.removeEventListener("abort", finish);
      resolve();
    };
    const onVisibility = () => {
      if (!document.hidden) finish();
    };
    signal.addEventListener("abort", finish, { once: true });
    document.addEventListener("visibilitychange", onVisibility);
  });
}

export function sameProjectPresenceMembers(left: ProjectMemberPresence[], right: ProjectMemberPresence[]): boolean {
  if (left === right) return true;
  if (left.length !== right.length) return false;
  for (let index = 0; index < left.length; index += 1) {
    const a = left[index]!;
    const b = right[index]!;
    if (
      a.actorId !== b.actorId
      || a.displayName !== b.displayName
      || a.role !== b.role
      || a.activity !== b.activity
      || a.cursor?.x !== b.cursor?.x
      || a.cursor?.y !== b.cursor?.y
      || a.viewport.x !== b.viewport.x
      || a.viewport.y !== b.viewport.y
      || a.viewport.zoom !== b.viewport.zoom
      || a.selection.prototypeId !== b.selection.prototypeId
      || a.selection.nodeIds.length !== b.selection.nodeIds.length
    ) {
      return false;
    }
    for (let nodeIndex = 0; nodeIndex < a.selection.nodeIds.length; nodeIndex += 1) {
      if (a.selection.nodeIds[nodeIndex] !== b.selection.nodeIds[nodeIndex]) return false;
    }
  }
  return true;
}

function newSessionId(): string {
  return typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
    ? `presence-${crypto.randomUUID()}`
    : `presence-${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

async function json(response: Response): Promise<unknown> {
  const payload = await response.json() as unknown;
  if (!response.ok) {
    const message = typeof payload === "object" && payload !== null
      ? (payload as { rejection?: { message?: unknown } }).rejection?.message
      : undefined;
    throw new Error(typeof message === "string" ? message : `Presence request failed (${response.status}).`);
  }
  return payload;
}

interface LocalPresence {
  activity: ProjectPresenceActivity;
  cursor?: ProjectPresencePoint;
  selection: ProjectPresenceSelection;
  viewport: Viewport;
}

function sameAgentJobs(left: AgentJobPresence[], right: AgentJobPresence[]): boolean {
  return left.length === right.length && left.every((job, index) => {
    const candidate = right[index];
    return candidate !== undefined
      && job.jobId === candidate.jobId
      && job.memberId === candidate.memberId
      && job.type === candidate.type
      && job.status === candidate.status
      && job.updatedAt === candidate.updatedAt;
  });
}

export interface ProjectPresenceState {
  members: ProjectMemberPresence[];
  agentJobs: AgentJobPresence[];
  selfActorId?: string;
  status: "disabled" | "connecting" | "live" | "retrying";
  setCursor(point?: ProjectPresencePoint): void;
  setViewport(viewport: Viewport): void;
}

export function useProjectPresence(input: {
  projectId?: string;
  boardId?: string;
  selection: ProjectPresenceSelection;
  viewport: Viewport;
}): ProjectPresenceState {
  const enabled = input.projectId !== undefined && input.boardId !== undefined;
  const sessionId = useRef(newSessionId());
  const sequence = useRef(0);
  const revision = useRef(0);
  const [activity, setActivity] = useState<ProjectPresenceActivity>(typeof document === "undefined" || document.visibilityState === "visible" ? "active" : "idle");
  const liveCursor = useRef<ProjectPresencePoint | undefined>(undefined);
  const cursorTimer = useRef<number | undefined>(undefined);
  const liveViewport = useRef(input.viewport);
  const viewportTimer = useRef<number | undefined>(undefined);
  const [members, setMembers] = useState<ProjectMemberPresence[]>([]);
  const [agentJobs, setAgentJobs] = useState<AgentJobPresence[]>([]);
  const [selfActorId, setSelfActorId] = useState<string>();
  const [status, setStatus] = useState<ProjectPresenceState["status"]>(enabled ? "connecting" : "disabled");
  const local = useRef<LocalPresence>({ activity, cursor: undefined, selection: input.selection, viewport: input.viewport });

  const postUpdate = useCallback(async (signal?: AbortSignal) => {
    if (input.projectId === undefined || input.boardId === undefined) return;
    sequence.current += 1;
    const current = local.current;
    await json(await fetch(withBoardScope(`/api/projects/${encodeURIComponent(input.projectId)}/presence/sessions`, input.boardId), {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        boardId: input.boardId,
        sessionId: sessionId.current,
        sequence: sequence.current,
        activity: current.activity,
        cursor: current.cursor ?? null,
        selection: current.selection,
        viewport: current.viewport,
      }),
      signal,
    }));
  }, [input.boardId, input.projectId]);

  useEffect(() => {
    const onVisibility = () => setActivity(document.visibilityState === "visible" ? "active" : "idle");
    document.addEventListener("visibilitychange", onVisibility);
    return () => document.removeEventListener("visibilitychange", onVisibility);
  }, []);

  useEffect(() => {
    liveViewport.current = input.viewport;
    local.current = { ...local.current, viewport: input.viewport };
  }, [input.viewport]);

  useEffect(() => {
    local.current = { ...local.current, activity, selection: input.selection };
  }, [activity, input.selection]);

  useEffect(() => {
    if (!enabled) return;
    const timer = window.setTimeout(() => {
      void postUpdate().catch((error: unknown) => {
        if (!(error instanceof DOMException && error.name === "AbortError")) setStatus("retrying");
      });
    }, UPDATE_DEBOUNCE_MS);
    return () => window.clearTimeout(timer);
  }, [activity, enabled, input.selection, postUpdate]);

  useEffect(() => {
    if (!enabled) return;
    let timer: number | undefined;
    const start = () => {
      if (timer !== undefined) return;
      timer = window.setInterval(() => void postUpdate().catch(() => setStatus("retrying")), HEARTBEAT_MS);
    };
    const stop = () => {
      if (timer === undefined) return;
      window.clearInterval(timer);
      timer = undefined;
    };
    const onVisibility = () => {
      if (document.hidden) stop();
      else {
        // Activity transition already schedules a debounced postUpdate; avoid firing a duplicate burst.
        start();
      }
    };
    if (typeof document === "undefined" || !document.hidden) start();
    if (typeof document !== "undefined") document.addEventListener("visibilitychange", onVisibility);
    return () => {
      stop();
      if (typeof document !== "undefined") document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [enabled, postUpdate]);

  useEffect(() => {
    if (input.projectId === undefined || input.boardId === undefined) return;
    const projectId = input.projectId;
    const boardId = input.boardId;
    const activeSessionId = sessionId.current;
    const lifecycleController = new AbortController();
    let requestController: AbortController | undefined;
    let stopped = false;
    let failures = 0;
    const onVisibility = () => {
      if (typeof document !== "undefined" && document.hidden) {
        requestController?.abort();
      }
    };
    if (typeof document !== "undefined") document.addEventListener("visibilitychange", onVisibility);
    const loop = async () => {
      while (!stopped && !lifecycleController.signal.aborted) {
        if (typeof document !== "undefined" && document.hidden) {
          await waitUntilVisible(lifecycleController.signal);
          continue;
        }
        const attemptController = new AbortController();
        requestController = attemptController;
        const abortAttempt = () => attemptController.abort();
        lifecycleController.signal.addEventListener("abort", abortAttempt, { once: true });
        try {
          const response = await fetch(`/api/projects/${encodeURIComponent(projectId)}/presence?boardId=${encodeURIComponent(boardId)}&after=${revision.current}&waitMs=20000`, { signal: attemptController.signal });
          const snapshot = parseProjectPresenceSnapshot(await json(response));
          if (stopped || lifecycleController.signal.aborted) break;
          failures = 0;
          revision.current = snapshot.revision;
          setMembers((current) => sameProjectPresenceMembers(current, snapshot.members) ? current : snapshot.members);
          setSelfActorId((current) => current === snapshot.selfActorId ? current : snapshot.selfActorId);
          setStatus((current) => current === "live" ? current : "live");
        } catch (error: unknown) {
          if (stopped || lifecycleController.signal.aborted) break;
          if (error instanceof DOMException && error.name === "AbortError" && typeof document !== "undefined" && document.hidden) {
            continue;
          }
          setStatus("retrying");
          const baseDelay = Math.min(RETRY_MS * 2 ** failures, MAX_RETRY_MS);
          failures = Math.min(failures + 1, 6);
          const jitteredDelay = Math.round(baseDelay * (0.85 + Math.random() * 0.3));
          await waitWithSignal(jitteredDelay, lifecycleController.signal);
        } finally {
          lifecycleController.signal.removeEventListener("abort", abortAttempt);
          if (requestController === attemptController) requestController = undefined;
        }
      }
    };
    void postUpdate(lifecycleController.signal).then(loop, loop);
    return () => {
      stopped = true;
      requestController?.abort();
      lifecycleController.abort();
      if (typeof document !== "undefined") document.removeEventListener("visibilitychange", onVisibility);
      sequence.current += 1;
      void fetch(withBoardScope(`/api/projects/${encodeURIComponent(projectId)}/presence/sessions/${encodeURIComponent(activeSessionId)}/leave`, boardId), {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ sequence: sequence.current }),
        keepalive: true,
      }).catch(() => undefined);
    };
  }, [enabled, input.boardId, input.projectId, postUpdate]);

  useEffect(() => {
    if (input.boardId === undefined) return;
    const boardId = input.boardId;
    let stopped = false;
    let timer: number | undefined;
    let inFlight = false;
    let failures = 0;
    let activeController: AbortController | undefined;
    const schedule = (delayMs: number) => {
      if (stopped || (typeof document !== "undefined" && document.hidden)) return;
      if (timer !== undefined) window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        timer = undefined;
        void refresh();
      }, delayMs);
    };
    const stop = () => {
      if (timer !== undefined) {
        window.clearTimeout(timer);
        timer = undefined;
      }
      activeController?.abort();
      activeController = undefined;
    };
    const refresh = async () => {
      if (stopped || inFlight || (typeof document !== "undefined" && document.hidden)) return;
      inFlight = true;
      const controller = new AbortController();
      activeController = controller;
      try {
        const response = await fetch(`/api/boards/${encodeURIComponent(boardId)}/presence/jobs`, { signal: controller.signal });
        const jobs = parseAgentJobPresence(await json(response));
        const activeJobs = jobs.filter((job) => job.status === "queued" || job.status === "running");
        if (!stopped) {
          failures = 0;
          setAgentJobs((current) => sameAgentJobs(current, activeJobs) ? current : activeJobs);
          schedule(AGENT_POLL_MS);
        }
      } catch (error: unknown) {
        if (stopped || (error instanceof DOMException && error.name === "AbortError")) return;
        setStatus("retrying");
        const delay = Math.min(AGENT_POLL_MS * 2 ** failures, MAX_RETRY_MS);
        failures = Math.min(failures + 1, 5);
        schedule(delay);
      } finally {
        if (activeController === controller) activeController = undefined;
        inFlight = false;
      }
    };
    const onVisibility = () => {
      if (document.hidden) stop();
      else if (!inFlight && timer === undefined) {
        void refresh();
      }
    };
    if (typeof document === "undefined" || !document.hidden) {
      void refresh();
    }
    if (typeof document !== "undefined") document.addEventListener("visibilitychange", onVisibility);
    return () => {
      stopped = true;
      stop();
      if (typeof document !== "undefined") document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [input.boardId]);

  const setCursor = useCallback((point?: ProjectPresencePoint) => {
    const current = liveCursor.current;
    if (current?.x === point?.x && current?.y === point?.y) return;
    liveCursor.current = point;
    local.current = { ...local.current, cursor: point };
    if (!enabled || (typeof document !== "undefined" && document.hidden)) return;
    if (cursorTimer.current !== undefined) window.clearTimeout(cursorTimer.current);
    cursorTimer.current = window.setTimeout(() => {
      cursorTimer.current = undefined;
      if (typeof document !== "undefined" && document.hidden) return;
      void postUpdate().catch((error: unknown) => {
        if (!(error instanceof DOMException && error.name === "AbortError")) setStatus("retrying");
      });
    }, UPDATE_DEBOUNCE_MS);
  }, [enabled, postUpdate]);

  const setViewport = useCallback((viewport: Viewport) => {
    if (liveViewport.current.x === viewport.x && liveViewport.current.y === viewport.y && liveViewport.current.zoom === viewport.zoom) return;
    liveViewport.current = viewport;
    local.current = { ...local.current, viewport };
    if (typeof document !== "undefined" && document.hidden) return;
    if (viewportTimer.current !== undefined) return;
    viewportTimer.current = window.setTimeout(() => {
      viewportTimer.current = undefined;
      if (typeof document !== "undefined" && document.hidden) return;
      void postUpdate().catch(() => setStatus("retrying"));
    }, UPDATE_DEBOUNCE_MS);
  }, [postUpdate]);

  useEffect(() => () => {
    if (cursorTimer.current !== undefined) window.clearTimeout(cursorTimer.current);
    if (viewportTimer.current !== undefined) window.clearTimeout(viewportTimer.current);
  }, []);

  return useMemo(() => ({
    members: enabled ? members : [],
    agentJobs: enabled ? agentJobs : [],
    selfActorId: enabled ? selfActorId : undefined,
    status: enabled ? status : "disabled",
    setCursor,
    setViewport,
  }), [agentJobs, enabled, members, selfActorId, setCursor, setViewport, status]);
}
