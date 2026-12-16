/** Explicit test host: in-memory authorized resources, local test drafts and CAS. */
import React, {useRef, useState} from 'react';
import {createRoot} from 'react-dom/client';
import {materializePosterContent, type PosterContent, type PosterResourceRef, type PosterResourceWrite} from '@societas/poster-core';
import {PosterEditor, PosterPreview, exportPosterContent, PosterExportReviewRequiredError, type PosterEditorDraft, type PosterEditorHandle, type PosterDownload} from '../src/index.js';
import {prepareTemplate} from '../src/template-loader.js';
import {bytesBase64} from '../src/builtin-assets.js';
const resources = new Map<string, Uint8Array>();
let online = true, stagedWrites = 0, readsOffline = false, resourceReads = 0, releaseLoading: (() => void) | null = null, pendingLoading: Promise<void> | null = null;
const digest = crypto.subtle.digest.bind(crypto.subtle);
Object.defineProperty(crypto.subtle, 'digest', {value: async (algorithm: AlgorithmIdentifier, data: BufferSource) => {if (pendingLoading) await pendingLoading; return digest(algorithm, data);}});
const stage = async (request: PosterResourceWrite): Promise<PosterResourceRef> => {
  stagedWrites++;
  if (!online) throw new Error('test upload offline');
  resources.set(`sha256:${request.sha256}`, request.bytes.slice());
  return {kind: 'canvas-resource', hash: `sha256:${request.sha256}`, mediaType: request.resource.metadata.mediaType, sizeBytes: request.bytes.length};
};
const read = async (reference: PosterResourceRef) => {resourceReads++; if (readsOffline) throw new Error('test resource read offline'); const bytes = resources.get(reference.hash); if (!bytes) throw new Error('test resource missing'); return bytes.slice();};
const template = await prepareTemplate('atelier-editorial-set', 4);
const original = await materializePosterContent(template.scene, template.assets, stage);
const downloads: Array<Omit<PosterDownload, 'bytes'> & {base64: string}> = [];
const download = async (file: PosterDownload) => {downloads.push({filename: file.filename, contentType: file.contentType, base64: bytesBase64(new Uint8Array(file.bytes))});};
let boardUndo = 0, hostEscapes = 0;
window.addEventListener('keydown', event => {if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'z') boardUndo++;});
function Host() {
  const [values, setValues] = useState<Array<{content: PosterContent; revisionId: string}>>(() => [0, 1].map(id => JSON.parse(localStorage.getItem(`poster-test-content-${id}`) ?? 'null') ?? {content: original, revisionId: `initial-${id}`}));
  const [selected, setSelected] = useState(0), [opened, setOpened] = useState(true), [error, setError] = useState(''), [tick, setTick] = useState(0), [previewWidth, setPreviewWidth] = useState(280);
  const ref = useRef<PosterEditorHandle>(null), drafts = useRef<Array<PosterEditorDraft | null>>([0, 1].map(id => JSON.parse(localStorage.getItem(`poster-test-draft-${id}`) ?? 'null')));
  const projection = useRef<{content: PosterContent | null; resourceState: string} | null>(null);
  Object.assign(window, {posterBrowserTest: {downloads, boardUndo: () => boardUndo, hostEscapes: () => hostEscapes, draft: () => ref.current?.captureDraft(), storedDraft: () => drafts.current[selected], value: () => values[selected], values, canClose: () => ref.current?.canClose(),
    setOnline: (value: boolean) => {online = value;}, stagedWrites: () => stagedWrites, projection: () => projection.current,
    setReadsOffline: (value: boolean) => {readsOffline = value;}, resourceReads: () => resourceReads,
    pauseLoading: () => {pendingLoading = new Promise(resolve => {releaseLoading = resolve;});}, resumeLoading: () => {pendingLoading = null; releaseLoading?.(); releaseLoading = null;},
    setPreviewWidth,
    exportContent: (content: PosterContent, options: Parameters<typeof exportPosterContent>[2]) => exportPosterContent(content, read, options),
    isReviewRequiredError: (err: unknown) => err instanceof PosterExportReviewRequiredError ? err.code : null,
  }});
  const value = values[selected];
  return <><nav className="native-artifact-host__toolbar" style={{height: 50, display: 'flex', alignItems: 'center', gap: 20, padding: '0 20px'}}><strong>Canvas test host</strong><button data-testid="placement-0" onClick={async () => {if (!ref.current?.canClose()) return; await ref.current?.flushDraft(); setSelected(0); setOpened(true);}}>Placement A</button><button data-testid="placement-1" onClick={async () => {if (!ref.current?.canClose()) return; await ref.current?.flushDraft(); setSelected(1); setOpened(true);}}>Placement B</button><button data-testid="close-editor" onClick={async () => {if (!ref.current?.canClose()) {setError('Finish local input first'); return;} await ref.current?.flushDraft(); setOpened(false);}}>Close</button><button data-testid="reopen-editor" onClick={() => setOpened(true)}>Reopen</button><input data-testid="outside-input" placeholder="Board input"/><span data-testid="host-error">{error}</span><span data-testid="draft-count">{tick}</span></nav>
    <div style={{height: 'calc(100vh - 50px)'}} onKeyDown={event => {if (event.key === 'Escape' && !event.defaultPrevented) hostEscapes++;}}>{opened ? <PosterEditor key={selected} ref={ref} placementId={`placement-${selected}`} content={value.content} revisionId={value.revisionId} title="Canvas native Poster"
      resolveResource={read} stageResource={stage} initialDraft={drafts.current[selected]} download={download}
      onSave={async (content, context) => {
        if (context.baseRevisionId !== values[selected].revisionId) throw new Error('CAS conflict');
        const revisionId = crypto.randomUUID(); const next = {content, revisionId};
        localStorage.setItem(`poster-test-content-${selected}`, JSON.stringify(next)); setValues(current => current.map((value, id) => id === selected ? next : value)); return {revisionId};
      }}
      onDraftChange={(content, context) => {projection.current = {content, resourceState: context.resourceState}; drafts.current[selected] = context.cleared ? null : context.draft; localStorage.setItem(`poster-test-draft-${selected}`, JSON.stringify(drafts.current[selected])); setTick(value => value + 1);}}
      onError={error => setError(error.message)}/>
      : <PosterPreview {...value} placementId={`placement-${selected}`} resolveResource={read} width={previewWidth}/>}</div></>;
}
createRoot(document.getElementById('root')!).render(<Host/>);
