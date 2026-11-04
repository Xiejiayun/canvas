import React, {forwardRef, useEffect, useImperativeHandle, useRef, useState} from 'react';
import {exportNative, exportSceneStl, ownBuffer, SCENE_LIMITS, type MeshExportReport, type SceneDocument} from '@societas/scene-core';
import {SceneEditor as Editor} from './editor.js';
import {SceneSession} from './session.js';
import {SceneViewport} from './viewport.js';
import type {ReadSceneResource, SceneChangeContext, SceneContext, SceneDownload, SceneDraftContext, SceneEditorDraft, SceneEditorHost, SceneMarker, StageSceneResource} from './host.js';
import './styles.css';
import './canvas-host.css';

export interface SceneEditorProps {
  content: SceneDocument; revisionId: string; placementId: string; title?: string; readOnly?: boolean; active?: boolean;
  initialDraft?: SceneEditorDraft | null;
  /** False when the host supplies Save; keyboard and ref saves remain available. */
  showSaveAction?: boolean;
  resolveResource: ReadSceneResource; stageResource: StageSceneResource;
  onSave(content: SceneDocument, context: SceneChangeContext): Promise<{revisionId: string}>;
  onDraftChange(content: SceneDocument | null, context: SceneDraftContext): Promise<void> | void;
  onDirtyChange?(dirty: boolean): void;
  onSelectionChange?(selection: {nodeIds: string[]}): void;
  onComment?(selection: {nodeIds: string[]; revisionId: string}): Promise<void>;
  markers?: SceneMarker[];
  onMarkerSelect?(id: string): Promise<void>;
  download?(file: SceneDownload): Promise<void>;
  onError?(error: Error): void;
}
export interface SceneEditorHandle {
  save(): Promise<void>; flushDraft(): Promise<void>; captureDraft(): SceneEditorDraft | null; canClose(): boolean;
  export(format: 'png' | 'glb' | 'stl' | 'scene'): Promise<void>;
  focusNode(nodeId: string): boolean;
}
const errorOf = (value: unknown) => value instanceof Error ? value : new Error(String(value));
const pendingField = (target: EventTarget): boolean => target instanceof HTMLTextAreaElement || target instanceof HTMLInputElement && ['text', 'number', 'color'].includes(target.type) || target instanceof HTMLElement && target.isContentEditable;
const contextOf = (props: SceneEditorProps): SceneContext => ({placementId: props.placementId, revisionId: props.revisionId, readOnly: !!props.readOnly, title: props.title ?? 'Scene'});
function filename(name: string, extension: string): string {return `${[...name].map(char => char.charCodeAt(0) < 32 || /[<>:"/\\|?*]/.test(char) ? '_' : char).join('').slice(0, 100) || 'Scene'}.${extension}`;}
async function browserDownload(file: SceneDownload): Promise<void> {
  const url = URL.createObjectURL(new Blob([file.bytes], {type: file.contentType}));
  try {const link = document.createElement('a'); link.href = url; link.download = file.filename; link.style.display = 'none'; document.body.append(link); link.click(); link.remove(); await new Promise(resolve => setTimeout(resolve, 1000));}
  finally {URL.revokeObjectURL(url);}
}

