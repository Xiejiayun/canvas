import { useId, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { Box, Layers, Plus, Move, Rotate3D, Scaling, Undo2, Redo2, Copy, Trash2, Focus, Save, Download, Upload, MessageSquare, ChevronDown, PanelLeftClose, PanelRightClose } from 'lucide-react';
import { Euler, Quaternion } from 'three';
import { identityTransform, newId, type Geometry, type SceneNode, type Vec3, type MaterialPatch } from '@societas/scene-core';
import type { SceneMarker } from './host.js';
import { SceneSession } from './session.js';
import { SceneViewport } from './viewport.js';
import { CommentLayer } from './comment-layer.js';
import { ObjectTree } from './object-tree.js';

const safe = (session: SceneSession, action: () => unknown): void => { try { const result = action(); if (result instanceof Promise) void result.catch(error => session.report(error)); } catch (error) { session.report(error); } };
function Button({ title, children, onClick, disabled = false, active = false }: { title: string; children: ReactNode; onClick: () => void; disabled?: boolean; active?: boolean }) {
  return <button type="button" title={title} aria-label={title} disabled={disabled} aria-pressed={active} className={`tool ${active ? 'active' : ''}`} onClick={onClick}>{children}</button>;
}
function Numeric({ label, value, onCommit, min, max, step = 0.1, disabled = false }: { label: string; value: number; onCommit(value: number): void; min?: number; max?: number; step?: number; disabled?: boolean }) {
  const [text, setText] = useState(String(Number(value.toFixed(5))));
  useEffect(() => setText(String(Number(value.toFixed(5)))), [value]);
  const commit = () => { const number = Number(text); if (text.trim() && Number.isFinite(number) && (min === undefined || number >= min) && (max === undefined || number <= max)) { if (number !== value) onCommit(number); } else setText(String(value)); };
  return <label className="number-field"><span>{label}</span><input aria-label={label} type="number" step={step} min={min} max={max} value={text} disabled={disabled} onChange={event => setText(event.target.value)} onBlur={commit} onKeyDown={event => { if (event.key === 'Enter' && !event.nativeEvent.isComposing) event.currentTarget.blur(); }}/></label>;
}
function Colour({ label, value, onCommit, disabled = false }: { label: string; value: string; onCommit(value: string): void; disabled?: boolean }) {
  const [colour, setColour] = useState(value); useEffect(() => setColour(value), [value]);
  return <label className="colour-field"><span>{label}</span><input aria-label={label} type="color" value={colour} disabled={disabled} onChange={event => setColour(event.target.value)} onBlur={() => { if (colour !== value) onCommit(colour); }}/><code>{colour.toUpperCase()}</code></label>;
}
function VectorFields({ label, value, onCommit, min }: { label: string; value: Vec3; onCommit(value: Vec3): void; min?: number }) {
  return <div className="vector"><span className="field-caption">{label}</span><div className="vector-inputs">{(['X', 'Y', 'Z'] as const).map((axis, index) => <Numeric key={axis} label={`${label} ${axis}`} value={value[index]!} min={min} step={label.includes('旋转') ? 1 : 0.01} onCommit={number => { const next = [...value] as Vec3; next[index] = number; onCommit(next); }}/>)}</div></div>;
}

function Properties({ session }: { session: SceneSession }) {
  const state = session.getSnapshot(), selected = state.selected, id = selected[0], node = id ? state.document.scene.nodes[id] : undefined;
  const [sharedMaterial, setSharedMaterial] = useState(false);
  useEffect(() => setSharedMaterial(false), [id, selected.length]);
  const run = (action: () => void) => safe(session, action), disabled = state.readOnly || state.saving || state.restoring;
  if (!node || !id) return <div className="properties"><h2>场景设置</h2><p className="muted">在视口或对象树中选择物体</p><section><h3>环境</h3><Colour label="背景" value={state.document.scene.environment.background} disabled={disabled} onCommit={background => run(() => session.apply([{ type: 'setEnvironment', patch: { background } }]))}/><Numeric label="环境光强度" value={state.document.scene.environment.ambientIntensity} min={0} disabled={disabled} onCommit={ambientIntensity => run(() => session.apply([{ type: 'setEnvironment', patch: { ambientIntensity } }]))}/><Numeric label="曝光" value={state.document.scene.environment.exposure} min={0.01} disabled={disabled} onCommit={exposure => run(() => session.apply([{ type: 'setEnvironment', patch: { exposure } }]))}/></section><div className="property-note">单位：米<br/>右手坐标系 · Y 轴朝上<br/>模型以真实尺寸编辑</div></div>;
  const rotation = new Euler().setFromQuaternion(new Quaternion().fromArray(node.transform.rotation), 'XYZ');
  const angles: Vec3 = [rotation.x, rotation.y, rotation.z].map(value => value * 180 / Math.PI) as Vec3;
  const material = node.kind === 'primitive' ? state.document.scene.materials[node.materialId] : undefined;
  const materialPatch = (patch: MaterialPatch) => run(() => session.apply([sharedMaterial && node.kind === 'primitive' && selected.length === 1 ? { type: 'updateSharedMaterial', materialId: node.materialId, patch } : { type: 'setMaterial', ids: selected, patch }]));
  const sharedUsers = node.kind === 'primitive' ? Object.values(state.document.scene.nodes).filter(candidate => candidate.kind === 'primitive' && candidate.materialId === node.materialId).map(candidate => candidate.name) : [];
  const siblings = Object.entries(state.document.scene.nodes).filter(([candidate, entry]) => candidate !== id && entry.kind !== 'asset-node');
  return <div className="properties"><h2>{selected.length > 1 ? `已选择 ${selected.length} 个对象` : '对象属性'}</h2><fieldset disabled={disabled}>
    <label className="full-field"><span>名称</span><input aria-label="对象名称" key={`${id}-${node.name}`} defaultValue={node.name} onBlur={event => { if (event.target.value !== node.name) run(() => session.apply([{ type: 'updateNode', id, patch: { name: event.target.value } }])); }}/></label>
    <span className="node-kind">{node.kind} · {id.slice(0, 8)}</span>
    {selected.length === 1 && <><section><h3>变换</h3><VectorFields label="位置（米）" value={node.transform.position} onCommit={position => run(() => session.apply([{ type: 'setTransform', id, transform: { position } }]))}/><VectorFields label="旋转（度）" value={angles} onCommit={value => { const quaternion = new Quaternion().setFromEuler(new Euler(...value.map(angle => angle * Math.PI / 180) as Vec3, 'XYZ')); run(() => session.apply([{ type: 'setTransform', id, transform: { rotation: quaternion.toArray() } }])); }}/><VectorFields label="缩放" value={node.transform.scale} min={0.001} onCommit={scale => run(() => session.apply([{ type: 'setTransform', id, transform: { scale } }]))}/></section>
    {node.kind === 'primitive' && <section><h3>基本体 · {node.geometry.type}</h3>{Object.entries(node.geometry).filter(([key]) => key !== 'type').map(([key, value]) => <Numeric key={key} label={({ width: '宽度', height: '高度', depth: '深度', radius: '半径', radiusTop: '顶部半径', radiusBottom: '底部半径' } as Record<string, string>)[key] ?? key} value={value as number} min={key.startsWith('radius') ? 0 : 0.001} step={0.01} onCommit={number => run(() => session.apply([{ type: 'setGeometry', id, geometry: { ...node.geometry, [key]: number } as Geometry }]))}/>)}</section>}
    {node.kind === 'light' && <section><h3>光源</h3>
      <label className="full-field"><span>光源类型</span><select aria-label="光源类型" value={node.light.type} onChange={event => run(() => session.apply([{ type: 'setLight', id, light: { ...node.light, type: event.target.value as 'point' | 'directional' | 'spot' } }]))}><option value="point">点光源</option><option value="directional">方向光</option><option value="spot">聚光灯</option></select></label>
      <Colour label="光源颜色" value={node.light.color} onCommit={color => run(() => session.apply([{ type: 'setLight', id, light: { ...node.light, color } }]))}/>
      <Numeric label={node.light.type === 'directional' ? '照度（lux）' : '强度（cd）'} value={node.light.intensityCandela} min={0} onCommit={intensityCandela => run(() => session.apply([{ type: 'setLight', id, light: { ...node.light, intensityCandela } }]))}/>
      {node.light.type !== 'directional' && <Numeric label="距离（米）" value={node.light.distance} min={0} onCommit={distance => run(() => session.apply([{ type: 'setLight', id, light: { ...node.light, distance } }]))}/>}
      {node.light.type === 'spot' && <Numeric label="半锥角（度）" value={(node.light.angle ?? Math.PI / 4) * 180 / Math.PI} min={0.1} max={90} step={1} onCommit={angle => run(() => session.apply([{ type: 'setLight', id, light: { ...node.light, angle: angle * Math.PI / 180 } }]))}/>}
      <label className="check-field"><input type="checkbox" checked={!!node.light.castShadow} onChange={event => run(() => session.apply([{ type: 'setLight', id, light: { ...node.light, castShadow: event.target.checked } }]))}/>投射阴影</label></section>}
    {node.kind !== 'asset-node' && <section><h3>层级</h3><label className="full-field"><span>父对象 · 保持世界变换</span><select aria-label="父对象" value={node.parentId ?? ''} onChange={event => run(() => session.apply([{ type: 'reparent', ids: [id], parentId: event.target.value || null }]))}><option value="">场景根节点</option>{siblings.map(([candidate, entry]) => <option key={candidate} value={candidate}>{entry.name}</option>)}</select></label></section>}</>}
    {node.kind !== 'light' && <section><h3>材质 {selected.length > 1 ? '· 选中对象' : ''}</h3><Colour label="基色" value={material?.baseColor ?? (node.kind === 'asset-node' ? node.materialOverride?.baseColor : undefined) ?? '#7188b8'} onCommit={baseColor => materialPatch({ baseColor })}/><Numeric label="粗糙度" value={material?.roughness ?? (node.kind === 'asset-node' ? node.materialOverride?.roughness : undefined) ?? 0.5} min={0} max={1} step={0.05} onCommit={roughness => materialPatch({ roughness })}/><Numeric label="金属度" value={material?.metalness ?? (node.kind === 'asset-node' ? node.materialOverride?.metalness : undefined) ?? 0} min={0} max={1} step={0.05} onCommit={metalness => materialPatch({ metalness })}/>
      {node.kind === 'primitive' && selected.length === 1 && <label className="check-field"><input type="checkbox" checked={sharedMaterial} onChange={event => setSharedMaterial(event.target.checked)}/>编辑共享材质</label>}
      <p className="muted">{sharedMaterial ? `受影响对象：${sharedUsers.join('、')}` : '仅修改明确选中的对象。组将展开到可编辑子节点。'}</p></section>}
  </fieldset></div>;
}

export interface EditorProps {
  session: SceneSession; markers: SceneMarker[]; showSaveAction?: boolean;
  viewportReady(viewport: SceneViewport | null): void;
  comment?: () => Promise<void>; exportFile(format: string): Promise<void>;
}

export function SceneEditor({ session, markers, viewportReady, comment, exportFile, showSaveAction }: EditorProps) {
  const objectsId = useId(), propertiesId = useId();
  const state = useSyncExternalStore(session.subscribe, session.getSnapshot), viewportElement = useRef<HTMLDivElement>(null), viewport = useRef<SceneViewport | null>(null);
  const fileInput = useRef<HTMLInputElement>(null), recoveryInput = useRef<HTMLInputElement>(null);
  const [tool, setTool] = useState<'translate' | 'rotate' | 'scale'>('translate'), [leftOpen, setLeftOpen] = useState(true), [rightOpen, setRightOpen] = useState(true), [exportMenu, setExportMenu] = useState(false), [addMenu, setAddMenu] = useState(false);
  const [drawViewport, setDrawViewport] = useState<SceneViewport | null>(null);
  const [compact, setCompact] = useState(false);
  const [compactPanel, setCompactPanel] = useState<'objects' | 'properties' | null>(null);
  const objectsPanel = useRef<HTMLElement>(null), propertiesPanel = useRef<HTMLElement>(null);
  const objectsToggle = useRef<HTMLButtonElement>(null), propertiesToggle = useRef<HTMLButtonElement>(null);
  const showLeft = compact ? compactPanel === 'objects' : leftOpen;
  const showRight = compact ? compactPanel === 'properties' : rightOpen;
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
  const disabled = state.readOnly || state.saving || state.restoring;
  const run = (action: () => unknown) => safe(session, action);
  useLayoutEffect(() => {
    if (!viewportElement.current) return;
    try {
      const controller = new SceneViewport(viewportElement.current, hash => session.readAsset(hash), {
        select(id, additive) { const previous = session.state.selected; session.select(id ? additive ? previous.includes(id) ? previous.filter(value => value !== id) : [...previous, id] : [id] : []); },
        transform(id, transform) { session.apply([{ type: 'setTransform', id, transform }]); },
        error(error) { session.report(error); },
        gesture(active) { session.pendingInput = active; },
      }, state.thumbnail);
      viewport.current = controller; viewportReady(controller); setDrawViewport(controller);
      return () => { viewportReady(null); controller.dispose(); viewport.current = null; setDrawViewport(null); };
    } catch (error) { session.report(new Error(`无法启动 WebGL2 视口：${error instanceof Error ? error.message : String(error)}。场景数据仍可导出为原生包。`)); }
  }, [session]);
  useLayoutEffect(() => { if (viewport.current) void viewport.current.setDocument(state.document).catch(() => { /* viewport reports the precise failure */ }); }, [state.document, state.revision]);
  useEffect(() => { viewport.current?.setSelection(state.selected, !disabled); }, [state.selected, disabled]);
  useEffect(() => { viewport.current?.setTool(tool); }, [tool]);
  useEffect(() => {
    const keydown = (event: KeyboardEvent) => {
      if (event.isComposing || !session.host.ownsKeyboard(event)) return;
      if (event.key === 'Escape' && compact && compactPanel) { event.preventDefault(); closePanel(compactPanel); return; }
      const target = event.target as HTMLElement | null;
      if (target?.closest('input, textarea, select, [contenteditable="true"]')) return;
      const command = event.ctrlKey || event.metaKey;
      if (command && event.key.toLowerCase() === 's') { event.preventDefault(); if (!disabled) run(() => session.save()); return; }
      if (command && event.key.toLowerCase() === 'z') { event.preventDefault(); if (!disabled) run(() => event.shiftKey ? session.redo() : session.undo()); return; }
      if (command && event.key.toLowerCase() === 'd') { event.preventDefault(); if (!disabled && state.selected.length) run(() => session.apply([{ type: 'duplicate', ids: state.selected }])); return; }
      if (event.key.toLowerCase() === 'f') { event.preventDefault(); viewport.current?.focus(); }
      if (disabled) return;
      if (event.key === 'Delete' || event.key === 'Backspace') { event.preventDefault(); if (state.selected.length) run(() => session.apply([{ type: 'delete', ids: state.selected }])); }
      if (!command && event.key.toLowerCase() === 'w') setTool('translate'); if (!command && event.key.toLowerCase() === 'e') setTool('rotate'); if (!command && event.key.toLowerCase() === 'r') setTool('scale');
    };
    const root = session.host.eventRoot(); if (!root) return; root.addEventListener('keydown', keydown); return () => root.removeEventListener('keydown', keydown);
  }, [session, state.selected, disabled, compact, compactPanel]);
  const add = (kind: 'box' | 'sphere' | 'cylinder' | 'plane' | 'group' | 'light') => run(() => {
    const id = newId(), materialId = newId(), transform = identityTransform(); transform.position = [0, kind === 'plane' ? 0 : 0.5, 0];
    const base = { name: ({ box: '立方体', sphere: '球体', cylinder: '圆柱', plane: '平面', group: '分组', light: '点光源' })[kind], parentId: null, order: Object.keys(state.document.scene.nodes).length, visible: true, locked: false, transform };
    let node: SceneNode;
    if (kind === 'group') node = { ...base, kind: 'group' };
    else if (kind === 'light') node = { ...base, kind: 'light', light: { type: 'point', color: '#ffffff', intensityCandela: 20, distance: 10 } };
    else { const geometry: Geometry = kind === 'box' ? { type: 'box', width: 1, height: 1, depth: 1 } : kind === 'sphere' ? { type: 'sphere', radius: 0.5 } : kind === 'plane' ? { type: 'plane', width: 1, height: 1 } : { type: 'cylinder', radiusTop: 0.5, radiusBottom: 0.5, height: 1 }; node = { ...base, kind: 'primitive', materialId, geometry }; }
    session.apply([{ type: 'createNode', id, node, ...(node.kind === 'primitive' ? { material: { name: '默认材质', type: 'standard' as const, baseColor: '#8dace0', roughness: 0.55, metalness: 0 } } : {}) }]); session.select([id]); setAddMenu(false);
  });
  return <div className={`scene-editor ${state.thumbnail ? 'thumbnail' : ''} ${state.compare ? 'compare' : ''}`} data-testid="scene-editor" data-compact-panel={compact ? compactPanel ?? undefined : undefined} data-version={state.baseRevisionId} data-dirty={state.dirty}>
    {!state.thumbnail && !state.compare && <header className="toolbar"><div className="scene-brand"><Box size={20}/><strong>Scene</strong><span>3D 场景设计</span></div><div className="toolbar-tools"><div className="menu-wrap"><button className="insert-button" onClick={() => setAddMenu(!addMenu)} disabled={disabled}><Plus size={15}/>添加<ChevronDown size={12}/></button>{addMenu && <div className="menu">{(['box', 'sphere', 'cylinder', 'plane', 'group', 'light'] as const).map(kind => <button key={kind} onClick={() => add(kind)}>{({ box: '立方体', sphere: '球体', cylinder: '圆柱 / 圆锥', plane: '平面', group: '空分组', light: '点光源' })[kind]}</button>)}</div>}</div><span className="divider"/><Button title="移动 W" active={tool === 'translate'} disabled={disabled} onClick={() => setTool('translate')}><Move size={17}/></Button><Button title="旋转 E" active={tool === 'rotate'} disabled={disabled} onClick={() => setTool('rotate')}><Rotate3D size={17}/></Button><Button title="缩放 R" active={tool === 'scale'} disabled={disabled} onClick={() => setTool('scale')}><Scaling size={17}/></Button><span className="divider"/><Button title="撤销 Ctrl+Z" disabled={disabled || !state.undoCount} onClick={() => run(() => session.undo())}><Undo2 size={17}/></Button><Button title="重做 Ctrl+Shift+Z" disabled={disabled || !state.redoCount} onClick={() => run(() => session.redo())}><Redo2 size={17}/></Button><Button title="聚焦选中 F" onClick={() => viewport.current?.focus()}><Focus size={17}/></Button></div><div className="toolbar-right"><Button title="导入 GLB 或原生 ZIP" disabled={disabled} onClick={() => fileInput.current?.click()}><Upload size={16}/></Button><div className="menu-wrap"><Button title="导出当前内容" onClick={() => setExportMenu(!exportMenu)}><Download size={16}/></Button>{exportMenu && <div className="menu right"><button onClick={() => { setExportMenu(false); run(() => exportFile('png')); }}>PNG · 当前视角</button><button onClick={() => { setExportMenu(false); run(() => exportFile('scene')); }}>原生 ZIP · 完整场景</button><button onClick={() => { setExportMenu(false); run(() => exportFile('glb')); }}>GLB · 仅几何与材质</button></div>}</div>{showSaveAction !== false && <button className="save-button" disabled={disabled || !state.dirty && state.baseRevisionId !== null} onClick={() => run(() => session.save())}><Save size={14}/>{state.saving ? '保存中' : '保存'}</button>}</div></header>}
    {state.draft && <div className="notice"><span>发现此浏览器的未保存草稿（基于 V{state.draft.baseRevisionId}）</span><button onClick={() => run(() => session.restoreDraft())}>恢复草稿</button><button onClick={() => run(() => session.downloadOriginalDraft())}>下载原始草稿</button></div>}
    {state.remote && <div className="notice warning"><span>发现 V{state.remote.context.revisionId}，本地修改已保留。</span><button onClick={() => run(() => session.rebase())}>将本地操作重放到最新版本</button><button onClick={() => run(() => exportFile('scene'))}>导出本地草稿</button><button onClick={() => { if (confirm('加载最新版本会放弃当前未保存修改。建议先导出本地草稿。')) run(() => session.adoptLatest()); }}>放弃修改并加载最新版本</button></div>}
    <main className="workspace">
      {!state.thumbnail && !state.compare && showLeft && <aside ref={objectsPanel} id={objectsId} className="object-panel"><div className="panel-heading"><h2>对象</h2><span>{Object.keys(state.document.scene.nodes).length}</span><Button title="收起对象树" onClick={() => closePanel('objects')}><PanelLeftClose size={15}/></Button></div><div className="tree" role="tree" aria-label="场景对象树"><ObjectTree session={session} nodes={state.document.scene.nodes} selected={state.selected} disabled={disabled}/>{!Object.keys(state.document.scene.nodes).length && <p className="muted tree-empty">场景还没有对象<br/>从上方添加基本体</p>}</div><div className="tree-actions"><Button title="分组选中对象" disabled={disabled || !state.selected.length} onClick={() => run(() => session.apply([{ type: 'group', ids: state.selected, name: '新分组' }]))}><Layers size={15}/></Button><Button title="复制选中对象 Ctrl+D" disabled={disabled || !state.selected.length} onClick={() => run(() => session.apply([{ type: 'duplicate', ids: state.selected }]))}><Copy size={15}/></Button><Button title="删除选中对象 Delete" disabled={disabled || !state.selected.length} onClick={() => run(() => session.apply([{ type: 'delete', ids: state.selected }]))}><Trash2 size={15}/></Button></div></aside>}
      <section className="viewport-wrapper"><div className="viewport" ref={viewportElement}/>{!state.thumbnail && <div className="viewport-badges"><span>{state.readOnly ? '只读视图' : '透视视图'}</span><span>米</span>{!state.compare && (compact || !showLeft) && <button ref={objectsToggle} aria-expanded={showLeft} aria-controls={objectsId} onClick={() => compact ? setCompactPanel(showLeft ? null : 'objects') : setLeftOpen(true)}>对象</button>}{!state.compare && (compact || !showRight) && <button ref={propertiesToggle} aria-expanded={showRight} aria-controls={propertiesId} onClick={() => compact ? setCompactPanel(showRight ? null : 'properties') : setRightOpen(true)}>属性</button>}</div>}
        {!state.thumbnail && !state.compare && <><div className="view-actions"><select aria-label="保存的视角" defaultValue="" onChange={event => { const view = state.document.scene.views[event.target.value]; if (view) viewport.current?.setCamera(view); event.target.value = ''; }}><option value="">保存的视角</option>{Object.entries(state.document.scene.views).map(([id, view]) => <option key={id} value={id}>{view.name}</option>)}</select><button disabled={disabled} onClick={() => run(() => { const view = viewport.current?.cameraView(); if (view) session.apply([{ type: 'saveView', id: 'default', view: { ...view, name: '默认视角' } }]); })}>保存当前视角</button></div>
        {!Object.keys(state.document.scene.nodes).length && <div className="empty-scene"><Box size={40}/><h1>构建你的第一个场景</h1><p>添加一个物体，或从桌面工作空间开始。</p><button className="primary" disabled={disabled} onClick={() => run(() => session.template())}>载入桌面样例</button><button disabled={disabled} onClick={() => fileInput.current?.click()}>导入 GLB 模型</button></div>}
        <div className="viewport-hint">拖动旋转 · 右键平移 · 滚轮缩放 · F 聚焦</div>
        {state.selected.length > 0 && comment && <button className="comment-button" disabled={disabled} onClick={() => run(comment)}><MessageSquare size={15}/>评论</button>}</>}
        {!state.thumbnail && <CommentLayer session={session} document={state.document} markers={markers} viewport={drawViewport} element={viewportElement}/>}
      </section>
      {!state.thumbnail && !state.compare && showRight && <aside ref={propertiesPanel} id={propertiesId} className="property-panel"><div className="panel-heading"><h2>检查器</h2><Button title="收起属性面板" onClick={() => closePanel('properties')}><PanelRightClose size={15}/></Button></div><Properties session={session}/></aside>}
    </main>
    {!state.thumbnail && <footer className="statusbar"><span className={`status-dot ${state.dirty ? 'dirty' : ''}`}/><span>{state.status}</span>{state.baseRevisionId !== null && <span className="version">V{state.baseRevisionId}</span>}<span className="draft-message">{state.draftMessage}</span><span>{state.selected.length ? `${state.selected.length} 个选中` : `${Object.keys(state.document.scene.nodes).length} 个对象`}</span></footer>}
    {state.error && <div role="alert" className="error-banner"><strong>无法完成操作</strong><span>{state.error}</span><button onClick={() => recoveryInput.current?.click()}>重新选择缺失模型</button><button onClick={() => session.clearError()}>关闭</button></div>}
    <input hidden ref={fileInput} aria-label="导入模型文件" type="file" accept=".glb,.zip" onChange={event => { const file = event.target.files?.[0]; event.target.value = ''; if (file) run(async () => { try { await session.importFile(file); } catch (error) { if (/multiple|多个|scene.*select|scene.*index/i.test(String(error))) { const answer = prompt('GLB 包含多个场景，请输入要导入的 scene 索引（从 0 开始）'); if (answer !== null && /^\d+$/.test(answer)) await session.importFile(file, Number(answer)); else throw error; } else throw error; } }); }}/>
    <input hidden ref={recoveryInput} aria-label="恢复缺失模型文件" type="file" accept=".glb" onChange={event => { const file = event.target.files?.[0]; event.target.value = ''; if (file) run(() => session.recoverAsset(file)); }}/>
  </div>;
}
