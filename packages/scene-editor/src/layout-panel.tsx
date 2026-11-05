import { useState } from 'react';
import { previewAlignment, previewArray, previewDistribution, selectedRoots } from '@societas/scene-core';
import type { SceneSession } from './session.js';
import { gridDisplayStep, type SnapSettings } from './snapping.js';
import { Numeric } from './number-field.js';

const axes = ['X', 'Y', 'Z'] as const;
const planes = { xz: [0, 2], xy: [0, 1], yz: [1, 2] } as const;
type Axis = 0 | 1 | 2;

/** Editing aids belong to this View, never to the saved document. */
export function SnappingPanel({ settings, onChange, disabled }: { settings: SnapSettings; onChange(settings: SnapSettings): void; disabled: boolean }) {
  return <details className="layout-tools"><summary>捕捉与轴锁定</summary><fieldset disabled={disabled}>
    <label className="full-field"><span>工作平面</span><select aria-label="捕捉工作平面" value={settings.plane} onChange={event => onChange({ ...settings, plane: event.target.value as SnapSettings['plane'] })}>{Object.keys(planes).map(plane => <option key={plane} value={plane}>{plane.toUpperCase()}</option>)}</select></label>
    <label className="full-field"><span>移动轴</span><select aria-label="移动轴锁定" value={settings.axis} onChange={event => onChange({ ...settings, axis: event.target.value as SnapSettings['axis'] })}><option value="all">不锁定</option>{axes.map(axis => <option key={axis} value={axis.toLowerCase()}>仅 {axis}</option>)}</select></label>
    <label className="check-field"><input type="checkbox" aria-label="网格捕捉" checked={settings.grid} onChange={event => onChange({ ...settings, grid: event.target.checked })}/>网格捕捉</label>
    <Numeric label="捕捉步长（米）" value={settings.step} min={0.00001} max={10000} step={0.01} onCommit={step => onChange({ ...settings, step })}/>
    <p className="muted">工作网格线距 {Number(gridDisplayStep(settings.step).toPrecision(8))} m；捕捉步长 {settings.step} m。</p>
    <label className="check-field"><input type="checkbox" aria-label="基本体边界捕捉" checked={settings.bounds} onChange={event => onChange({ ...settings, bounds: event.target.checked })}/>基本体边界捕捉</label>
    <p className="muted">仅影响拖动平移。操纵器原点吸附到可移动轴内的邻近基本体包围盒角点；曲面或旋转物体可能有余量。边界优先于网格。切换视图会调整工作网格平面，随后可手动选择；设置仅在当前视图有效。</p>
  </fieldset></details>;
}

export function LayoutPanel({ session }: { session: SceneSession }) {
  const [axis, setAxis] = useState<Axis>(0), [anchor, setAnchor] = useState<'min' | 'center' | 'max'>('min');
  const [gap, setGap] = useState(0.1), [plane, setPlane] = useState<keyof typeof planes>('xz');
  const [counts, setCounts] = useState<[number, number]>([2, 2]), [spacing, setSpacing] = useState<[number, number]>([2, 2]);
  const roots = selectedRoots(session.state.document, session.state.selected);
  const first = roots[0] ? session.state.document.scene.nodes[roots[0]] : undefined;
  const apply = (preview: () => Parameters<SceneSession['apply']>[0]) => {
    try { session.apply(preview()); } catch (error) { session.report(error); }
  };
  return <details className="layout-tools"><summary>排列工具</summary>
    <p className="muted">按选中根节点操作，父子同时选中只处理一次。每次操作可整体撤销。</p>
    <label className="full-field"><span>对齐 / 分布轴</span><select aria-label="排列轴" value={axis} onChange={event => setAxis(Number(event.target.value) as Axis)}>{axes.map((name, index) => <option key={name} value={index}>{name}</option>)}</select></label>
    <label className="full-field"><span>对齐边界</span><select aria-label="对齐边界" value={anchor} onChange={event => setAnchor(event.target.value as typeof anchor)}><option value="min">最小边</option><option value="center">中心</option><option value="max">最大边</option></select></label>
    <p className="muted layout-reference">对齐参考：{first?.name ?? '请选择对象'}</p>
    <button disabled={roots.length < 2} onClick={() => apply(() => previewAlignment(session.state.document, session.state.selected, axis, anchor))}>按首选对象对齐</button>
    <Numeric label="净间距（米）" value={gap} step={0.01} onCommit={setGap}/>
    <button disabled={roots.length < 2} onClick={() => apply(() => previewDistribution(session.state.document, session.state.selected, axis, gap))}>应用净间距</button>
    <p className="muted">按世界包围盒从小到大排列；固定最前对象，相邻边之间使用指定净间距。</p>
    <h3>二维数组</h3>
    <label className="full-field"><span>数组平面 · 列 / 行</span><select aria-label="数组平面" value={plane} onChange={event => setPlane(event.target.value as keyof typeof planes)}>{Object.entries(planes).map(([name, indices]) => <option key={name} value={name}>{axes[indices[0]]} / {axes[indices[1]]}</option>)}</select></label>
    {(['列', '行'] as const).map((name, index) => <div key={name}>
      <Numeric label={`${name}数（含原件）`} value={counts[index]!} min={1} max={500} step={1} onCommit={value => setCounts(previous => index === 0 ? [value, previous[1]] : [previous[0], value])}/>
      <Numeric label={`${name}步距（米）`} value={spacing[index]!} step={0.01} onCommit={value => setSpacing(previous => index === 0 ? [value, previous[1]] : [previous[0], value])}/>
    </div>)}
    <button disabled={!roots.length} onClick={() => apply(() => previewArray(session.state.document, session.state.selected, { axes: [...planes[plane]], counts, spacing }))}>创建二维数组</button>
    <p className="muted">步距是整组选中对象的世界位移，包含原件；例如 2×2 会新增三组。不会自动避免重叠。</p>
  </details>;
}
