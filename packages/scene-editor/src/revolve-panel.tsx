import { useEffect, useMemo, useState } from 'react';
import { evaluateLengthExpression, evaluateSceneGeometry, identityTransform, newId, parseParameterExpression, valuesEqual, type RevolveDocument, type ConstraintDocument, type BooleanDocument, type ComponentDocument, type AssemblyDocument, type MechanismDocument, type SpaceDocument, type RevolveNode, type SketchPoint, type SketchPrimitive } from '@societas/scene-core';
import type { SceneSession } from './session.js';
import { usePendingForm } from './pending-form.js';

interface RevolveDraft { sketchId: string; origin: [string, string]; direction: string; angle: string; segments: string }
const run = (session: SceneSession, action: () => void): void => { try { action(); } catch (error) { session.report(error); } };
const text = (value: number): string => String(Number(value.toPrecision(12)));
const number = (value: string): number => { if (!value.trim() || !Number.isFinite(Number(value))) throw new Error('旋转参数必须是有限数值'); return Number(value); };
const initialDraft = (): RevolveDraft => ({ sketchId: '', origin: ['0', '0'], direction: '90', angle: '360', segments: '128' });
function fromNode(node: RevolveNode): RevolveDraft {
  return { sketchId: node.sketchId, origin: node.axis.origin.map(value => String(value * 1000)) as [string, string], direction: String(Math.atan2(node.axis.direction[1], node.axis.direction[0]) * 180 / Math.PI), angle: String(node.angle * 180 / Math.PI), segments: String(node.segments) };
}
function parseDraft(draft: RevolveDraft, baseline?: RevolveNode): Pick<RevolveNode, 'sketchId' | 'axis' | 'angle' | 'segments'> {
  const previous = baseline ? fromNode(baseline) : undefined;
  const direction = number(draft.direction) * Math.PI / 180;
  const cardinal = (value: number): number => Math.abs(value) < 1e-15 ? 0 : value;
  // Display conversions must not perturb unchanged axis or angle source values.
  const origin = draft.origin.map((value, index) => baseline && previous?.origin[index] === value ? baseline.axis.origin[index]! : number(value) / 1000) as [number, number];
  return { sketchId: draft.sketchId, axis: { origin, direction: baseline && previous?.direction === draft.direction ? baseline.axis.direction : [cardinal(Math.cos(direction)), cardinal(Math.sin(direction))] }, angle: baseline && previous?.angle === draft.angle ? baseline.angle : number(draft.angle) * Math.PI / 180, segments: number(draft.segments) };
}
function Field({ label, value, change }: { label: string; value: string; change(value: string): void }) {
  return <label className="full-field"><span>{label}</span><input aria-label={label} value={value} onChange={event => change(event.target.value)}/></label>;
}
function RevolveFields({ draft, change, prefix = '' }: { draft: RevolveDraft; change(value: RevolveDraft): void; prefix?: string }) {
  return <><div className="sketch-point">{(['X', 'Y'] as const).map((axis, index) => <Field key={axis} label={`${prefix}旋转轴原点 ${axis}（mm）`} value={draft.origin[index]!} change={value => { const origin = [...draft.origin] as RevolveDraft['origin']; origin[index] = value; change({ ...draft, origin }); }}/>)}</div><Field label={`${prefix}旋转轴方向（度）`} value={draft.direction} change={direction => change({ ...draft, direction })}/><Field label={`${prefix}旋转角度（度）`} value={draft.angle} change={angle => change({ ...draft, angle })}/><Field label={`${prefix}旋转分段数`} value={draft.segments} change={segments => change({ ...draft, segments })}/><p className="muted">轴位于轮廓平面，方向从局部 +X 逆时针计角。轮廓必须位于轴的一侧，不能触轴或跨轴。旋转角按右手定则，支持正负方向；分段数表示此次扫角的等分段数。</p></>;
}

