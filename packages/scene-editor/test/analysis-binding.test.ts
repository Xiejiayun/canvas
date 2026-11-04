import {afterEach, describe, expect, it} from 'vitest';
import {applyOperations, compileClearanceZone, createEmptySpaceDocument, identityTransform, type SpaceDocument} from '@societas/scene-core';
import {SceneSession} from '../src/session.js';
import {analysisIsCurrent, captureAnalysis} from '../src/interference-analysis.js';
import {analyzeClearanceZone} from '../src/space-analysis.js';
import type {SceneEditorHost} from '../src/host.js';

const sessions: SceneSession[] = [];
const unexpected = async (): Promise<never> => {throw new Error('Unexpected host I/O during local analysis');};
const host: SceneEditorHost = {resolveResource: unexpected, stageResource: unexpected, saveContent: unexpected, saveDraft: unexpected,
  download: unexpected, selectMarker: unexpected, eventRoot: () => null, ownsKeyboard: () => false};
const context = {placementId: 'analysis-placement', revisionId: 'saved-a', readOnly: false, title: 'Analysis'};
const chairId = 'b3100000-0000-4000-8000-000000000001', materialId = 'b3100000-0000-4000-8000-000000000002';
function fixture() {
  let document = createEmptySpaceDocument();
  const zone = compileClearanceZone(document, {name: 'Walkway', min: [0, 0, 0], size: [1, 2, 1]});
  document = applyOperations(document, [...zone.operations, {type: 'createNode', id: chairId, node: {
    kind: 'primitive', name: 'Chair', parentId: null, order: 1, visible: true, locked: false,
    transform: {...identityTransform(), position: [2, .5, .5]}, geometry: {type: 'box', width: .5, height: 1, depth: .5}, materialId,
  }, material: {name: 'Chair', type: 'standard', baseColor: '#334455', roughness: .5, metalness: 0}}]).document as SpaceDocument;
  const session = new SceneSession(host, context, document); sessions.push(session);
  return {session, document, zoneId: zone.nodeIds[0]!};
}
afterEach(() => {for (const session of sessions.splice(0)) session.dispose();});

describe('Canvas analysis evidence binding', () => {
  it('does not label a hidden physical object in a protected area as clear', async () => {
    const {session, document, zoneId} = fixture();
    expect((await analyzeClearanceZone(document, zoneId)).status).toBe('clear');
    const binding = captureAnalysis(session);
    session.apply([{type: 'setTransform', id: chairId, transform: {position: [.5, .5, .5]}}, {type: 'updateNode', id: chairId, patch: {visible: false}}]);
    const result = await analyzeClearanceZone(session.state.document as SpaceDocument, zoneId);
    expect(result.status).toBe('intrusion'); expect(result.hiddenIds).toContain(chairId);
    expect(analysisIsCurrent(session, binding)).toBe(false);
    session.undo(); expect(session.state.document).toEqual(document);
    expect(analysisIsCurrent(session, binding)).toBe(false);
  });
  it('invalidates evidence when the host changes permission or saved revision', () => {
    const {session} = fixture(), before = captureAnalysis(session);
    session.acceptExternal(session.state.document, {...context, readOnly: true});
    expect(analysisIsCurrent(session, before)).toBe(false);
    const readOnly = captureAnalysis(session);
    session.acceptExternal(session.state.document, {...context, revisionId: 'saved-b', readOnly: true});
    expect(analysisIsCurrent(session, readOnly)).toBe(false);
  });
  it('keeps evidence private to the placement session even for equal documents', () => {
    const {session, document} = fixture(), binding = captureAnalysis(session);
    const other = new SceneSession(host, {...context, placementId: 'another-placement'}, document); sessions.push(other);
    expect(analysisIsCurrent(other, binding)).toBe(false);
    expect(analysisIsCurrent(session, binding)).toBe(true);
  });
});
