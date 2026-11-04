import type { SceneSession } from './session.js';

/** Local evidence is bound to the exact draft and observed Host context, never to permission. */
export function captureAnalysis(session: SceneSession) {
  session.assertSupportedContract();
  const { document, revision, contextRevision } = session.state;
  return { session, host: session.host, document, revision, contextRevision };
}
export type AnalysisBinding = ReturnType<typeof captureAnalysis>;

export function analysisIsCurrent(session: SceneSession, binding: AnalysisBinding): boolean {
  return binding.session === session && binding.host === session.host && binding.document === session.state.document
    && binding.revision === session.state.revision && binding.contextRevision === session.state.contextRevision
    && !session.state.compatibilityError;
}
