import { useEffect, useMemo, useState } from 'react';
import { booleanDependents, evaluateSceneGeometry, identityTransform, isBooleanOperand, newId, valuesEqual, type BooleanDocument, type ComponentDocument, type AssemblyDocument, type MechanismDocument, type SpaceDocument, type BooleanNode } from '@societas/scene-core';
import type { SceneSession } from './session.js';
import { usePendingForm } from './pending-form.js';

type BooleanDraft = Pick<BooleanNode, 'operation' | 'operands'>;
const labels = { union: '并集 A ∪ B', subtract: '差集 A − B', intersect: '交集 A ∩ B' };
const initialDraft = (): BooleanDraft => ({ operation: 'subtract', operands: ['', ''] });
const fromNode = ({ operation, operands }: BooleanNode): BooleanDraft => ({ operation, operands: [...operands] });
const run = (session: SceneSession, action: () => void): void => { try { action(); } catch (error) { session.report(error); } };
const text = (value: number): string => String(Number(value.toPrecision(10)));

function BooleanFields({ document, draft, change, id, prefix = '' }: { document: BooleanDocument | ComponentDocument | AssemblyDocument | MechanismDocument | SpaceDocument; draft: BooleanDraft; change(value: BooleanDraft): void; id?: string; prefix?: string }) {
  const excluded = new Set(id ? [id, ...booleanDependents(document, [id])] : []);
  const entries = Object.entries(document.scene.nodes).filter(([candidate, node]) => !excluded.has(candidate) && isBooleanOperand(node));
  return <><label className="full-field"><span>运算</span><select aria-label={`${prefix}布尔运算`} value={draft.operation} onChange={event => change({ ...draft, operation: event.target.value as BooleanNode['operation'] })}>{Object.entries(labels).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></label>
    {(['A', 'B'] as const).map((label, index) => <label key={label} className="full-field"><span>输入 {label}</span><select aria-label={`${prefix}布尔输入 ${label}`} value={draft.operands[index]} onChange={event => { const operands = [...draft.operands] as [string, string]; operands[index] = event.target.value; change({ ...draft, operands }); }}><option value="">选择实体</option>{entries.map(([candidate, node]) => <option key={candidate} value={candidate} disabled={candidate === draft.operands[1 - index]}>{node.name}{node.visible ? '' : '（已隐藏）'}</option>)}</select></label>)}
  </>;
}

function inputError(document: BooleanDocument | ComponentDocument | AssemblyDocument | MechanismDocument | SpaceDocument, draft: BooleanDraft, parentId?: string | null): string | null {
  const [a, b] = draft.operands.map(id => document.scene.nodes[id]);
  if (!a || !b) return '请选择两个实体。';
  if (draft.operands[0] === draft.operands[1]) return '输入 A 和 B 必须不同。';
  if (a.parentId !== b.parentId || parentId !== undefined && a.parentId !== parentId) return '输入与结果必须位于同一父对象下。需要整体移动时，请将完整输入和结果一起分组。';
  return null;
}

export function BooleanPanel({ session, importLegacy }: { session: SceneSession; importLegacy(): void }) {
  const document = session.state.document;
  const [draft, setDraft] = useState(initialDraft), [hide, setHide] = useState(true);
  if (document.version !== 6 && document.version !== 7 && document.version !== 8 && document.version !== 9 && document.version !== 10) return null;
  const selected = session.state.selected, error = inputError(document, draft);
  const useSelection = selected.length === 2 && selected.every(id => isBooleanOperand(document.scene.nodes[id]!));
  const create = () => run(session, () => {
    if (error) throw new Error(error);
    const id = newId(), materialId = newId(), parentId = document.scene.nodes[draft.operands[0]]!.parentId;
    session.apply([{ type: 'createNode', id, node: { kind: 'boolean', name: '布尔结果', parentId, order: Object.keys(document.scene.nodes).length, visible: true, locked: false, transform: identityTransform(), ...draft, materialId }, material: { name: '布尔材质', type: 'standard', baseColor: '#8dace0', roughness: .55, metalness: 0 } }, ...(hide ? draft.operands.map(input => ({ type: 'updateNode' as const, id: input, patch: { visible: false } })) : [])]);
    session.select([id]);
  });
  return <div className="properties boolean-panel"><h2>布尔运算</h2><fieldset disabled={session.state.readOnly || session.state.saving || session.state.restoring}>
    <BooleanFields document={document} draft={draft} change={setDraft} prefix="新"/>
    <button disabled={!useSelection} onClick={() => setDraft({ ...draft, operands: [selected[0]!, selected[1]!] })}>使用两个选中实体</button>
    <label className="check-field"><input aria-label="隐藏布尔输入" type="checkbox" checked={hide} onChange={event => setHide(event.target.checked)}/>隐藏输入</label>
    {error && <p className="muted" role="status">{error}</p>}
    <button disabled={!!error} onClick={create}>创建布尔结果</button>
    <p className="muted">支持箱体、拉伸体、旋转体及已有布尔结果。输入保留为可编辑源；隐藏不会停止求值。仅在应用时计算，失败保留旧结果。删除结果不会恢复输入的可见性。</p>
    {document.version === 6 && <details className="parameter-create"><summary>导入旧 Scene 副本</summary><p className="muted">在空白 Scene 中导入兼容的旧版原生 ZIP，创建可编辑副本。原始文档保留；检查结果后保存。</p><button onClick={importLegacy}>导入旧 Scene 为布尔副本</button></details>}
  </fieldset></div>;
}

export function BooleanProperties({ session, document, id, node }: { session: SceneSession; document: BooleanDocument | ComponentDocument | AssemblyDocument | MechanismDocument | SpaceDocument; id: string; node: BooleanNode }) {
  const [baseline, setBaseline] = useState(node), [draft, setDraft] = useState(() => fromNode(node)), [dirty, setDirty] = useState(false);
  usePendingForm(session, dirty);
  const stale = !valuesEqual(baseline, node), error = inputError(document, draft, node.parentId);
  const geometry = useMemo(() => evaluateSceneGeometry(document).geometries[id], [document, id]);
  useEffect(() => { if (!dirty && !valuesEqual(baseline, node)) { setBaseline(node); setDraft(fromNode(node)); } }, [node, baseline, dirty]);
  const reset = () => { setBaseline(node); setDraft(fromNode(node)); setDirty(false); };
  return <section><h3>布尔结果</h3><BooleanFields document={document} draft={draft} change={value => { setDraft(value); setDirty(true); }} id={id}/>
    {dirty && <p className="sketch-validation" role="status">布尔草稿尚未应用；先应用布尔修改，再保存。</p>}
    {stale && dirty && <p className="sketch-validation" role="status">布尔对象已改变，本地草稿已保留；重置布尔修改后再应用。</p>}
    {error && <p className="sketch-validation" role="status">{error}</p>}
    <div className="sketch-actions"><button disabled={!dirty || stale || !!error} onClick={() => run(session, () => { if (!valuesEqual(session.state.document.scene.nodes[id], baseline)) throw new Error('布尔对象已改变，请重置后再应用'); session.apply([{ type: 'setBoolean', id, ...draft }]); const accepted = session.state.document.scene.nodes[id] as BooleanNode; setBaseline(accepted); setDraft(fromNode(accepted)); setDirty(false); })}>应用布尔修改</button><button onClick={reset}>重置布尔修改</button></div>
    <div className="sketch-actions">{node.operands.map((input, index) => <button key={input} onClick={() => session.select([input])}>编辑输入 {index === 0 ? 'A' : 'B'} · {document.scene.nodes[input]!.name}</button>)}</div>
    {geometry?.type === 'mesh' && 'measurement' in geometry && <><output aria-label="布尔网格体积（立方毫米）">{text(geometry.volume * 1e9)} mm³</output><p className="muted">局部边界 X × Y × Z：{geometry.bounds.max.map((value, axis) => text((value - geometry.bounds.min[axis]!) * 1000)).join(' × ')} mm。网格体积与边界未计结果对象变换。</p><p className="muted">量化最大位移 {text(geometry.quantizationDisplacement * 1000)} mm；量化体积变化 {text(geometry.quantizationVolumeDelta * 1e9)} mm³。</p></>}
    <p className="muted">结果拥有独立变换和材质。源尺寸或变换会更新后续结果；混合选中源与其结果不能同时变换。需要整体移动时，将完整输入与结果分组后移动分组。</p>
  </section>;
}

export function BooleanSourceImpact({ session, id }: { session: SceneSession; id: string }) {
  const document = session.state.document, dependents = booleanDependents(document, [id]);
  if (!dependents.length) return null;
  return <section><h3>影响的布尔结果</h3><p className="muted">修改此源会更新以下结果；隐藏源仍参与计算，锁定下游结果也会保护此源。</p><div className="sketch-actions">{dependents.map(result => <button key={result} onClick={() => session.select([result])}>{document.scene.nodes[result]!.name}</button>)}</div></section>;
}
