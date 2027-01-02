import { useCallback, useLayoutEffect, useRef } from "react";
import type { SubmissionRecoveryStore } from "./submission-recovery-store";

// React Activity disconnects effects while the account and membership are
// rechecked. Only this instance can wake its callbacks. Callers must still
// authorize the original scope before reading or presenting a result.
export function useSubmissionActivity<T extends object>(options: T, store: SubmissionRecoveryStore) {
  const current = useRef({ ...options, mounted: true });
  useLayoutEffect(() => { current.current = { ...options, mounted: true }; });
  const pauses = useRef(0);
  const waiting = useRef(new Set<() => void>());
  useLayoutEffect(() => {
    for (const resume of waiting.current) resume();
    waiting.current.clear();
    return () => {
      current.current.mounted = false;
      pauses.current = pauses.current + 1;
      store.close();
    };
  }, [store]);
  const waitUntilActive = useCallback(async () => {
    while (!current.current.mounted) await new Promise<void>(resume => waiting.current.add(resume));
  }, []);
  return { current, pauses, waitUntilActive };
}
