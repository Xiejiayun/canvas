import {useLayoutEffect, useRef} from 'react';
import type {SceneSession} from './session.js';

/** Multi-field edits remain pending after blur until explicitly applied/reset. */
export function usePendingForm(session: SceneSession, dirty: boolean): void {
  const owner = useRef({});
  useLayoutEffect(() => {
    const identity = owner.current;
    session.setPendingForm(identity, dirty);
    return () => session.setPendingForm(identity, false);
  }, [session, dirty]);
}
