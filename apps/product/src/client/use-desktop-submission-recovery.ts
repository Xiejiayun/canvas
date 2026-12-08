import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { DesktopGenerationRecord } from "../../../desktop/src/shared/generation-recovery";

export function useDesktopSubmissionRecovery(accountId: string | null, activeSessionId: string | undefined, revision: string) {
  const context = useRef({ accountId, activeSessionId });
  const request = useRef(0);
  const [state, setState] = useState<{ accountId: string | null; records: DesktopGenerationRecord[]; unreadable: number; message?: string }>({ accountId, records: [], unreadable: 0 });
  useLayoutEffect(() => { context.current = { accountId, activeSessionId }; request.current++; }, [accountId, activeSessionId]);
  const refresh = useCallback(async () => {
    const bridge = window.canvasDesktop;
    if (bridge?.models.retainedGeneration?.deliver === undefined) return;
    const scope = context.current, epoch = ++request.current;
    try {
      const sessions = (await bridge.sessions.list()).filter(session => (scope.accountId === null || session.accountId === scope.accountId) && (scope.activeSessionId === undefined || session.sessionId === scope.activeSessionId));
      const listed = await Promise.all(sessions.map(session => bridge.models.retainedGeneration!.list({ sessionId: session.sessionId })));
      if (epoch !== request.current || scope !== context.current) return;
      setState({ accountId: scope.accountId, records: listed.flatMap(list => list.records).filter(record => record.delivery === undefined), unreadable: listed.reduce((count, list) => count + list.unreadable, 0) });
    } catch (error) {
      if (epoch === request.current && scope === context.current) setState(previous => ({ accountId: scope.accountId, records: previous.accountId === scope.accountId ? previous.records : [], unreadable: previous.accountId === scope.accountId ? previous.unreadable : 0, message: error instanceof Error ? error.message : "本机提交暂时无法读取，原记录仍保留。" }));
    }
  }, []);
  useEffect(() => {
    const counter = request;
    void refresh();
    return () => { counter.current++; };
  }, [accountId, activeSessionId, revision, refresh]);
  const records = state.accountId === accountId ? state.records.filter(record => activeSessionId === undefined || record.scope.sessionId === activeSessionId) : [];
  const hasStarted = records.some(record => record.state === "started");
  useEffect(() => {
    if (!hasStarted) return;
    let active = true;
    let inFlight = false;
    let timer: number | undefined;
    let failures = 0;
    const schedule = (delayMs: number) => {
      if (!active || (typeof document !== "undefined" && document.hidden)) return;
      if (timer !== undefined) window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        timer = undefined;
        void tick();
      }, delayMs);
    };
    const tick = async () => {
      if (!active || inFlight || (typeof document !== "undefined" && document.hidden)) return;
      inFlight = true;
      try {
        await refresh();
        failures = 0;
        schedule(3_000);
      } catch {
        const delay = Math.min(3_000 * 2 ** failures, 30_000);
        failures = Math.min(failures + 1, 5);
        schedule(delay);
      } finally {
        inFlight = false;
      }
    };
    const onVisibility = () => {
      if (!active) return;
      if (document.hidden) {
        if (timer !== undefined) {
          window.clearTimeout(timer);
          timer = undefined;
        }
      } else if (!inFlight && timer === undefined) {
        void tick();
      }
    };
    if (typeof document === "undefined" || !document.hidden) schedule(3_000);
    if (typeof document !== "undefined") document.addEventListener("visibilitychange", onVisibility);
    return () => {
      active = false;
      if (timer !== undefined) window.clearTimeout(timer);
      if (typeof document !== "undefined") document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [hasStarted, refresh]);
  return { records, refresh, unreadable: state.accountId === accountId ? state.unreadable : 0, message: state.accountId === accountId ? state.message : undefined };
}