export function RevolvePanel({ session, importLegacy }: { session: SceneSession; importLegacy(): void }) {
  const document = session.state.document;
  const [inner, setInner] = useState('5 mm'), [outer, setOuter] = useState('15 mm'), [height, setHeight] = useState('10 mm'), [draft, setDraft] = useState(initialDraft);
  if (document.version !== 4 && document.version !== 5 && document.version !== 6 && document.version !== 7 && document.version !== 8 && document.version !== 9 && document.version !== 10) return null;
  const disabled = session.state.readOnly || session.state.saving || session.state.restoring;
  const add = (sketchId: string, operations: Parameters<SceneSession['apply']>[0] = []) => {
    const id = newId(), materialId = newId();
    session.apply([...operations, { type: 'createNode', id, node: { kind: 'revolve', name: '轮廓旋转', parentId: null, order: Object.keys(document.scene.nodes).length, visible: true, locked: false, transform: identityTransform(), ...parseDraft({ ...draft, sketchId }), materialId }, material: { name: '旋转材质', type: 'standard', baseColor: '#8dace0', roughness: .55, metalness: 0 } }]);
    session.select([id]);
  };
  const create = () => run(session, () => {
    const parse = (value: string) => parseParameterExpression(value, document.scene.parameters), zero = parse('0 mm'), r0 = parse(inner), r1 = parse(outer), h = parse(height), id = newId();
    const parameters = evaluateSceneGeometry(document).parameters, innerValue = evaluateLengthExpression(r0, parameters), outerValue = evaluateLengthExpression(r1, parameters);
    if (innerValue <= 0 || outerValue <= innerValue || evaluateLengthExpression(h, parameters) <= 0) throw new Error('环形截面需要 0 < 内半径 < 外半径，且高度为正');
    const points: SketchPoint[] = [[r0, zero], [r1, zero], [r1, h], [r0, h]], ids = points.map(() => newId());
    const primitives: Record<string, SketchPrimitive> = Object.fromEntries(ids.map((primitiveId, index) => [primitiveId, { type: 'line', start: points[index]!, end: points[(index + 1) % points.length]! }]));
    add(id, [{ type: 'setSketch', id, sketch: { name: '旋转截面', plane: { origin: [0, 0, 0], xAxis: [1, 0, 0], yAxis: [0, 1, 0] }, primitives, outer: ids, holes: [], retiredPrimitiveIds: [] } }]);
  });
  return <div className="properties revolve-panel"><h2>旋转成形</h2><fieldset disabled={disabled}>
    <details className="parameter-create" open={!Object.values(document.scene.nodes).some(node => node.kind === 'revolve')}><summary>新建旋转体</summary><Field label="新旋转内半径" value={inner} change={setInner}/><Field label="新旋转外半径" value={outer} change={setOuter}/><Field label="新旋转截面高度" value={height} change={setHeight}/><RevolveFields draft={draft} change={setDraft} prefix="新"/><button onClick={create}>创建轮廓并旋转</button><p className="muted">生成四条可编辑直线；内外半径以默认局部 Y 轴为基准。之后可在轮廓工具中回改截面。</p><label className="full-field"><span>已有旋转轮廓</span><select aria-label="已有旋转轮廓" value={document.scene.sketches[draft.sketchId] ? draft.sketchId : ''} onChange={event => setDraft({ ...draft, sketchId: event.target.value })}><option value="">选择轮廓</option>{Object.entries(document.scene.sketches).map(([id, sketch]) => <option value={id} key={id}>{sketch.name}</option>)}</select></label><button disabled={!document.scene.sketches[draft.sketchId]} onClick={() => run(session, () => add(draft.sketchId))}>从此轮廓新建旋转体</button></details>
    {document.version === 4 && <details className="parameter-create"><summary>导入旧 Scene 副本</summary><p className="muted">在空白 Scene 中导入兼容的旧版原生 ZIP，创建可编辑副本。原始文档保留；检查结果后保存。</p><button onClick={importLegacy}>导入旧 Scene 为旋转副本</button></details>}
  </fieldset></div>;
}

export function RevolveProperties({ session, document, id, node }: { session: SceneSession; document: RevolveDocument | ConstraintDocument | BooleanDocument | ComponentDocument | AssemblyDocument | MechanismDocument | SpaceDocument; id: string; node: RevolveNode }) {
  const [baseline, setBaseline] = useState(node), [draft, setDraft] = useState(() => fromNode(node)), [dirty, setDirty] = useState(false);
  usePendingForm(session, dirty);
  const stale = !valuesEqual(baseline, node), evaluation = useMemo(() => evaluateSceneGeometry(document), [document]), geometry = evaluation.geometries[id];
  useEffect(() => { if (!dirty && !valuesEqual(baseline, node)) { setBaseline(node); setDraft(fromNode(node)); } }, [node, baseline, dirty]);
  const change = (value: RevolveDraft) => { setDraft(value); setDirty(true); };
  const reset = () => { setBaseline(node); setDraft(fromNode(node)); setDirty(false); };
  if (geometry?.type !== 'mesh' || !('analyticVolume' in geometry)) return null;
  return <section><h3>旋转参数</h3><label className="full-field"><span>源轮廓</span><select aria-label="旋转源轮廓" value={draft.sketchId} onChange={event => change({ ...draft, sketchId: event.target.value })}>{Object.entries(document.scene.sketches).map(([sketchId, sketch]) => <option key={sketchId} value={sketchId}>{sketch.name}</option>)}</select></label><RevolveFields draft={draft} change={change}/>
    {dirty && <p className="sketch-validation" role="status">旋转参数草稿尚未应用；先应用旋转参数，再保存。</p>}{stale && dirty && <p className="sketch-validation" role="status">旋转对象已改变，本地草稿已保留；重新载入旋转参数后再应用。</p>}
    <div className="sketch-actions"><button disabled={!dirty || stale} onClick={() => run(session, () => { if (!valuesEqual(session.state.document.scene.nodes[id], baseline)) throw new Error('旋转对象已改变，请重新载入后再应用'); session.apply([{ type: 'setRevolve', id, ...parseDraft(draft, baseline) }]); const accepted = session.state.document.scene.nodes[id] as RevolveNode; setBaseline(accepted); setDraft(fromNode(accepted)); setDirty(false); })}>应用旋转参数</button><button onClick={reset}>重新载入旋转参数</button></div><output aria-label="旋转体积（立方毫米）">{text(geometry.volume * 1e9)} mm³</output><p className="muted">解析体积 {text(geometry.analyticVolume * 1e9)} mm³；轮廓与旋转离散体积误差上限 {text(geometry.volumeErrorBound * 1e9)} mm³。未计对象缩放。</p>
  </section>;
}
