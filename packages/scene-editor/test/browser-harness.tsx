/** Explicit test host: in-memory authorized resources, draft persistence and CAS. */
import React, {useRef, useState} from 'react';
import {createRoot} from 'react-dom/client';
import {createDeskDocument, createEmptyDocument, decodeDraft, type SceneDocument} from '@societas/scene-core';
import {SceneEditor, ScenePreview, type SceneEditorHandle, type SceneEditorDraft, type SceneDownload, type StageSceneResource, type ReadSceneResource} from '../src/index.js';
import {bytesBase64, readEnvelope} from '../src/draft-envelope.js';
const resources = new Map<string, Uint8Array>();
let online = true, stagedWrites = 0, resourceReads = 0, readsOffline = false, boardUndo = 0;
const stage: StageSceneResource = async request => {
  stagedWrites++; if (!online) throw new Error('test upload offline'); resources.set(`sha256:${request.sha256}`, request.bytes.slice());
  return {kind: 'canvas-resource', hash: `sha256:${request.sha256}`, mediaType: request.asset.contentType, sizeBytes: request.bytes.length};
};
const read: ReadSceneResource = async reference => {resourceReads++; if (readsOffline) throw new Error('test read offline'); const bytes = resources.get(reference.hash); if (!bytes) throw new Error('test resource absent'); return bytes.slice();};
const downloads: Array<Omit<SceneDownload, 'bytes'> & {base64: string}> = [];
const download = async (file: SceneDownload) => {downloads.push({filename: file.filename, contentType: file.contentType, base64: bytesBase64(new Uint8Array(file.bytes))});};
// Model a board-owned undo, like WorkspaceShell's handled shortcut. Suppress the
// browser's independent text-undo history after the board receives the event.
window.addEventListener('keydown', event => {if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'z') {boardUndo++; event.preventDefault();}});
function Host() {
  const [values, setValues] = useState([{content: createDeskDocument(), revisionId: 'initial-a'}, {content: createEmptyDocument(), revisionId: 'initial-b'}, {content: createEmptyDocument(), revisionId: 'initial-c'}, {content: createEmptyDocument(), revisionId: 'initial-modeling'}, {content: createEmptyDocument(), revisionId: 'initial-roundtrip'}, {content: createEmptyDocument(), revisionId: 'initial-space'}]);
  const [selected, setSelected] = useState(0), [opened, setOpened] = useState(true), [readOnly, setReadOnly] = useState(false), [error, setError] = useState(''), [tick, setTick] = useState(0);
  const ref = useRef<SceneEditorHandle>(null), drafts = useRef<Array<SceneEditorDraft | null>>([null, null, null]);
  const projection = useRef<{content: SceneDocument | null; resourceState: string} | null>(null);
  const value = values[selected]!;
  Object.assign(window, {sceneBrowserTest: {downloads, boardUndo: () => boardUndo, draft: () => ref.current?.captureDraft(), storedDraft: () => drafts.current[selected],
    value: () => values[selected], values, canClose: () => ref.current?.canClose(), projection: () => projection.current,
    document: async () => {const draft = ref.current?.captureDraft(); return draft ? (await decodeDraft(readEnvelope(draft, draft.placementId))).document : value.content;},
    export: (format: 'png' | 'glb' | 'scene' | 'stl') => ref.current?.export(format),
    setOnline: (value: boolean) => {online = value;}, stagedWrites: () => stagedWrites, setReadsOffline: (value: boolean) => {readsOffline = value;}, resourceReads: () => resourceReads,
    setReadOnly, focusNode: (id: string) => ref.current?.focusNode(id),
    clearError: () => setError(''),
    rerenderPreviewClone: () => {setValues(current => current.map((item, id) => id === selected ? {...item, content: structuredClone(item.content)} : item));},
  }});
  const switchTo = async (id: number) => {if (ref.current && !ref.current.canClose()) {setError('Finish input first'); return;} await ref.current?.flushDraft(); setError(''); setSelected(id); setOpened(true);};
  return <><nav style={{height: 50, display: 'flex', alignItems: 'center', gap: 20, padding: '0 20px'}}><strong>Canvas test host</strong>
    <button data-testid="placement-0" onClick={() => void switchTo(0)}>Placement A</button><button data-testid="placement-1" onClick={() => void switchTo(1)}>Placement B</button><button data-testid="placement-2" onClick={() => void switchTo(2)}>Placement C</button>
    <button data-testid="placement-3" onClick={() => void switchTo(3)}>Modeling</button>
    <button data-testid="placement-4" onClick={() => void switchTo(4)}>Roundtrip</button>
    <button data-testid="placement-5" onClick={() => void switchTo(5)}>Space</button>
    <button data-testid="close-editor" onClick={async () => {if (ref.current && !ref.current.canClose()) {setError('Finish input first'); return;} await ref.current?.flushDraft(); setError(''); setOpened(false);}}>Close</button>
    <button data-testid="reopen-editor" onClick={() => setOpened(true)}>Reopen</button><input data-testid="outside-input" placeholder="Board input"/><span data-testid="host-error">{error}</span><span>{tick}</span></nav>
    <div style={{height: 'calc(100vh - 50px)'}}>{opened ? <SceneEditor key={selected} ref={ref} {...value} placementId={`placement-${selected}`} title="Canvas native Scene" readOnly={readOnly}
      initialDraft={drafts.current[selected]} resolveResource={read} stageResource={stage} download={download}
      onSave={async (content, context) => {if (context.baseRevisionId !== values[selected]!.revisionId) throw new Error('test CAS conflict'); const revisionId = crypto.randomUUID(); setValues(current => current.map((value, id) => id === selected ? {content, revisionId} : value)); return {revisionId};}}
      onDraftChange={(content, context) => {projection.current = {content, resourceState: context.resourceState}; drafts.current[selected] = context.draft; localStorage.setItem(`scene-test-draft-${selected}`, JSON.stringify(context.draft)); setTick(value => value + 1);}}
      onError={error => setError(error.message)}/>
      : <ScenePreview {...value} placementId={`placement-${selected}`} resolveResource={read} onError={error => setError(error.message)}/>}</div></>;
}
createRoot(document.getElementById('root')!).render(<Host/>);
