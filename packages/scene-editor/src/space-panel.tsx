import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { compileRoom, compileWorkstations, compileClearanceZone, type SpaceDocument, type Vec3 } from '@societas/scene-core';
import type { SceneSession } from './session.js';
import { analysisIsCurrent, captureAnalysis, type AnalysisBinding } from './interference-analysis.js';
import { analyzeClearanceZone, clearanceCandidates, type ClearanceResult } from './space-analysis.js';

type Field = [key: string, label: string, initial: string];
const roomFields: Field[] = [['prefix', '房间参数前缀', 'room'], ['width', '室内宽（米）', '8'], ['depth', '室内深（米）', '6'], ['height', '层高（米）', '2.8'], ['wallThickness', '墙厚（米）', '0.12'], ['doorCenter', '南门中心 X（米）', '3.5'], ['doorWidth', '门宽（米）', '1'], ['doorHeight', '门高（米）', '2.1']];
const deskFields: Field[] = [['prefix', '工位参数前缀', 'work'], ['leftX', '左列外侧 X（米）', '1.2'], ['rightX', '右列外侧 X（米）', '5.8'], ['rowZ', '各行 Z（米，逗号分隔）', '1.3,3.4'], ['deskWidth', '桌宽（米）', '1.4'], ['deskDepth', '桌深（米）', '0.7'], ['deskBottom', '桌面底高（米）', '0.72'], ['deskThickness', '桌面厚（米）', '0.03'], ['chairWidth', '椅占位宽（米）', '0.6'], ['chairHeight', '椅占位高（米）', '1'], ['chairDepth', '椅占位深（米）', '0.6'], ['chairGap', '桌椅间隔（米）', '0.1']];
const zoneFields: Field[] = [['prefix', '走道参数前缀', 'aisle'], ['name', '保护体名称', '走道保护体'], ['x', '走道最小 X（米）', '2.9'], ['y', '走道最小 Y（米）', '0'], ['z', '走道最小 Z（米）', '0'], ['width', '走道宽（米）', '1.2'], ['height', '走道高（米）', '2.1'], ['depth', '走道长（米）', '6']];
function number(text: string | undefined): number { if (!text?.trim() || !Number.isFinite(Number(text))) throw new Error('尺寸与坐标必须是有限数值'); return Number(text); }
function values(fields: Record<string, string>, names: string[]): Record<string, number> { return Object.fromEntries(names.map(name => [name, number(fields[name])])); }

function ToolForm({ fields, title, action, disabled, submit }: { fields: Field[]; title: string; action: string; disabled: boolean; submit(value: Record<string, string>): void }) {
  const [draft, setDraft] = useState(() => Object.fromEntries(fields.map(([key, , value]) => [key, value])));
  return <details className="parameter-create"><summary>{title}</summary><fieldset disabled={disabled}>
    {fields.map(([key, label]) => <label key={key} className="full-field"><span>{label}</span><input aria-label={label} value={draft[key]} onChange={event => setDraft(previous => ({ ...previous, [key]: event.target.value }))}/></label>)}
    <button type="button" onClick={() => submit(draft)}>{action}</button>
  </fieldset></details>;
}

