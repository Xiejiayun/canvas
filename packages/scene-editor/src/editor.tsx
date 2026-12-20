import { useId, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { Box, Layers, Plus, Move, Rotate3D, Scaling, Undo2, Redo2, Copy, Trash2, Focus, Save, Download, Upload, MessageSquare, ChevronDown, PanelLeftClose, PanelRightClose, PenTool, BookmarkPlus } from 'lucide-react';
import { Euler, Quaternion } from 'three';
import { previewSelectionTranslation, resolveComponentParts, resolveNodeTransform, identityTransform, newId, type Geometry, type SceneNode, type Vec3, type MaterialPatch } from '@societas/scene-core';
import type { SceneMarker } from './host.js';
import { SceneSession } from './session.js';
import { SceneViewport, type CameraMode } from './viewport.js';
import { DEFAULT_VIEW_LIGHTING, VIEW_LIGHTING_LABELS, type ViewLightingMode } from './presentation.js';
import { SurfacePresets } from './surface-presets.js';
import { readLivingRoomExample, LIVING_ROOM_PALETTES, type LivingRoomPalette } from './examples.js';
import { CommentLayer } from './comment-layer.js';
import { ObjectTree } from './object-tree.js';
import { Numeric } from './number-field.js';
import { SpacePanel } from './space-panel.js';
import { PrecisionPanel } from './precision-panel.js';
import { SolidPanel } from './solid-panel.js';
import { InspectionTools } from './inspection-tools.js';
import { LayoutPanel, SnappingPanel } from './layout-panel.js';
import { DEFAULT_SNAP_SETTINGS } from './snapping.js';
import { ParametersPanel, ParametricBoxProperties } from './parameters-panel.js';
import { SketchPanel, ExtrusionProperties } from './sketch-panel.js';
import { RevolvePanel, RevolveProperties } from './revolve-panel.js';
import { BooleanPanel, BooleanProperties, BooleanSourceImpact } from './boolean-panel.js';
import { ComponentPanel, ComponentProperties, ComponentSourceImpact } from './component-panel.js';
import { AssemblyPanel, AssemblyInstanceProperties } from './assembly-panel.js';
import { assemblyTransformError } from './assembly-transform.js';
import { InterferencePanel } from './interference-panel.js';
import type { MeshExportReport } from '@societas/scene-core';
import { ExportReport } from './export-report.js';

const cameraLabels: Record<CameraMode, string> = { perspective: '透视', top: '顶视', front: '前视', right: '右视' };

const safe = (session: SceneSession, action: () => unknown): void => { try { const result = action(); if (result instanceof Promise) void result.catch(error => session.report(error)); } catch (error) { session.report(error); } };
function Button({ title, children, onClick, disabled = false, active = false, ariaExpanded }: { title: string; children: ReactNode; onClick: () => void; disabled?: boolean; active?: boolean; ariaExpanded?: boolean }) {
  return <button type="button" title={title} aria-label={title} disabled={disabled} aria-pressed={ariaExpanded !== undefined ? undefined : active} aria-expanded={ariaExpanded} className={`tool ${active ? 'active' : ''}`} onClick={onClick}>{children}</button>;
}
function Colour({ label, value, onCommit, disabled = false }: { label: string; value: string; onCommit(value: string): void; disabled?: boolean }) {
  const [colour, setColour] = useState(value); useEffect(() => setColour(value), [value]);
  return <label className="colour-field"><span>{label}</span><input aria-label={label} type="color" value={colour} disabled={disabled} onChange={event => setColour(event.target.value)} onBlur={() => { if (colour !== value) onCommit(colour); }}/><code>{colour.toUpperCase()}</code></label>;
}
function VectorFields({ label, value, onCommit, min }: { label: string; value: Vec3; onCommit(value: Vec3): void; min?: number }) {
  return <div className="vector"><span className="field-caption">{label}</span><div className="vector-inputs">{(['X', 'Y', 'Z'] as const).map((axis, index) => <Numeric key={axis} label={`${label} ${axis}`} value={value[index]!} min={min} step={label.includes('旋转') ? 1 : 0.01} onCommit={number => { const next = [...value] as Vec3; next[index] = number; onCommit(next); }}/>)}</div></div>;
}

function SelectionTranslation({ session }: { session: SceneSession }) {
  const [delta, setDelta] = useState<Vec3>([0, 0, 0]);
  const selected = session.state.selected;
  useEffect(() => setDelta([0, 0, 0]), [session, selected]);
  return <section><h3>整体变换</h3><VectorFields label="批量位移（米）" value={delta} onCommit={setDelta}/><button onClick={() => safe(session, () => { session.apply(previewSelectionTranslation(session.state.document, session.state.selected, delta)); setDelta([0, 0, 0]); })}>应用位移</button><p className="muted">按世界坐标整体移动；旋转和缩放以选中对象的共同边界中心为基准。父子同时选中时只变换一次，Escape 取消拖动。</p></section>;
}

function Properties({ session }: { session: SceneSession }) {
  const state = session.getSnapshot(), selected = state.selected, id = selected[0], node = id ? state.document.scene.nodes[id] : undefined;
  const [sharedMaterial, setSharedMaterial] = useState(false);
  useEffect(() => setSharedMaterial(false), [id, selected.length]);
  const run = (action: () => void) => safe(session, action), disabled = state.readOnly || state.saving || state.restoring;
  if (!node || !id) return <div className="properties"><h2>场景设置</h2><p className="muted">在视口或对象树中选择物体</p><section><h3>环境</h3><Colour label="背景" value={state.document.scene.environment.background} disabled={disabled} onCommit={background => run(() => session.apply([{ type: 'setEnvironment', patch: { background } }]))}/><Numeric label="环境光强度" value={state.document.scene.environment.ambientIntensity} min={0} disabled={disabled} onCommit={ambientIntensity => run(() => session.apply([{ type: 'setEnvironment', patch: { ambientIntensity } }]))}/><Numeric label="曝光" value={state.document.scene.environment.exposure} min={0.01} disabled={disabled} onCommit={exposure => run(() => session.apply([{ type: 'setEnvironment', patch: { exposure } }]))}/></section><div className="property-note">单位：米<br/>右手坐标系 · Y 轴朝上<br/>模型以真实尺寸编辑</div></div>;
  const transform = resolveNodeTransform(state.document, id), transformError = assemblyTransformError(state.document, id);
  const rotation = new Euler().setFromQuaternion(new Quaternion().fromArray(transform.rotation), 'XYZ');
  const angles: Vec3 = [rotation.x, rotation.y, rotation.z].map(value => value * 180 / Math.PI) as Vec3;
  const material = node.kind === 'primitive' || node.kind === 'parametric-box' || node.kind === 'extrusion' || node.kind === 'revolve' || node.kind === 'boolean' ? state.document.scene.materials[node.materialId] : node.kind === 'component-instance' ? resolveComponentParts(state.document, id)[0]?.material : undefined;
  const materialPatch = (patch: MaterialPatch) => run(() => session.apply([sharedMaterial && (node.kind === 'primitive' || node.kind === 'parametric-box' || node.kind === 'extrusion' || node.kind === 'revolve' || node.kind === 'boolean') && selected.length === 1 ? { type: 'updateSharedMaterial', materialId: node.materialId, patch } : { type: 'setMaterial', ids: selected, patch }]));
  const sharedUsers = node.kind === 'primitive' || node.kind === 'parametric-box' || node.kind === 'extrusion' || node.kind === 'revolve' || node.kind === 'boolean' ? Object.values(state.document.scene.nodes).filter(candidate => (candidate.kind === 'primitive' || candidate.kind === 'parametric-box' || candidate.kind === 'extrusion' || candidate.kind === 'revolve' || candidate.kind === 'boolean') && candidate.materialId === node.materialId).map(candidate => candidate.name) : [];
  const siblings = Object.entries(state.document.scene.nodes).filter(([candidate, entry]) => candidate !== id && entry.kind !== 'asset-node');
  return <div className="properties"><h2>{selected.length > 1 ? `已选择 ${selected.length} 个对象` : '对象属性'}</h2><fieldset disabled={disabled}>
    <label className="full-field"><span>名称</span><input aria-label="对象名称" key={`${id}-${node.name}`} defaultValue={node.name} onBlur={event => { if (event.target.value !== node.name) run(() => session.apply([{ type: 'updateNode', id, patch: { name: event.target.value } }])); }}/></label>
    <span className="node-kind">{node.kind} · {id.slice(0, 8)}</span>
    {selected.length > 1 && <SelectionTranslation session={session}/>}
    <LayoutPanel session={session}/>
    {selected.length === 1 && <><section><h3>变换</h3>{transformError && <p className="muted">装配关系已确定此对象的位置，请调整运动副的位置或角度，或先解除关系和固定。下方显示当前局部变换。</p>}<fieldset disabled={!!transformError}><VectorFields label="位置（米）" value={transform.position} onCommit={position => run(() => session.apply([{ type: 'setTransform', id, transform: { position } }]))}/><VectorFields label="旋转（度）" value={angles} onCommit={value => { const quaternion = new Quaternion().setFromEuler(new Euler(...value.map(angle => angle * Math.PI / 180) as Vec3, 'XYZ')); run(() => session.apply([{ type: 'setTransform', id, transform: { rotation: quaternion.toArray() } }])); }}/><VectorFields label="缩放" value={transform.scale} min={0.001} onCommit={scale => run(() => session.apply([{ type: 'setTransform', id, transform: { scale } }]))}/></fieldset></section>
    {node.kind === 'primitive' && <section><h3>基本体 · {node.geometry.type}</h3>{Object.entries(node.geometry).filter(([key]) => key !== 'type').map(([key, value]) => <Numeric key={key} label={({ width: '宽度', height: '高度', depth: '深度', radius: '半径', radiusTop: '顶部半径', radiusBottom: '底部半径' } as Record<string, string>)[key] ?? key} value={value as number} min={key.startsWith('radius') ? 0 : 0.001} step={0.01} onCommit={number => run(() => session.apply([{ type: 'setGeometry', id, geometry: { ...node.geometry, [key]: number } as Geometry }]))}/>)}</section>}
    {node.kind === 'parametric-box' && state.document.version !== 1 && <ParametricBoxProperties session={session} document={state.document} id={id} node={node}/>}
    {node.kind === 'extrusion' && 'sketches' in state.document.scene && state.document.version !== 1 && state.document.version !== 2 && <ExtrusionProperties session={session} document={state.document} id={id} node={node}/>}
    {node.kind === 'revolve' && (state.document.version === 4 || state.document.version === 5 || state.document.version === 6 || state.document.version === 7 || state.document.version === 8 || state.document.version === 9 || state.document.version === 10) && <RevolveProperties key={id} session={session} document={state.document} id={id} node={node}/>}
    {node.kind === 'boolean' && (state.document.version === 6 || state.document.version === 7 || state.document.version === 8 || state.document.version === 9 || state.document.version === 10) && <BooleanProperties key={id} session={session} document={state.document} id={id} node={node}/>}
    <BooleanSourceImpact session={session} id={id}/>
    {node.kind === 'component-instance' && (state.document.version === 7 || state.document.version === 8 || state.document.version === 9 || state.document.version === 10) && <ComponentProperties session={session} document={state.document} id={id} node={node}/>}
    <ComponentSourceImpact session={session} id={id}/>
    {node.kind === 'component-instance' && (state.document.version === 8 || state.document.version === 9 || state.document.version === 10) && <AssemblyInstanceProperties session={session} document={state.document} id={id}/>}
    {node.kind === 'light' && <section><h3>光源</h3>
      <label className="full-field"><span>光源类型</span><select aria-label="光源类型" value={node.light.type} onChange={event => run(() => session.apply([{ type: 'setLight', id, light: { ...node.light, type: event.target.value as 'point' | 'directional' | 'spot' } }]))}><option value="point">点光源</option><option value="directional">方向光</option><option value="spot">聚光灯</option></select></label>
      <Colour label="光源颜色" value={node.light.color} onCommit={color => run(() => session.apply([{ type: 'setLight', id, light: { ...node.light, color } }]))}/>
      <Numeric label={node.light.type === 'directional' ? '照度（lux）' : '强度（cd）'} value={node.light.intensityCandela} min={0} onCommit={intensityCandela => run(() => session.apply([{ type: 'setLight', id, light: { ...node.light, intensityCandela } }]))}/>
      {node.light.type !== 'directional' && <Numeric label="距离（米）" value={node.light.distance} min={0} onCommit={distance => run(() => session.apply([{ type: 'setLight', id, light: { ...node.light, distance } }]))}/>}
      {node.light.type === 'spot' && <Numeric label="半锥角（度）" value={(node.light.angle ?? Math.PI / 4) * 180 / Math.PI} min={0.1} max={90} step={1} onCommit={angle => run(() => session.apply([{ type: 'setLight', id, light: { ...node.light, angle: angle * Math.PI / 180 } }]))}/>}
      <label className="check-field"><input type="checkbox" checked={!!node.light.castShadow} onChange={event => run(() => session.apply([{ type: 'setLight', id, light: { ...node.light, castShadow: event.target.checked } }]))}/>投射阴影</label></section>}
    {node.kind !== 'asset-node' && <section><h3>层级</h3><label className="full-field"><span>父对象 · 保持世界变换</span><select aria-label="父对象" disabled={!!transformError} value={node.parentId ?? ''} onChange={event => run(() => session.apply([{ type: 'reparent', ids: [id], parentId: event.target.value || null }]))}><option value="">场景根节点</option>{siblings.map(([candidate, entry]) => <option key={candidate} value={candidate}>{entry.name}</option>)}</select></label></section>}</>}
    {node.kind !== 'light' && <section><h3>材质 {selected.length > 1 ? '· 选中对象' : ''}</h3><SurfacePresets onApply={materialPatch}/><Colour label="基色" value={material?.baseColor ?? (node.kind === 'asset-node' ? node.materialOverride?.baseColor : undefined) ?? '#7188b8'} onCommit={baseColor => materialPatch({ baseColor })}/><Numeric label="粗糙度" value={material?.roughness ?? (node.kind === 'asset-node' ? node.materialOverride?.roughness : undefined) ?? 0.5} min={0} max={1} step={0.05} onCommit={roughness => materialPatch({ roughness })}/><Numeric label="金属度" value={material?.metalness ?? (node.kind === 'asset-node' ? node.materialOverride?.metalness : undefined) ?? 0} min={0} max={1} step={0.05} onCommit={metalness => materialPatch({ metalness })}/>
      {(node.kind === 'primitive' || node.kind === 'parametric-box' || node.kind === 'extrusion' || node.kind === 'revolve' || node.kind === 'boolean') && selected.length === 1 && <label className="check-field"><input type="checkbox" checked={sharedMaterial} onChange={event => setSharedMaterial(event.target.checked)}/>编辑共享材质</label>}
      <p className="muted">{node.kind === 'component-instance' ? '显示首个源的材质。修改任一属性只覆盖本实例的所有零件，其他属性继续继承定义材质。' : sharedMaterial ? `受影响对象：${sharedUsers.join('、')}` : '仅修改明确选中的对象。组将展开到可编辑子节点。'}</p></section>}
  </fieldset></div>;
}

export interface EditorProps {
  session: SceneSession; markers: SceneMarker[]; showSaveAction?: boolean;
  viewportReady(viewport: SceneViewport | null): void;
  comment?: () => Promise<void>; exportFile(format: string): Promise<MeshExportReport | undefined>;
}

export function SceneEditor({ session, markers, viewportReady, comment, exportFile, showSaveAction }: EditorProps) {
  const objectsId = useId(), propertiesId = useId();
  const state = useSyncExternalStore(session.subscribe, session.getSnapshot), viewportElement = useRef<HTMLDivElement>(null), viewport = useRef<SceneViewport | null>(null);
  const fileInput = useRef<HTMLInputElement>(null), recoveryInput = useRef<HTMLInputElement>(null), migrationInput = useRef<HTMLInputElement>(null);
  const [tool, setTool] = useState<'translate' | 'rotate' | 'scale'>('translate'), [leftOpen, setLeftOpen] = useState(true), [rightOpen, setRightOpen] = useState(true), [exportMenu, setExportMenu] = useState(false), [addMenu, setAddMenu] = useState(false);
  const [cameraMode, setCameraMode] = useState<CameraMode>('perspective'), [measureOpen, setMeasureOpen] = useState(false);
  const [presentation, setPresentation] = useState(false), [exampleLoading, setExampleLoading] = useState(false);
  const [lightingMode, setLightingMode] = useState<ViewLightingMode>(DEFAULT_VIEW_LIGHTING);
  const [examplePalette, setExamplePalette] = useState<LivingRoomPalette>('linen');
  const [formEpoch, setFormEpoch] = useState(0);
  const exampleRequest = useRef(0);
  const [exportResult, setExportResult] = useState<{ report: MeshExportReport; session: SceneSession; revision: number; contextRevision: number } | null>(null);
  const exportControl = useRef<HTMLDivElement>(null), addControl = useRef<HTMLDivElement>(null);
  const adoptDialog = useRef<HTMLDialogElement>(null), adoptTrigger = useRef<HTMLButtonElement>(null);
  const glbSceneDialog = useRef<HTMLDialogElement>(null), glbSceneInput = useRef<HTMLInputElement>(null);
  const [adoptConfirmOpen, setAdoptConfirmOpen] = useState(false);
  const [pendingGlbImport, setPendingGlbImport] = useState<{ file: File; error: unknown } | null>(null);
  const [glbSceneIndex, setGlbSceneIndex] = useState('0');
  const [glbSceneError, setGlbSceneError] = useState('');
  const exportDocument = async (format: string) => {
    setExportMenu(false); setExportResult(null);
    const report = await exportFile(format);
    if (report) setExportResult({ report, session, revision: state.revision, contextRevision: state.contextRevision });
  };
  useEffect(() => {
    const dialog = adoptDialog.current;
    if (!dialog) return;
    if (adoptConfirmOpen) {
      if (!dialog.open) dialog.showModal();
    } else if (dialog.open) {
      dialog.close();
      adoptTrigger.current?.focus();
    }
  }, [adoptConfirmOpen]);
  useEffect(() => {
    const dialog = glbSceneDialog.current;
    if (!dialog) return;
    if (pendingGlbImport) {
      setGlbSceneIndex('0');
      setGlbSceneError('');
      if (!dialog.open) dialog.showModal();
      glbSceneInput.current?.focus();
    } else if (dialog.open) {
      dialog.close();
    }
  }, [pendingGlbImport]);
  useEffect(() => {
    if (!addMenu && !exportMenu) return;
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node | null;
      if (addMenu && addControl.current && !addControl.current.contains(target)) setAddMenu(false);
      if (exportMenu && exportControl.current && !exportControl.current.contains(target)) setExportMenu(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.isComposing || event.key !== 'Escape') return;
      if (addMenu) { event.preventDefault(); event.stopPropagation(); setAddMenu(false); addControl.current?.querySelector<HTMLButtonElement>('button')?.focus(); }
      else if (exportMenu) { event.preventDefault(); event.stopPropagation(); setExportMenu(false); exportControl.current?.querySelector<HTMLButtonElement>('button')?.focus(); }
    };
    const doc = session.host.eventRoot()?.ownerDocument ?? globalThis.document;
    doc.addEventListener('pointerdown', onPointerDown, true);
    doc.addEventListener('keydown', onKeyDown, true);
    return () => {
      doc.removeEventListener('pointerdown', onPointerDown, true);
      doc.removeEventListener('keydown', onKeyDown, true);
    };
  }, [addMenu, exportMenu, session]);
  useEffect(() => { if (!state.remote && adoptConfirmOpen) setAdoptConfirmOpen(false); }, [state.remote, adoptConfirmOpen]);
  const [snapping, setSnapping] = useState(DEFAULT_SNAP_SETTINGS);
  const measureToggle = useRef<HTMLButtonElement>(null);
  const closeMeasurement = () => { setMeasureOpen(false); measureToggle.current?.focus(); };
  const [drawViewport, setDrawViewport] = useState<SceneViewport | null>(null);
  const [drawing, setDrawing] = useState(false);
  const drawToggle = useRef<HTMLButtonElement>(null);
  const [compact, setCompact] = useState(false);
  const [compactPanel, setCompactPanel] = useState<'objects' | 'properties' | null>(null);
  const [viewActionsBottom, setViewActionsBottom] = useState(126);
  const viewActionsRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = viewActionsRef.current;
    if (!el) return;
    const update = () => {
      const top = el.offsetTop;
      const height = el.offsetHeight;
      if (height > 0) setViewActionsBottom(top + height + 8);
    };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(el);
    return () => observer.disconnect();
  }, [state.thumbnail, state.compare, presentation, compact]);
  const objectsPanel = useRef<HTMLElement>(null), propertiesPanel = useRef<HTMLElement>(null);
  const inspectorBody = useRef<HTMLDivElement>(null);
  const objectsToggle = useRef<HTMLButtonElement>(null), propertiesToggle = useRef<HTMLButtonElement>(null);
  const showLeft = !presentation && !drawing && (compact ? compactPanel === 'objects' : leftOpen);
  const showRight = !presentation && !drawing && (compact ? compactPanel === 'properties' : rightOpen);
  const closePanel = (panel: 'objects' | 'properties') => {
    if (compact) {
      setCompactPanel(null);
      (panel === 'objects' ? objectsToggle : propertiesToggle).current?.focus();
    } else if (panel === 'objects') setLeftOpen(false);
    else setRightOpen(false);
  };
  // A Placement may be narrow while the Canvas window is wide.
  useEffect(() => {
    const root = session.host.eventRoot(); if (!root) return;
    const observer = new ResizeObserver(entries => {setCompact((entries[0]?.contentRect.width ?? root.clientWidth) <= 760);});
    observer.observe(root); return () => observer.disconnect();
  }, [session]);
  useEffect(() => {
    if (compact && compactPanel) (compactPanel === 'objects' ? objectsPanel : propertiesPanel).current?.querySelector<HTMLButtonElement>('button')?.focus();
  }, [compact, compactPanel]);
  const writeDisabled = state.readOnly || state.saving || state.restoring;
  const disabled = writeDisabled || presentation || drawing || exampleLoading || session.hasPendingForms;
  const run = (action: () => unknown) => safe(session, action);
  const startDrawing = () => {
    if (disabled || !drawViewport || state.document.version < 3) return;
    drawViewport.cancelTransform();
    setCompactPanel(null); setMeasureOpen(false); setAddMenu(false); setExportMenu(false); setExportResult(null);
    setDrawing(true);
  };
  const finishDrawing = () => { setDrawing(false); drawToggle.current?.focus(); };
  const canSaveView = !disabled && !!drawViewport && (cameraMode === 'perspective' || state.document.version === 10);
  const saveCamera = (copy: boolean) => run(() => {
    if (!drawViewport || !canSaveView) return;
    const name = copy ? `${cameraLabels[cameraMode]} ${Object.keys(state.document.scene.views).length}` : '默认视角';
    session.apply([{ type: 'saveView', id: copy ? newId() : 'default', view: drawViewport.cameraView(name) }]);
  });
  const togglePresentation = () => {
    if (!viewport.current) return;
    viewport.current.setPresentation(!presentation);
    setPresentation(!presentation); setCompactPanel(null); setMeasureOpen(false); setAddMenu(false); setExportMenu(false);
  };
  const loadLivingRoom = () => run(async () => {
    const request = ++exampleRequest.current;
    setExampleLoading(true);
    try {
      await session.templateFromArchive(() => readLivingRoomExample(examplePalette));
      if (exampleRequest.current !== request) return;
      const view = session.state.document.scene.views['default'];
      if (view) viewport.current?.setCamera(view);
      if (viewport.current) { viewport.current.setPresentation(true); setPresentation(true); }
      setCompactPanel(null); setMeasureOpen(false);
    } finally { if (exampleRequest.current === request) setExampleLoading(false); }
  });
  useLayoutEffect(() => {
    exampleRequest.current++; setExampleLoading(false);
    setCameraMode('perspective'); setMeasureOpen(false); setPresentation(false); setDrawing(false); setLightingMode(DEFAULT_VIEW_LIGHTING);
    if (!viewportElement.current) return;
    try {
      const controller = new SceneViewport(viewportElement.current, hash => session.readAsset(hash), {
        select(id, additive) { const previous = session.state.selected; session.select(id ? additive ? previous.includes(id) ? previous.filter(value => value !== id) : [...previous, id] : [id] : []); },
        transform(operations, baseline) { if (session.state.document !== baseline) throw new Error('拖动期间场景已改变，请重试'); session.apply(operations); },
        error(error) { session.report(error); },
        gesture(active) { session.setGesturePending(active); },
        cameraChanged(mode) { setCameraMode(mode); setSnapping(previous => ({ ...previous, plane: mode === 'front' ? 'xy' : mode === 'right' ? 'yz' : 'xz' })); },
      }, state.thumbnail);
      viewport.current = controller; viewportReady(controller); setDrawViewport(controller);
      let observed = session.state;
      const unsubscribe = session.subscribe(() => {
        const next = session.state;
        if (next.document !== observed.document || next.selected !== observed.selected || next.readOnly !== observed.readOnly || next.saving !== observed.saving || next.remote !== observed.remote || next.revision !== observed.revision) controller.cancelTransform();
        observed = next;
      });
      return () => { exampleRequest.current++; unsubscribe(); viewportReady(null); controller.dispose(); viewport.current = null; setDrawViewport(null); };
    } catch (error) { session.report(new Error(`无法启动 WebGL2 视口：${error instanceof Error ? error.message : String(error)}。场景数据仍可导出为原生包。`)); }
  }, [session]);
  // Session replacement creates a new controller even when source identity is unchanged.
  useLayoutEffect(() => { if (viewport.current) void viewport.current.setDocument(state.document).catch(() => { /* viewport reports the precise failure */ }); }, [session, state.document, state.revision]);
  useEffect(() => { viewport.current?.setSelection(state.selected, !disabled); }, [session, state.selected, disabled]);
  useEffect(() => { viewport.current?.setTool(tool); }, [session, tool]);
  useEffect(() => { viewport.current?.setSnapping(snapping); }, [snapping, drawViewport]);
  useEffect(() => {
    const keydown = (event: KeyboardEvent) => {
      if (event.isComposing || !session.host.ownsKeyboard(event)) return;
      if (event.key === 'Escape' && viewport.current?.cancelTransform()) { event.preventDefault(); return; }
      if (event.key === 'Escape' && presentation) { event.preventDefault(); togglePresentation(); return; }
      if (event.key === 'Escape' && compact && compactPanel) { event.preventDefault(); closePanel(compactPanel); return; }
      if (event.key === 'Escape' && measureOpen) { event.preventDefault(); closeMeasurement(); return; }
      const target = event.target as HTMLElement | null;
      if (target?.closest('input, textarea, select, [contenteditable="true"]')) return;
      const command = event.ctrlKey || event.metaKey;
      if (command && event.key.toLowerCase() === 's') { event.preventDefault(); if (!writeDisabled && !exampleLoading && !session.hasPendingForms) run(() => session.save()); return; }
      if (command && event.key.toLowerCase() === 'z') { event.preventDefault(); if (!disabled) run(() => event.shiftKey ? session.redo() : session.undo()); return; }
      if (command && event.key.toLowerCase() === 'd') { event.preventDefault(); if (!disabled && state.selected.length) run(() => session.apply([{ type: 'duplicate', ids: state.selected }])); return; }
      if (event.key.toLowerCase() === 'f') { event.preventDefault(); viewport.current?.focus(); }
      if (disabled) return;
      if (event.key === 'Delete' || event.key === 'Backspace') { event.preventDefault(); if (state.selected.length) run(() => session.apply([{ type: 'delete', ids: state.selected }])); }
      if (!command && event.key.toLowerCase() === 'w') setTool('translate'); if (!command && event.key.toLowerCase() === 'e') setTool('rotate'); if (!command && event.key.toLowerCase() === 'r') setTool('scale');
    };
    const root = session.host.eventRoot(); if (!root) return; root.addEventListener('keydown', keydown); return () => root.removeEventListener('keydown', keydown);
  }, [session, state.selected, disabled, writeDisabled, exampleLoading, presentation, compact, compactPanel, measureOpen]);
  const add = (kind: 'box' | 'sphere' | 'cylinder' | 'plane' | 'group' | 'light') => run(() => {
    const id = newId(), materialId = newId(), transform = identityTransform(); transform.position = [0, kind === 'plane' ? 0 : 0.5, 0];
    const base = { name: ({ box: '立方体', sphere: '球体', cylinder: '圆柱', plane: '平面', group: '分组', light: '点光源' })[kind], parentId: null, order: Object.keys(state.document.scene.nodes).length, visible: true, locked: false, transform };
    let node: SceneNode;
    if (kind === 'group') node = { ...base, kind: 'group' };
    else if (kind === 'light') node = { ...base, kind: 'light', light: { type: 'point', color: '#ffffff', intensityCandela: 20, distance: 10 } };
    else { const geometry: Geometry = kind === 'box' ? { type: 'box', width: 1, height: 1, depth: 1 } : kind === 'sphere' ? { type: 'sphere', radius: 0.5 } : kind === 'plane' ? { type: 'plane', width: 1, height: 1 } : { type: 'cylinder', radiusTop: 0.5, radiusBottom: 0.5, height: 1 }; node = { ...base, kind: 'primitive', materialId, geometry }; }
    session.apply([{ type: 'createNode', id, node, ...(node.kind === 'primitive' ? { material: { name: '默认材质', type: 'standard' as const, baseColor: '#8dace0', roughness: 0.55, metalness: 0 } } : {}) }]); session.select([id]); setAddMenu(false);
  });
  const importLegacy = () => migrationInput.current?.click();
  const sections: [number, string, ReactNode][] = [
    [1, '捕捉与轴锁定', <div className="properties snapping-controls"><SnappingPanel settings={snapping} onChange={setSnapping} disabled={disabled}/></div>],
    [1, '属性与变换', <Properties session={session}/>],
    [10, '空间原型', <SpacePanel session={session} importLegacy={importLegacy}/>],
    [1, '干涉与净空', <InterferencePanel session={session} viewport={drawViewport} element={viewportElement}/>],
    [8, '装配与机构', <AssemblyPanel session={session} importLegacy={importLegacy}/>],
    [7, '组件', <ComponentPanel session={session} importLegacy={importLegacy}/>],
    [6, '布尔运算', <BooleanPanel session={session} importLegacy={importLegacy}/>],
    [4, '旋转成形', <RevolvePanel session={session} importLegacy={importLegacy}/>],
    [3, '轮廓与拉伸', <SketchPanel session={session} importLegacy={importLegacy}/>],
    [2, '参数原型', <ParametersPanel session={session} importLegacy={importLegacy}/>],
  ];
  const availableSections = sections.filter(([version]) => state.document.version >= version);
  const lightingControl = <select aria-label="观看光照" title="当前视图的光照观感，不修改文档" value={lightingMode} disabled={!drawViewport} onChange={event => run(() => {
    const mode = event.target.value as ViewLightingMode;
    if (viewport.current) { viewport.current.setLightingMode(mode); setLightingMode(mode); }
  })}>{Object.entries(VIEW_LIGHTING_LABELS).map(([mode, name]) => <option key={mode} value={mode}>{name}</option>)}</select>;
  return <div className={`scene-editor ${state.thumbnail ? 'thumbnail' : ''} ${state.compare ? 'compare' : ''}`} data-testid="scene-editor" data-presentation={presentation} data-lighting-mode={lightingMode} data-camera-mode={cameraMode} data-compact-panel={compact ? compactPanel ?? undefined : undefined} data-version={state.baseRevisionId} data-dirty={state.dirty}>
    {!state.thumbnail && !state.compare && <header className="toolbar"><div className="scene-brand"><Box size={20}/><strong>Scene</strong><span>{state.document.version === 10 ? '空间原型' : state.document.version === 9 ? '机构原型' : state.document.version === 8 ? '装配原型' : state.document.version === 7 ? '组件原型' : state.document.version === 6 ? '布尔原型' : state.document.version === 5 ? '约束原型' : state.document.version === 4 ? '旋转原型' : state.document.version === 3 ? '轮廓原型' : state.document.version === 2 ? '参数原型' : '3D 场景设计'}</span></div><div className="toolbar-tools"><div className="menu-wrap" ref={addControl}><button type="button" className="insert-button" aria-expanded={addMenu} onClick={() => { setExportMenu(false); setAddMenu(open => !open); }} disabled={disabled}><Plus size={15}/>添加<ChevronDown size={12}/></button>{addMenu && <div className="menu">{(['box', 'sphere', 'cylinder', 'plane', 'group', 'light'] as const).map(kind => <button type="button" key={kind} onClick={() => add(kind)}>{({ box: '立方体', sphere: '球体', cylinder: '圆柱 / 圆锥', plane: '平面', group: '空分组', light: '点光源' })[kind]}</button>)}</div>}</div>
        {state.document.version >= 3 && <button ref={drawToggle} type="button" className="insert-button draw-toggle" aria-label="绘制实体" title="绘制实体 · 工作面或模型表面" aria-pressed={drawing} disabled={!drawing && (disabled || !drawViewport)} onClick={drawing ? finishDrawing : startDrawing}><PenTool size={15}/><span>绘制实体</span></button>}
        <span className="divider"/><Button title="移动 W" active={tool === 'translate'} disabled={disabled} onClick={() => setTool('translate')}><Move size={17}/></Button><Button title="旋转 E" active={tool === 'rotate'} disabled={disabled} onClick={() => setTool('rotate')}><Rotate3D size={17}/></Button><Button title="缩放 R" active={tool === 'scale'} disabled={disabled} onClick={() => setTool('scale')}><Scaling size={17}/></Button><span className="divider"/><Button title="撤销 Ctrl+Z" disabled={disabled || !state.undoCount} onClick={() => run(() => session.undo())}><Undo2 size={17}/></Button><Button title="重做 Ctrl+Shift+Z" disabled={disabled || !state.redoCount} onClick={() => run(() => session.redo())}><Redo2 size={17}/></Button><Button title="聚焦选中 F" onClick={() => viewport.current?.focus()}><Focus size={17}/></Button></div><div className="toolbar-right"><Button title="导入 GLB 或原生 ZIP" disabled={disabled} onClick={() => fileInput.current?.click()}><Upload size={16}/></Button><div className="menu-wrap" ref={exportControl}><Button title="导出当前内容" disabled={drawing} active={exportMenu} ariaExpanded={exportMenu} onClick={() => { setAddMenu(false); setExportMenu(open => !open); }}><Download size={16}/></Button>{exportMenu && <div className="menu right"><button type="button" onClick={() => run(() => exportDocument('png'))}>PNG · 当前视角</button><button type="button" disabled={!!state.compatibilityError} onClick={() => run(() => exportDocument('scene'))}>原生 ZIP · 完整场景</button><button type="button" onClick={() => run(() => exportDocument('glb'))}>GLB · 仅几何与材质</button><button type="button" disabled={!!state.compatibilityError} onClick={() => run(() => exportDocument('stl'))}>二进制 STL · 毫米 / Z 向上</button></div>}</div>{showSaveAction !== false && <button type="button" className="save-button" disabled={writeDisabled || exampleLoading || session.hasPendingForms || !state.dirty && state.baseRevisionId !== null} onClick={() => run(() => session.save())}><Save size={14}/>{state.saving ? '保存中' : '保存'}</button>}</div></header>}
    {!state.thumbnail && !state.compare && !drawing && state.document.version < 10 && !state.readOnly && <div className="notice"><span>启用视口绘制、参数、草图、布尔运算、组件和装配工具。</span><button disabled={disabled} onClick={() => run(() => session.upgradeToLatest())}>启用完整建模</button></div>}
    {state.compatibilityError && <div role="status" className="notice warning">{state.compatibilityError}</div>}
    {state.readOnly && session.hasPendingForms && <div role="status" className="notice warning"><span>场景已变为只读，未应用的表单修改仍保留。</span><button onClick={() => drawing ? finishDrawing() : setFormEpoch(value => value + 1)}>放弃表单修改</button></div>}
    {exportResult?.session === session && exportResult.revision === state.revision && exportResult.contextRevision === state.contextRevision && <ExportReport report={exportResult.report} close={() => { setExportResult(null); exportControl.current?.querySelector<HTMLButtonElement>('button')?.focus(); }}/>}
    {state.draft && <div className="notice"><span>发现此浏览器的未保存草稿（基于 V{state.draft.baseRevisionId}）</span><button disabled={drawing} onClick={() => run(() => session.restoreDraft())}>恢复草稿</button><button onClick={() => run(() => session.downloadOriginalDraft())}>下载原始草稿</button></div>}
    {state.remote && <div className="notice warning"><span>发现 V{state.remote.context.revisionId}，本地修改已保留。</span><button type="button" disabled={drawing} onClick={() => run(() => session.rebase())}>将本地操作重放到最新版本</button><button type="button" disabled={drawing} onClick={() => run(() => exportFile('scene'))}>导出本地草稿</button><button type="button" disabled={drawing} ref={adoptTrigger} onClick={() => setAdoptConfirmOpen(true)}>放弃修改并加载最新版本</button></div>}
    <main className="workspace" data-drawing={drawing}>
      {!state.thumbnail && !state.compare && showLeft && <aside ref={objectsPanel} id={objectsId} className="object-panel"><div className="panel-heading"><h2>对象</h2><span>{Object.keys(state.document.scene.nodes).length}</span><Button title="收起对象树" onClick={() => closePanel('objects')}><PanelLeftClose size={15}/></Button></div><div className="tree" role="tree" aria-label="场景对象树"><ObjectTree session={session} nodes={state.document.scene.nodes} selected={state.selected} disabled={disabled}/>{!Object.keys(state.document.scene.nodes).length && <p className="muted tree-empty">场景还没有对象<br/>从上方添加基本体</p>}</div><div className="tree-actions"><Button title="分组选中对象" disabled={disabled || !state.selected.length} onClick={() => run(() => session.apply([{ type: 'group', id: newId(), ids: state.selected, name: '新分组' }]))}><Layers size={15}/></Button><Button title="复制选中对象 Ctrl+D" disabled={disabled || !state.selected.length} onClick={() => run(() => session.apply([{ type: 'duplicate', ids: state.selected }]))}><Copy size={15}/></Button><Button title="删除选中对象 Delete" disabled={disabled || !state.selected.length} onClick={() => run(() => session.apply([{ type: 'delete', ids: state.selected }]))}><Trash2 size={15}/></Button></div></aside>}
      <section className="viewport-wrapper"><div className="viewport" ref={viewportElement}/>{!state.thumbnail && !presentation && !drawing && <div className="viewport-badges"><span>{state.readOnly ? '只读 · ' : ''}{cameraLabels[cameraMode]}视图</span><span>米</span>{!state.compare && (compact || !showLeft) && <button ref={objectsToggle} aria-expanded={showLeft} aria-controls={objectsId} onClick={() => compact ? setCompactPanel(showLeft ? null : 'objects') : setLeftOpen(true)}>对象</button>}{!state.compare && (compact || !showRight) && <button ref={propertiesToggle} aria-expanded={showRight} aria-controls={propertiesId} onClick={() => compact ? setCompactPanel(showRight ? null : 'properties') : setRightOpen(true)}>属性</button>}</div>}
        {!state.thumbnail && state.compare && <div className="view-actions">{lightingControl}</div>}
        {!state.thumbnail && !state.compare && <><div className="view-actions" ref={viewActionsRef}>
          {!drawing && <>{lightingControl}<button type="button" className="presentation-toggle" aria-pressed={presentation} disabled={!drawViewport || exampleLoading || !Object.keys(state.document.scene.nodes).length} onClick={() => run(togglePresentation)}>{presentation ? '返回编辑' : '展示模式'}</button></>}
          <select className="editing-control" aria-label="工作视图" value={cameraMode} onChange={event => viewport.current?.setCameraMode(event.target.value as CameraMode)}>{Object.entries(cameraLabels).map(([mode, label]) => <option key={mode} value={mode}>{label}</option>)}</select>
          {!drawing && <>
            <select aria-label="保存的视角" defaultValue="" onChange={event => { const view = state.document.scene.views[event.target.value]; if (view) viewport.current?.setCamera(view); event.target.value = ''; }}><option value="">保存的视角</option>{Object.entries(state.document.scene.views).map(([id, view]) => <option key={id} value={id}>{view.name}</option>)}</select>
            <button type="button" className="editing-control" disabled={!canSaveView} title={cameraMode !== 'perspective' && state.document.version !== 10 ? '当前文档仅支持保存透视视角' : '替换默认视角'} onClick={() => saveCamera(false)}>保存当前视角</button>
            <button type="button" className="editing-control" disabled={!canSaveView || Object.keys(state.document.scene.views).length >= 64} title="另存为新视角" aria-label="另存为新视角" onClick={() => saveCamera(true)}><BookmarkPlus size={15}/></button>
            <button type="button" className="editing-control" ref={measureToggle} aria-expanded={measureOpen} onClick={() => setMeasureOpen(!measureOpen)}>测量</button>
          </>}
        </div>
        {measureOpen && <PrecisionPanel document={state.document} selected={state.selected} viewport={drawViewport} element={viewportElement} topOffset={viewActionsBottom} close={closeMeasurement}/>}
        {!drawing && !Object.keys(state.document.scene.nodes).length && <div className="empty-scene"><Box size={40}/><h1>构建你的第一个场景</h1><p>{state.document.version === 10 ? '设置房间、门洞和工位，检查走道并保存工作视角。' : state.document.version === 9 ? '创建组件与命名基准，用移动副或转动副构建可调机构。' : state.document.version === 8 ? '创建组件、命名基准系，再用移动副连接固定根和运动实例。' : state.document.version === 7 ? '创建可编辑实体，将选中实体定义为组件，再放置多个实例。' : state.document.version === 6 ? '创建实体，再用并集、差集或交集组合为可回改的原型。' : state.document.version === 5 ? '在右侧创建尺寸约束轮廓，再拉伸为实体。' : state.document.version === 4 ? '在右侧创建截面，再绕平面内的轴旋转成形。' : state.document.version === 3 ? '在右侧创建可编辑轮廓，再拉伸为实体。' : state.document.version === 2 ? '在右侧创建命名参数和箱体，之后可随时回改尺寸。' : '从日光客厅开始，体验材质、灯光与空间编辑。'}</p>{state.document.version >= 3 && <button className="primary" disabled={disabled || !drawViewport} onClick={startDrawing}><PenTool size={15}/>从轮廓开始绘制</button>}{state.document.version !== 1 ? <button className={state.document.version === 2 ? 'primary' : undefined} onClick={() => compact ? setCompactPanel('properties') : setRightOpen(true)}>{state.document.version === 10 ? '打开空间工具' : state.document.version === 9 ? '打开机构面板' : state.document.version === 8 ? '打开装配面板' : state.document.version === 7 ? '打开组件面板' : state.document.version === 6 ? '打开布尔工具' : state.document.version === 5 ? '打开约束工具' : state.document.version === 4 ? '打开旋转工具' : state.document.version === 3 ? '打开轮廓工具' : '打开参数工具'}</button> : <><label className="example-palette">客厅配色<select aria-label="客厅配色" value={examplePalette} disabled={disabled} onChange={event => setExamplePalette(event.target.value as LivingRoomPalette)}>{Object.entries(LIVING_ROOM_PALETTES).map(([id, label]) => <option key={id} value={id}>{label}</option>)}</select></label><button className="primary" disabled={disabled} onClick={loadLivingRoom}>{exampleLoading ? '正在载入日光客厅…' : '载入日光客厅'}</button><button disabled={disabled} onClick={() => run(() => session.template())}>载入桌面样例</button></>}<button disabled={disabled} onClick={() => fileInput.current?.click()}>导入 GLB 模型</button></div>}
        {drawViewport && <InspectionTools viewport={drawViewport} active={!presentation && !drawing}/>}
        {!drawing && <div className="viewport-hint">{cameraMode === 'perspective' ? '拖动旋转 · ' : ''}右键平移 · 滚轮缩放 · F 聚焦</div>}
        {!presentation && !drawing && state.selected.length > 0 && comment && <button className="comment-button" disabled={writeDisabled} onClick={() => run(comment)}><MessageSquare size={15}/>评论</button>}</>}
        {!state.thumbnail && !presentation && !drawing && <CommentLayer session={session} document={state.document} markers={markers} viewport={drawViewport} element={viewportElement}/>}
      </section>
      {drawing && drawViewport && <SolidPanel session={session} viewport={drawViewport} snapping={snapping} close={finishDrawing}/>}
      {/* Collapse keeps drafts mounted. Explicit discard remounts forms and releases their pending registrations. */}
      {!state.thumbnail && !state.compare && <aside key={formEpoch} hidden={!showRight} ref={propertiesPanel} id={propertiesId} className="property-panel">
        <div className="panel-heading">
          <h2>检查器</h2>
          <select aria-label="跳转到建模工具" value="" onChange={event => {
            const body = inspectorBody.current, target = body?.children.item(event.target.selectedIndex - 1);
            if (!body || !(target instanceof HTMLElement)) return;
            body.scrollTop += target.getBoundingClientRect().top - body.getBoundingClientRect().top;
            target.focus({ preventScroll: true });
          }}>
            <option disabled value="">跳转到工具</option>
            {availableSections.map(([, label]) => <option key={label}>{label}</option>)}
          </select>
          <Button title="收起属性面板" onClick={() => closePanel('properties')}><PanelRightClose size={15}/></Button>
        </div>
        <div className="inspector-body" ref={inspectorBody}>
          {availableSections.map(([, label, content]) => <div key={label} tabIndex={-1}>{content}</div>)}
        </div>
      </aside>}
    </main>
    <dialog ref={adoptDialog} className="scene-dialog" aria-labelledby="scene-adopt-title" onCancel={event => { event.preventDefault(); setAdoptConfirmOpen(false); }}>
      <h2 id="scene-adopt-title">确认加载最新版本</h2>
      <p>加载最新版本会放弃当前未保存修改。建议先导出本地草稿。</p>
      <div className="scene-dialog-actions">
        <button type="button" onClick={() => setAdoptConfirmOpen(false)}>取消</button>
        <button type="button" className="danger-button" onClick={() => { setAdoptConfirmOpen(false); run(() => session.adoptLatest()); }}>放弃修改并加载</button>
      </div>
    </dialog>
    <dialog ref={glbSceneDialog} className="scene-dialog" aria-labelledby="scene-glb-index-title" onCancel={event => { event.preventDefault(); const pending = pendingGlbImport; setPendingGlbImport(null); if (pending) session.report(pending.error); }}>
      <form onSubmit={event => {
        event.preventDefault();
        const trimmed = glbSceneIndex.trim();
        if (!/^\d+$/.test(trimmed)) { setGlbSceneError('请输入非负整数索引（例如 0）'); return; }
        const pending = pendingGlbImport;
        setPendingGlbImport(null);
        if (pending) run(() => session.importFile(pending.file, Number(trimmed)));
      }}>
        <h2 id="scene-glb-index-title">选择要导入的 GLB 场景</h2>
        <p>GLB 包含多个场景，请输入要导入的 scene 索引（从 0 开始）。</p>
        <label className="full-field">
          <span>场景索引</span>
          <input ref={glbSceneInput} type="number" min={0} step={1} inputMode="numeric" value={glbSceneIndex} onChange={event => { setGlbSceneIndex(event.target.value); setGlbSceneError(''); }}/>
        </label>
        {glbSceneError && <p className="scene-dialog-error" role="alert">{glbSceneError}</p>}
        <div className="scene-dialog-actions">
          <button type="button" onClick={() => { const pending = pendingGlbImport; setPendingGlbImport(null); if (pending) session.report(pending.error); }}>取消</button>
          <button type="submit" className="primary">导入</button>
        </div>
      </form>
    </dialog>
    {!state.thumbnail && <footer className="statusbar"><span className={`status-dot ${state.dirty ? 'dirty' : ''}`}/><span>{state.status}</span>{state.baseRevisionId !== null && <span className="version">V{state.baseRevisionId}</span>}<span className="draft-message">{state.draftMessage}</span><span>{state.selected.length ? `${state.selected.length} 个选中` : `${Object.keys(state.document.scene.nodes).length} 个对象`}</span></footer>}
    {state.error && <div role="alert" className="error-banner">
      <strong>无法完成操作</strong><span>{state.error}</span>
      {session.canRecoverAsset && <button type="button" onClick={() => recoveryInput.current?.click()}>重新选择缺失模型</button>}
      <button type="button" onClick={() => session.clearError()}>关闭错误提示</button>
    </div>}
    <input hidden ref={fileInput} aria-label="导入模型文件" type="file" accept=".glb,.zip" onChange={event => { const file = event.target.files?.[0]; event.target.value = ''; if (file) run(async () => { try { await session.importFile(file); } catch (error) { if (/multiple|多个|scene.*select|scene.*index/i.test(String(error))) { setPendingGlbImport({ file, error }); } else throw error; } }); }}/>
    <input hidden ref={recoveryInput} aria-label="恢复缺失模型文件" type="file" accept=".glb" onChange={event => { const file = event.target.files?.[0]; event.target.value = ''; if (file) run(() => session.recoverAsset(file)); }}/>
    <input hidden ref={migrationInput} aria-label={state.document.version === 10 ? "导入旧 Scene 空间副本文件" : state.document.version === 9 ? "导入旧 Scene 机构副本文件" : state.document.version === 8 ? "导入旧 Scene 装配副本文件" : state.document.version === 7 ? "导入旧 Scene 组件副本文件" : state.document.version === 6 ? "导入旧 Scene 布尔副本文件" : state.document.version === 5 ? "导入旧 Scene 约束副本文件" : state.document.version === 4 ? "导入旧 Scene 旋转副本文件" : state.document.version === 3 ? "导入旧 Scene 轮廓副本文件" : "导入旧 Scene 副本文件"} type="file" accept=".zip" onChange={event => { const file = event.target.files?.[0]; event.target.value = ''; if (file) run(() => session.importFile(file, undefined, state.document.version === 10 ? { migrateSpace: true } : state.document.version === 9 ? { migrateMechanism: true } : state.document.version === 8 ? { migrateAssembly: true } : state.document.version === 7 ? { migrateComponent: true } : state.document.version === 6 ? { migrateBoolean: true } : state.document.version === 5 ? { migrateConstraint: true } : state.document.version === 4 ? { migrateRevolve: true } : state.document.version === 3 ? { migrateSketch: true } : { migrateLegacy: true })); }}/>
  </div>;
}