interface Loaded {placementId: string; session: SceneSession; host: SceneEditorHost; exportFile(format: string): Promise<MeshExportReport | undefined>}
const SceneSurface = forwardRef<SceneEditorHandle, SceneEditorProps & {thumbnail?: boolean}>(function SceneSurface(props, ref) {
  const currentProps = useRef(props); currentProps.current = props;
  const root = useRef<HTMLDivElement>(null), viewport = useRef<SceneViewport | null>(null), ready = useRef<Loaded | null>(null);
  const [loaded, setLoaded] = useState<Loaded | null>(null), [error, setError] = useState('');
  const boundSession = () => ready.current?.placementId === props.placementId ? ready.current : null;
  useImperativeHandle(ref, () => ({
    save: async () => {const current = boundSession(); if (!current) throw new Error('Scene 尚未载入'); await current.session.save();},
    flushDraft: async () => {await boundSession()?.session.backup();},
    captureDraft: () => boundSession()?.session.captureDraft() ?? (props.initialDraft ? {...props.initialDraft} : null),
    canClose: () => {const session = boundSession()?.session; return !session || !session.pendingInput && !session.state.saving && !session.state.restoring;},
    export: async format => {const current = boundSession(); if (!current) throw new Error('Scene 尚未载入'); await current.exportFile(format);},
    focusNode: nodeId => {const session = boundSession()?.session; if (!session?.state.document.scene.nodes[nodeId]) return false; session.select([nodeId]); return viewport.current?.focus([nodeId]) ?? false;},
  }));
  useEffect(() => {
    const initial = currentProps.current, placementId = initial.placementId;
    const bound = () => currentProps.current.placementId === placementId ? currentProps.current : initial;
    let closed = false, initialized = false, session: SceneSession | undefined, unsubscribe: (() => void) | undefined;
    const fail = (reason: unknown) => {const error = errorOf(reason); if (!closed) setError(error.message); bound().onError?.(error);};
    const host: SceneEditorHost = {
      resolveResource: reference => bound().resolveResource(reference), stageResource: request => bound().stageResource(request),
      saveContent: (content, context) => bound().onSave(content, context), saveDraft: async (content, context) => {await bound().onDraftChange(content, context);},
      download: file => (bound().download ?? browserDownload)(file),
      selectMarker: async id => {if (!bound().onMarkerSelect) throw new Error('宿主未提供评论打开接口'); await bound().onMarkerSelect!(id);},
      eventRoot: () => root.current,
      ownsKeyboard: event => !closed && !initial.thumbnail && bound().active !== false && !!root.current?.contains(event.target as Node),
    };
    setError(''); setLoaded(null);
    void (async () => {
      session = new SceneSession(host, contextOf(initial), initial.content, {thumbnail: initial.thumbnail, initialDraft: initial.initialDraft});
      if (initial.initialDraft) try {await session.restoreDraft();} catch (reason) {if (!closed) fail(reason);}
      if (closed) return;
      initialized = true;
      const current: Loaded = {placementId, session, host, exportFile: async format => {
        const capturedSession = current.session, capturedViewport = viewport.current;
        if (closed || capturedSession.pendingInput) throw new Error('请完成输入并保持场景打开，再导出');
        capturedSession.assertSupportedContract();
        const capturedDocument = capturedSession.state.document, capturedContext = capturedSession.state.contextRevision;
        let bytes: Uint8Array, extension: string, contentType: string, report: MeshExportReport | undefined;
        if (format === 'scene' || format === 'zip') {bytes = await exportNative(capturedSession.state.document, hash => capturedSession.readAsset(hash)); extension = 'scene.zip'; contentType = 'application/zip';}
        else if (format === 'png') {if (!capturedViewport) throw new Error('WebGL2 不可用，无法导出 PNG'); bytes = await capturedViewport.png(); extension = 'png'; contentType = 'image/png';}
        else if (format === 'glb') {if (!capturedViewport) throw new Error('模型视口尚未载入'); ({bytes, report} = await capturedViewport.glbWithReport()); extension = 'glb'; contentType = 'model/gltf-binary';}
        else if (format === 'stl') {({bytes, report} = exportSceneStl(capturedDocument)); extension = 'stl'; contentType = 'model/stl';}
        else throw new Error(`不支持的导出格式：${format}`);
        if (closed || ready.current !== current) throw new Error('导出期间场景已关闭或切换');
        if (capturedSession.state.document !== capturedDocument || capturedSession.state.contextRevision !== capturedContext) throw new Error('导出期间场景已变化，请重新导出');
        if (bytes.length > SCENE_LIMITS.downloadBytes) throw new Error('导出产物超过 16 MiB 上限；场景数据已保留');
        await host.download({filename: filename(bound().title ?? 'Scene', extension), contentType, bytes: ownBuffer(bytes)});
        return report;
      }};
      ready.current = current;
      let selected = '', dirty = session.state.dirty;
      unsubscribe = session.subscribe(() => {
        const state = current.session.state, selection = JSON.stringify(state.selected);
        if (selection !== selected) {selected = selection; bound().onSelectionChange?.({nodeIds: [...state.selected]});}
        if (state.dirty !== dirty) {dirty = state.dirty; bound().onDirtyChange?.(dirty);}
      });
      bound().onDirtyChange?.(dirty); setLoaded(current);
    })().catch(reason => {if (!closed) fail(reason);});
    return () => {
      closed = true; unsubscribe?.(); if (ready.current?.session === session) ready.current = null;
      // No new snapshot may replace the original before restore has completed.
      if (session && initialized) {const closing = session; void closing.backup().catch(fail).finally(() => closing.dispose());}
      else session?.dispose();
    };
  }, [props.placementId, props.thumbnail]);
  useEffect(() => {
    if (!loaded || loaded.placementId !== props.placementId) return;
    try {loaded.session.acceptExternal(props.content, contextOf(props));}
    catch (reason) {const error = errorOf(reason); setError(error.message); props.onError?.(error);}
  }, [loaded, props.content, props.revisionId, props.readOnly, props.title, props.placementId]);
  const visible = loaded?.placementId === props.placementId ? loaded : null;
  return <div ref={root} className={`canvas-scene-editor nodrag nopan nowheel${props.thumbnail ? ' canvas-scene-preview' : ''}`} tabIndex={0}
    data-keyboard-owner={!props.thumbnail && props.active !== false ? 'scene' : undefined} data-editor-active={!props.thumbnail && props.active !== false}
    onPointerDown={event => {if (!(event.target instanceof HTMLElement && event.target.closest('input,textarea,select,button,[contenteditable=true]'))) root.current?.focus({preventScroll: true}); event.stopPropagation();}}
    onInputCapture={event => {if (visible && pendingField(event.target)) visible.session.pendingInput = true;}} onCompositionStartCapture={() => {if (visible) visible.session.pendingInput = true;}}
    onBlurCapture={() => {if (visible) visible.session.pendingInput = false;}}
    onKeyDown={event => {if (!props.thumbnail && props.active !== false) event.stopPropagation();}} onWheel={event => event.stopPropagation()}>
    {error && <div role="alert" className="scene-host-error">{error}</div>}
    {visible ? <Editor session={visible.session} markers={props.markers ?? []} viewportReady={value => {viewport.current = value;}} exportFile={visible.exportFile} showSaveAction={props.showSaveAction}
      comment={props.onComment ? async () => {const session = visible.session, ids = [...session.state.selected]; await session.save(); await props.onComment?.({nodeIds: ids, revisionId: session.state.baseRevisionId});} : undefined}/>
      : !error && <div role="status">正在载入 Scene…</div>}
  </div>;
});
export const SceneEditor = forwardRef<SceneEditorHandle, SceneEditorProps>(function SceneEditor(props, ref) {return <SceneSurface {...props} ref={ref}/>;});
export interface ScenePreviewProps {content: SceneDocument; revisionId: string; placementId: string; resolveResource: ReadSceneResource; onError?(error: Error): void}
export function ScenePreview(props: ScenePreviewProps) {
  return <SceneSurface {...props} thumbnail readOnly active={false} stageResource={async () => {throw new Error('预览不可上传资源');}}
    onSave={async () => {throw new Error('预览不可保存版本');}} onDraftChange={() => {throw new Error('预览不可写草稿');}}/>;
}