function SpaceControls({ session, document, importLegacy }: { session: SceneSession; document: SpaceDocument; importLegacy(): void }) {
  const disabled = session.state.readOnly || session.state.saving || session.state.restoring;
  const [zoneChoice, setZoneChoice] = useState(''), [busy, setBusy] = useState(false), [expired, setExpired] = useState(false);
  const [result, setResult] = useState<{ binding: AnalysisBinding; zoneId: string; condition: number; value: ClearanceResult } | null>(null);
  const zoneId = document.scene.clearanceZones.includes(zoneChoice) ? zoneChoice : document.scene.clearanceZones[0] ?? '';
  const candidates = useMemo(() => clearanceCandidates(document), [document]);
  const generation = useRef(0), condition = useRef(0), latestZone = useRef(zoneId); latestZone.current = zoneId;
  useLayoutEffect(() => { condition.current++; }, [zoneId]);
  useEffect(() => { setResult(null); setBusy(false); setExpired(false); return () => { generation.current++; }; }, [session]);
  const currentResult = result && result.zoneId === zoneId && result.condition === condition.current && analysisIsCurrent(session, result.binding) ? result.value : null;
  const run = (action: () => void) => { try { action(); } catch (error) { session.report(error); } };
  const apply = (compiled: ReturnType<typeof compileRoom>) => { session.apply(compiled.operations); session.select(compiled.nodeIds); };
  const check = async () => {
    const request = ++generation.current, conditions = condition.current;
    setResult(null); setExpired(false); setBusy(true);
    let binding: AnalysisBinding | undefined;
    try {
      binding = captureAnalysis(session);
      const current = () => generation.current === request && condition.current === conditions && latestZone.current === zoneId && !!binding && analysisIsCurrent(session, binding);
      if (binding.document.version !== 10) throw new Error('空间文档已切换');
      const value = await analyzeClearanceZone(binding.document, zoneId, { shouldStop: () => !current() });
      if (current()) setResult({ binding, zoneId, condition: conditions, value });
      else if (generation.current === request) setExpired(true);
    } catch (error) {
      if (generation.current === request) {
        if (binding && (!analysisIsCurrent(session, binding) || latestZone.current !== zoneId || condition.current !== conditions)) setExpired(true);
        else session.report(error);
      }
    } finally { if (generation.current === request) setBusy(false); }
  };
  const selected = session.state.selected.length === 1 ? session.state.selected[0] : undefined;
  const selectedNode = selected ? document.scene.nodes[selected] : undefined;
  const zoneEligible = selectedNode?.kind === 'parametric-box' || selectedNode?.kind === 'primitive' && selectedNode.geometry.type === 'box';
  const selectedZone = !!selected && document.scene.clearanceZones.includes(selected);
  return <div className="properties parameter-panel space-panel"><h2>空间原型</h2>
    <p className="muted">单位为米。工具生成可回改的参数和特征；尺寸在下方参数面板修改，位置和排列也可用通用编辑器调整。</p>
    <ToolForm title="房间与南门洞" action="创建房间与门洞" fields={roomFields} disabled={disabled} submit={draft => run(() => apply(compileRoom(document, { prefix: draft.prefix, ...values(draft, roomFields.slice(1).map(([key]) => key)) })))}/>
    <ToolForm title="桌面与椅子占位" action="创建工位排列" fields={deskFields} disabled={disabled} submit={draft => run(() => apply(compileWorkstations(document, { prefix: draft.prefix, ...values(draft, ['leftX', 'rightX', 'deskWidth', 'deskDepth', 'deskBottom', 'deskThickness', 'chairGap']), rowZ: draft.rowZ!.split(',').map(number), chairSize: ['chairWidth', 'chairHeight', 'chairDepth'].map(key => number(draft[key])) as Vec3 })))}/>
    <ToolForm title="走道保护体" action="创建走道保护体" fields={zoneFields} disabled={disabled} submit={draft => run(() => apply(compileClearanceZone(document, { prefix: draft.prefix, name: draft.name, min: ['x', 'y', 'z'].map(key => number(draft[key])) as Vec3, size: ['width', 'height', 'depth'].map(key => number(draft[key])) as Vec3 })))}/>
    <button type="button" disabled={disabled || !zoneEligible} onClick={() => run(() => session.apply([{ type: 'setClearanceZone', id: selected!, enabled: !selectedZone }]))}>{selectedZone ? '取消选中箱体的保护角色' : '将选中箱体设为保护体'}</button>
    <details className="layout-tools"><summary>检查走道</summary>
      <label className="full-field"><span>检查保护体</span><select aria-label="检查保护体" value={zoneId} onChange={event => setZoneChoice(event.target.value)}><option value="">请选择保护体</option>{document.scene.clearanceZones.map(id => <option key={id} value={id}>{document.scene.nodes[id]!.name}</option>)}</select></label>
      <p className="muted">全部 {candidates.nodeIds.length} 个物理候选，含 {candidates.hiddenIds.length} 个隐藏对象；排除 {candidates.constructionIds.length} 个隐藏构造源。保护体线框不进入 GLB，原生包保留。</p>
      <p className="muted">检查区域侵入；不证明门扇扫掠、完整通行路径或法规符合。显示中的构造源也参与检查。</p>
      <button type="button" disabled={busy || !zoneId || !!session.state.compatibilityError} onClick={() => void check()}>检查保护区域</button>
      {busy && <p role="status">正在检查保护区域…</p>}
      {(expired || result && !currentResult) && <p role="status">场景或检查条件已变化，请重新检查走道</p>}
      {currentResult && <section role="region" aria-label="走道检查结果" data-status={currentResult.status} data-candidate-count={currentResult.nodeIds.length} data-checked-count={currentResult.checkedCount}>
        <strong>{currentResult.status === 'intrusion' ? '发现侵入' : currentResult.status === 'clear' ? '未发现侵入' : '未判定'}</strong>
        <p>已判定 {currentResult.checkedCount} / {currentResult.nodeIds.length} 个候选。</p>
        {currentResult.reason && <p className="muted">{currentResult.reason}</p>}
        {currentResult.pairs.map(pair => { const id = pair.aId === zoneId ? pair.bId : pair.aId; return <p key={id} data-node-id={id} data-status={pair.status}>{document.scene.nodes[id]!.name}：{({ separated: '分离', touching: '接触', penetrating: '侵入', unknown: '未判定' })[pair.status]}{pair.reason && ` · ${pair.reason}`}</p>; })}
      </section>}
    </details>
    <details className="parameter-create"><summary>导入旧 Scene 副本</summary><p className="muted">在空白 Scene 中导入兼容的旧版原生 ZIP，创建可编辑副本。原始文档保留；检查结果后保存。</p><button disabled={disabled} onClick={importLegacy}>导入旧 Scene 为空间副本</button></details>
  </div>;
}

export function SpacePanel({ session, importLegacy }: { session: SceneSession; importLegacy(): void }) {
  return session.state.document.version === 10 ? <SpaceControls session={session} document={session.state.document} importLegacy={importLegacy}/> : null;
}
