import { useEffect, useMemo, useState } from 'react';
import { evaluateLengthExpression, evaluateSceneGeometry, evaluateSketch, formatParameterExpression, identityTransform, newId, parseParameterExpression, solveSketchConstraints, sketchDependents, SceneConstraintError, valuesEqual, type LengthParameter, type ParameterExpression, type SceneNode, type Sketch, type SketchDocument, type RevolveDocument, type ConstraintDocument, type BooleanDocument, type ComponentDocument, type AssemblyDocument, type MechanismDocument, type SpaceDocument, type SketchPrimitive, type Vec3 } from '@societas/scene-core';
import type { SceneSession } from './session.js';
import { usePendingForm } from './pending-form.js';
import { ExpressionField } from './parameters-panel.js';
import { ConstraintFields, constraintDraft, emptyConstraintSystem, parseConstraintDraft, rectangleConstraintSystem, type ConstraintSystemDraft, type PrimitiveIdentity } from './constraint-fields.js';

const run = (session: SceneSession, action: () => void): void => { try { action(); } catch (error) { session.report(error); } };
const numberText = (value: number): string => String(Number(value.toPrecision(10)));
const parameterNames = (parameters: Record<string, LengthParameter>): Record<string, string> => Object.fromEntries(Object.entries(parameters).map(([id, parameter]) => [id, parameter.name]));
const planes: Record<string, Pick<Sketch['plane'], 'xAxis' | 'yAxis'>> = {
  XY: { xAxis: [1, 0, 0], yAxis: [0, 1, 0] },
  XZ: { xAxis: [1, 0, 0], yAxis: [0, 0, 1] },
  XZUp: { xAxis: [1, 0, 0], yAxis: [0, 0, -1] },
  YZ: { xAxis: [0, 1, 0], yAxis: [0, 0, 1] },
};
type PointDraft = [string, string];
type PrimitiveDraft = { type: 'line'; start: PointDraft; end: PointDraft } | { type: 'circle'; center: PointDraft; radius: string } | { type: 'arc'; center: PointDraft; radius: string; startAngle: string; sweepAngle: string };
interface SketchDraft { name: string; plane: Sketch['plane']; origin: [string, string, string]; primitives: Record<string, PrimitiveDraft>; outer: string[]; holes: string[][]; retiredPrimitiveIds: string[] }

function toDraft(sketch: Sketch, parameters: Record<string, LengthParameter>): SketchDraft {
  const expression = (value: ParameterExpression) => formatParameterExpression(value, parameters);
  const point = (value: [ParameterExpression, ParameterExpression]): PointDraft => [expression(value[0]), expression(value[1])];
  return { ...sketch, plane: structuredClone(sketch.plane), origin: sketch.plane.origin.map(value => String(value * 1000)) as [string, string, string], primitives: Object.fromEntries(Object.entries(sketch.primitives).map(([id, primitive]) => [id, primitive.type === 'line' ? { type: 'line', start: point(primitive.start), end: point(primitive.end) } : primitive.type === 'circle' ? { type: 'circle', center: point(primitive.center), radius: expression(primitive.radius) } : { type: 'arc', center: point(primitive.center), radius: expression(primitive.radius), startAngle: String(primitive.startAngle), sweepAngle: String(primitive.sweepAngle) }])) };
}
function fromDraft(draft: SketchDraft, parameters: Record<string, LengthParameter>): Sketch {
  const expression = (text: string) => parseParameterExpression(text, parameters);
  const point = (value: PointDraft): [ParameterExpression, ParameterExpression] => [expression(value[0]), expression(value[1])];
  const number = (text: string): number => { if (!text.trim() || !Number.isFinite(Number(text))) throw new Error('基准原点和圆弧角度必须是有限数值'); return Number(text); };
  return { name: draft.name, plane: { ...draft.plane, origin: draft.origin.map(value => number(value) / 1000) as Vec3 }, outer: draft.outer, holes: draft.holes, retiredPrimitiveIds: draft.retiredPrimitiveIds, primitives: Object.fromEntries(Object.entries(draft.primitives).map(([id, primitive]): [string, SketchPrimitive] => [id, primitive.type === 'line' ? { type: 'line', start: point(primitive.start), end: point(primitive.end) } : primitive.type === 'circle' ? { type: 'circle', center: point(primitive.center), radius: expression(primitive.radius) } : { type: 'arc', center: point(primitive.center), radius: expression(primitive.radius), startAngle: number(primitive.startAngle), sweepAngle: number(primitive.sweepAngle) }])) };
}
function TextField({ label, value, change }: { label: string; value: string; change(value: string): void }) {
  return <label className="full-field"><span>{label}</span><input aria-label={label} value={value} onChange={event => change(event.target.value)}/></label>;
}
function PlaneFields({ plane, origin, change }: { plane: Sketch['plane']; origin: SketchDraft['origin']; change(plane: Sketch['plane'], origin: SketchDraft['origin']): void }) {
  const selected = Object.entries(planes).find(([, axes]) => valuesEqual(axes.xAxis, plane.xAxis) && valuesEqual(axes.yAxis, plane.yAxis))?.[0] ?? 'custom';
  return <><label className="full-field"><span>轮廓基准平面</span><select aria-label="轮廓基准平面" value={selected} onChange={event => { const axes = planes[event.target.value]; if (axes) change({ ...plane, ...axes }, origin); }}><option value="XY">XY · 沿 +Z 拉伸</option><option value="XZ">XZ · 沿 −Y 拉伸</option><option value="XZUp">XZ · 沿 +Y 拉伸</option><option value="YZ">YZ · 沿 +X 拉伸</option>{selected === 'custom' && <option value="custom">文档自定义正交基准</option>}</select></label><div className="sketch-origin">{(['X', 'Y', 'Z'] as const).map((axis, index) => <TextField key={axis} label={`基准原点 ${axis}（mm）`} value={origin[index]!} change={value => { const next = [...origin] as SketchDraft['origin']; next[index] = value; change(plane, next); }}/>)}</div></>;
}

function SketchSourceEditor({ session, document, id, sketch }: { session: SceneSession; document: SketchDocument | RevolveDocument | ConstraintDocument | BooleanDocument | ComponentDocument | AssemblyDocument | MechanismDocument | SpaceDocument; id: string; sketch: Sketch }) {
  const parameters = document.scene.parameters, system = 'sketchConstraints' in document.scene ? document.scene.sketchConstraints[id] : undefined;
  const [baseline, setBaseline] = useState(sketch), [draft, setDraft] = useState(() => toDraft(sketch, parameters)), [dirty, setDirty] = useState(false);
  usePendingForm(session, dirty);
  const [baselineSystem, setBaselineSystem] = useState(system), [constraints, setConstraints] = useState<ConstraintSystemDraft | null>(() => system ? constraintDraft(system, parameters) : null);
  const [bindings, setBindings] = useState(() => parameterNames(parameters));
  const currentBindings = parameterNames(parameters), stale = !valuesEqual(baseline, sketch) || !valuesEqual(baselineSystem, system) || !valuesEqual(bindings, currentBindings);
  const documentEvaluation = useMemo(() => evaluateSceneGeometry(document), [document]);
  const reset = () => { setBaseline(sketch); setBaselineSystem(system); setBindings(currentBindings); setDraft(toDraft(sketch, parameters)); setConstraints(system ? constraintDraft(system, parameters) : null); setDirty(false); };
  useEffect(() => { if (!dirty && (!valuesEqual(baseline, sketch) || !valuesEqual(baselineSystem, system) || !valuesEqual(bindings, parameterNames(parameters)))) { setBaseline(sketch); setBaselineSystem(system); setBindings(parameterNames(parameters)); setDraft(toDraft(sketch, parameters)); setConstraints(system ? constraintDraft(system, parameters) : null); } }, [sketch, system, parameters, baseline, baselineSystem, bindings, dirty]);
  const change = (next: SketchDraft) => { setDraft(next); setDirty(true); };
  const preview = useMemo(() => {
    let solved: ReturnType<typeof solveSketchConstraints> | null = null;
    if (stale && dirty) return { result: null, solved, diagnostics: null, conflicts: [], error: '源轮廓、约束或参数名称已改变，请重新载入轮廓' };
    try { const candidate = fromDraft(draft, parameters); solved = constraints ? solveSketchConstraints(candidate, parseConstraintDraft(constraints, parameters), documentEvaluation.parameters) : null; const result = evaluateSketch(solved?.sketch ?? candidate, documentEvaluation.parameters); return { result, solved, diagnostics: solved?.diagnostics, conflicts: [], error: null }; }
    catch (error) { return { result: null, solved, diagnostics: error instanceof SceneConstraintError ? error.diagnostics : solved?.diagnostics, conflicts: error instanceof SceneConstraintError ? error.constraintIds : [], error: error instanceof Error ? error.message : String(error) }; }
  }, [draft, constraints, documentEvaluation, parameters, stale, dirty]);
  const loops = [draft.outer, ...draft.holes];
  const removePrimitive = (loopIndex: number, primitiveId: string) => {
    const primitives = { ...draft.primitives }; delete primitives[primitiveId];
    const next = loops.map((loop, index) => index === loopIndex ? loop.filter(value => value !== primitiveId) : loop);
    const retiredPrimitiveIds = baseline.primitives[primitiveId] ? [...new Set([...draft.retiredPrimitiveIds, primitiveId])] : draft.retiredPrimitiveIds;
    change({ ...draft, primitives, outer: next[0]!, holes: next.slice(1), retiredPrimitiveIds });
  };
  const addPrimitive = (loopIndex: number, type: PrimitiveDraft['type']) => {
    const primitiveId = newId(), primitive: PrimitiveDraft = type === 'line' ? { type, start: ['0 mm', '0 mm'], end: ['10 mm', '0 mm'] } : type === 'circle' ? { type, center: ['40 mm', '20 mm'], radius: '5 mm' } : { type, center: ['0 mm', '0 mm'], radius: '10 mm', startAngle: '0', sweepAngle: String(Math.PI) };
    const next = loops.map((loop, index) => index === loopIndex ? [...loop, primitiveId] : loop);
    change({ ...draft, primitives: { ...draft.primitives, [primitiveId]: primitive }, outer: next[0]!, holes: next.slice(1) });
  };
  const affected = sketchDependents(document, [id]).map(nodeId => document.scene.nodes[nodeId]!.name);
  const result = preview.result, construction = Object.values(preview.solved?.constructionLines ?? {}), points = [...(result?.loops.flat() ?? []), ...construction.flatMap(line => [line.start, line.end])];
  const identities: PrimitiveIdentity[] = Object.entries(draft.primitives).map(([primitiveId, primitive]) => { const loop = loops.findIndex(value => value.includes(primitiveId)), index = loop < 0 ? -1 : loops[loop]!.indexOf(primitiveId); return { id: primitiveId, type: primitive.type, name: `${loop === 0 ? '外轮廓' : `孔${loop}`} 图元${index + 1}` }; });
  const bounds = points.length ? { minX: Math.min(...points.map(point => point[0])), maxX: Math.max(...points.map(point => point[0])), minY: Math.min(...points.map(point => point[1])), maxY: Math.max(...points.map(point => point[1])) } : null;
  const padding = bounds ? Math.max(bounds.maxX - bounds.minX, bounds.maxY - bounds.minY) * .08 : 0;
  return <div className="sketch-source-editor">
    <TextField label="轮廓名称" value={draft.name} change={name => change({ ...draft, name })}/>
    <PlaneFields plane={draft.plane} origin={draft.origin} change={(plane, origin) => change({ ...draft, plane, origin })}/>
    <p className="muted">{constraints ? '下面的坐标和半径是源初值，修改它们不一定移动已约束实体；应修改尺寸或固定条件。求解值只用于预览，不写回初值。' : '坐标和半径支持长度参数。'}图元按列表顺序连接；整圆单独成环。圆弧角度使用弧度，正值逆时针。</p>
    {result && bounds && <svg className="sketch-preview" role="img" aria-label="轮廓二维预览" viewBox={`${bounds.minX - padding} ${-bounds.maxY - padding} ${bounds.maxX - bounds.minX + 2 * padding} ${bounds.maxY - bounds.minY + 2 * padding}`}><path d={result.loops.map(loop => `M ${loop.map(point => `${point[0]} ${-point[1]}`).join(' L ')} Z`).join(' ')} fillRule="evenodd" vectorEffect="non-scaling-stroke"/>{construction.map((line, index) => <line key={index} x1={line.start[0]} y1={-line.start[1]} x2={line.end[0]} y2={-line.end[1]} vectorEffect="non-scaling-stroke"/>)}</svg>}
    {preview.diagnostics && <output aria-label="约束求解状态" className="constraint-diagnostics">{preview.conflicts.length ? '约束冲突' : preview.diagnostics.degreesOfFreedom ? `欠约束：${preview.diagnostics.degreesOfFreedom} 个自由度` : '完全约束：0 个自由度'}；秩 {preview.diagnostics.rank}/{preview.diagnostics.variables}；最大残差 {numberText(preview.diagnostics.maxResidual * 1000)} mm</output>}
    {preview.error && <p className="sketch-validation" role="status">轮廓草稿：{preview.error}。已保存的实体保持不变。</p>}
    {preview.conflicts.length > 0 && <div className="sketch-actions">{preview.conflicts.map(constraintId => <button key={constraintId} onClick={event => { const element = event.currentTarget.closest('.sketch-source-editor')?.querySelector<HTMLDetailsElement>(`[data-constraint-id="${constraintId}"]`); if (element) { element.open = true; element.scrollIntoView({ block: 'center' }); } }}>定位约束 {constraintId.slice(0, 8)}</button>)}</div>}
    {loops.map((loop, loopIndex) => { const loopName = loopIndex === 0 ? '外轮廓' : `孔${loopIndex}`; return <section className="sketch-loop" key={loopIndex}><h3>{loopName}</h3>
      {loop.map((primitiveId, primitiveIndex) => { const primitive = draft.primitives[primitiveId]!, label = `${loopName} 图元${primitiveIndex + 1}`;
        const patch = (value: PrimitiveDraft) => change({ ...draft, primitives: { ...draft.primitives, [primitiveId]: value } });
        const pointFields = (field: 'start' | 'end' | 'center', caption: string, value: PointDraft) => <div className="sketch-point">{(['X', 'Y'] as const).map((axis, index) => <TextField key={axis} label={`${label} ${caption} ${axis}`} value={value[index]!} change={text => { const point = [...value] as PointDraft; point[index] = text; patch({ ...primitive, [field]: point }); }}/>)}</div>;
        return <details className="sketch-primitive" key={primitiveId}><summary>{primitiveIndex + 1}. {{ line: '直线', circle: '整圆', arc: '圆弧' }[primitive.type]} · {primitiveId.slice(0, 8)}</summary>
          {preview.solved && (() => { const solved = preview.solved.sketch.primitives[primitiveId]!; const point = (value: [ParameterExpression, ParameterExpression]) => value.map(coordinate => numberText(evaluateLengthExpression(coordinate, documentEvaluation.parameters) * 1000)).join(', '); return <p className="muted" aria-label={`${label} 求解值`}>{solved.type === 'line' ? `求解起点 (${point(solved.start)}) mm；终点 (${point(solved.end)}) mm` : `求解圆心 (${point(solved.center)}) mm；半径 ${numberText(evaluateLengthExpression(solved.radius, documentEvaluation.parameters) * 1000)} mm`}</p>; })()}
          {primitive.type === 'line' ? <>{pointFields('start', '起点', primitive.start)}{pointFields('end', '终点', primitive.end)}</> : <>{pointFields('center', '圆心', primitive.center)}<TextField label={`${label} 半径`} value={primitive.radius} change={radius => patch({ ...primitive, radius })}/>{primitive.type === 'arc' && <><TextField label={`${label} 起角（弧度）`} value={primitive.startAngle} change={startAngle => patch({ ...primitive, startAngle })}/><TextField label={`${label} 扫角（弧度）`} value={primitive.sweepAngle} change={sweepAngle => patch({ ...primitive, sweepAngle })}/></>}</>}
          <div className="sketch-actions"><button aria-label={`${label} 上移`} disabled={primitiveIndex === 0} onClick={() => { const reordered = [...loop]; [reordered[primitiveIndex - 1], reordered[primitiveIndex]] = [reordered[primitiveIndex]!, reordered[primitiveIndex - 1]!]; const next = loops.map((value, index) => index === loopIndex ? reordered : value); change({ ...draft, outer: next[0]!, holes: next.slice(1) }); }}>上移</button><button aria-label={`删除${label}`} onClick={() => removePrimitive(loopIndex, primitiveId)}>删除图元</button></div>
        </details>;
      })}
      <div className="sketch-actions">{(['line', 'circle', 'arc'] as const).map(type => <button key={type} aria-label={`${loopName} 添加${{ line: '直线', circle: '整圆', arc: '圆弧' }[type]}`} onClick={() => addPrimitive(loopIndex, type)}>+ {{ line: '直线', circle: '整圆', arc: '圆弧' }[type]}</button>)}{loopIndex > 0 && <button aria-label={`删除${loopName}`} onClick={() => { const ids = new Set(loop), primitives = Object.fromEntries(Object.entries(draft.primitives).filter(([primitiveId]) => !ids.has(primitiveId))); change({ ...draft, primitives, holes: draft.holes.filter((_, index) => index !== loopIndex - 1), retiredPrimitiveIds: [...new Set([...draft.retiredPrimitiveIds, ...loop.filter(primitiveId => baseline.primitives[primitiveId])])] }); }}>删除孔</button>}</div>
    </section>; })}
    {'sketchConstraints' in document.scene && (constraints ? <ConstraintFields draft={constraints} baseline={baselineSystem} primitives={identities} conflicts={preview.conflicts} change={value => { setConstraints(value); setDirty(true); }}/> : <><p className="muted">此轮廓仍直接使用源表达式。启用约束后，直线和整圆的坐标成为求解初值；圆弧联动不受支持。</p><button onClick={() => { setConstraints(constraintDraft(emptyConstraintSystem(), parameters)); setDirty(true); }}>启用轮廓约束</button></>)}
    <div className="sketch-actions"><button onClick={() => change({ ...draft, holes: [...draft.holes, []] })}>添加孔轮廓</button><button onClick={reset}>重新载入轮廓</button></div>
    {stale && dirty && <p className="sketch-validation" role="status">轮廓源、约束或参数名称已更新，本地草稿已保留。重新载入轮廓后再应用。</p>}
    {dirty && <p className="sketch-validation" role="status">轮廓草稿尚未应用；先应用轮廓，再保存。</p>}
    <p className="muted">应用会更新：{affected.join('、') || '无实体引用'}。编辑草稿不会修改实体，应用后一次撤销可回退。</p>
    <button className="primary" disabled={!dirty || stale} onClick={() => run(session, () => { const current = session.state.document; if (!('sketches' in current.scene) || !valuesEqual(current.scene.sketches[id], baseline) || !valuesEqual('sketchConstraints' in current.scene ? current.scene.sketchConstraints[id] : undefined, baselineSystem) || !valuesEqual(parameterNames(current.scene.parameters), bindings)) throw new Error('轮廓源或约束已改变，请重新载入后再应用'); const candidate = fromDraft(draft, current.scene.parameters); session.apply([constraints ? { type: 'setSketchConstraints', sketchId: id, system: parseConstraintDraft(constraints, current.scene.parameters), sketch: candidate } : { type: 'setSketch', id, sketch: candidate }]); const acceptedDocument = session.state.document as SketchDocument | RevolveDocument | ConstraintDocument | BooleanDocument | ComponentDocument | AssemblyDocument | MechanismDocument | SpaceDocument, accepted = acceptedDocument.scene.sketches[id]!, acceptedSystem = 'sketchConstraints' in acceptedDocument.scene ? acceptedDocument.scene.sketchConstraints[id] : undefined; setBaseline(accepted); setBaselineSystem(acceptedSystem); setBindings(parameterNames(current.scene.parameters)); setDraft(toDraft(accepted, current.scene.parameters)); setConstraints(acceptedSystem ? constraintDraft(acceptedSystem, current.scene.parameters) : null); setDirty(false); })}>应用轮廓</button>
  </div>;
}

export function SketchPanel({ session, importLegacy }: { session: SceneSession; importLegacy(): void }) {
  const document = session.state.document, [selected, setSelected] = useState('');
  const [width, setWidth] = useState('80 mm'), [height, setHeight] = useState('40 mm'), [diameter, setDiameter] = useState('10 mm'), [depth, setDepth] = useState('5 mm'), [hole, setHole] = useState(true);
  const selectedNodeId = session.state.selected.length === 1 ? session.state.selected[0] : undefined, selectedNode = selectedNodeId ? document.scene.nodes[selectedNodeId] : undefined;
  const selectedSketchId = selectedNode?.kind === 'extrusion' || selectedNode?.kind === 'revolve' ? selectedNode.sketchId : undefined;
  useEffect(() => { if (selectedSketchId) setSelected(selectedSketchId); }, [selectedNodeId, selectedSketchId]);
  if (document.version !== 3 && document.version !== 4 && document.version !== 5 && document.version !== 6 && document.version !== 7 && document.version !== 8 && document.version !== 9 && document.version !== 10) return null;
  const disabled = session.state.readOnly || session.state.saving || session.state.restoring, sketch = document.scene.sketches[selected];
  const addExtrusion = (sketchId: string, operations: Parameters<SceneSession['apply']>[0] = []) => {
    const id = newId(), materialId = newId();
    session.apply([...operations, { type: 'createNode', id, node: { kind: 'extrusion', name: '轮廓拉伸', parentId: null, order: Object.keys(document.scene.nodes).length, visible: true, locked: false, transform: identityTransform(), sketchId, height: parseParameterExpression(depth, document.scene.parameters), materialId }, material: { name: '拉伸材质', type: 'standard', baseColor: '#8dace0', roughness: .55, metalness: 0 } }]);
    setSelected(sketchId); session.select([id]);
  };
  const create = () => run(session, () => {
    const parse = (text: string) => parseParameterExpression(text, document.scene.parameters), zero = parse('0 mm'), w = parse(width), h = parse(height), radius = hole ? parse(`(${diameter}) / 2`) : undefined, id = newId();
    const values = evaluateSceneGeometry(document).parameters;
    const seed = (expression: ParameterExpression, factor = 1): ParameterExpression => [{ type: 'literal', value: evaluateLengthExpression(expression, values) * factor, unit: 'm' }];
    const initialWidth = 'sketchConstraints' in document.scene ? seed(w) : w, initialHeight = 'sketchConstraints' in document.scene ? seed(h) : h;
    const corners: [ParameterExpression, ParameterExpression][] = [[zero, zero], [initialWidth, zero], [initialWidth, initialHeight], [zero, initialHeight]], outer = corners.map(() => newId());
    const primitives: Record<string, SketchPrimitive> = Object.fromEntries(outer.map((primitiveId, index) => [primitiveId, { type: 'line', start: corners[index]!, end: corners[(index + 1) % 4]! }]));
    const holes: string[][] = [];
    if (radius) { const circleId = newId(); primitives[circleId] = { type: 'circle', center: 'sketchConstraints' in document.scene ? [seed(w, .5), seed(h, .5)] : [parse(`(${width}) / 2`), parse(`(${height}) / 2`)], radius: 'sketchConstraints' in document.scene ? seed(radius) : radius }; holes.push([circleId]); }
    const sketch: Sketch = { name: '矩形轮廓', plane: { origin: [0, 0, 0], ...planes['XY']! }, primitives, outer, holes, retiredPrimitiveIds: [] };
    addExtrusion(id, ['sketchConstraints' in document.scene ? { type: 'setSketchConstraints', sketchId: id, sketch, system: rectangleConstraintSystem(sketch, w, h, radius) } : { type: 'setSketch', id, sketch }]);
  });
  return <div className="properties sketch-panel"><h2>{'sketchConstraints' in document.scene ? '约束轮廓与拉伸' : '轮廓与拉伸'}</h2><fieldset disabled={disabled}>
    <details className="parameter-create" open={!Object.keys(document.scene.sketches).length}><summary>新建矩形轮廓</summary><TextField label="新轮廓宽度" value={width} change={setWidth}/><TextField label="新轮廓高度" value={height} change={setHeight}/><label className="check-field"><input aria-label="创建中心圆孔" type="checkbox" checked={hole} onChange={event => setHole(event.target.checked)}/>中心圆孔</label>{hole && <TextField label="新轮廓孔直径" value={diameter} change={setDiameter}/>}<TextField label="新拉伸高度" value={depth} change={setDepth}/><button onClick={create}>创建轮廓并拉伸</button><p className="muted">四条直线和圆孔均保留为可编辑源图元。也可在下方替换为直线、整圆或圆弧组合。</p></details>
    <label className="full-field"><span>编辑轮廓</span><select disabled={session.hasPendingForms} aria-label="编辑轮廓" value={sketch ? selected : ''} onChange={event => setSelected(event.target.value)}><option value="">选择轮廓</option>{Object.entries(document.scene.sketches).map(([id, value]) => <option key={id} value={id}>{value.name}</option>)}</select></label>
    {sketch && <><SketchSourceEditor key={selected} session={session} document={document} id={selected} sketch={sketch}/><div className="sketch-actions"><button onClick={() => run(session, () => addExtrusion(selected))}>从此轮廓新建拉伸</button><button onClick={() => run(session, () => session.apply([{ type: 'deleteSketch', id: selected }]))}>删除轮廓</button></div></>}
    {document.version === 3 && <details className="parameter-create"><summary>导入旧 Scene 副本</summary><p className="muted">在空白 Scene 中导入兼容的旧版原生 ZIP，创建可编辑副本。原始文档保留；检查结果后保存。</p><button onClick={importLegacy}>导入旧 Scene 为轮廓副本</button></details>}
    {document.version === 5 && <details className="parameter-create"><summary>导入旧 Scene 副本</summary><p className="muted">在空白 Scene 中导入兼容的旧版原生 ZIP，创建可编辑副本。原始文档保留；检查结果后保存。</p><button onClick={importLegacy}>导入旧 Scene 为约束副本</button></details>}
  </fieldset></div>;
}

export function ExtrusionProperties({ session, document, id, node }: { session: SceneSession; document: SketchDocument | RevolveDocument | ConstraintDocument | BooleanDocument | ComponentDocument | AssemblyDocument | MechanismDocument | SpaceDocument; id: string; node: Extract<SceneNode, { kind: 'extrusion' }> }) {
  const evaluation = useMemo(() => evaluateSceneGeometry(document), [document]), geometry = evaluation.geometries[id];
  if (geometry?.type !== 'mesh' || !('analyticVolume' in geometry)) return null;
  return <section><h3>拉伸尺寸</h3><label className="full-field"><span>源轮廓</span><select aria-label="拉伸源轮廓" value={node.sketchId} onChange={event => run(session, () => session.apply([{ type: 'setExtrusion', id, sketchId: event.target.value, height: node.height }]))}>{Object.entries(document.scene.sketches).map(([sketchId, sketch]) => <option key={sketchId} value={sketchId}>{sketch.name}</option>)}</select></label><ExpressionField session={session} label="拉伸高度表达式" expression={node.height} parameters={document.scene.parameters} commit={height => session.apply([{ type: 'setExtrusion', id, sketchId: node.sketchId, height }])}/><output aria-label="拉伸体积（立方毫米）">{numberText(geometry.volume * 1e9)} mm³</output><p className="muted">解析体积 {numberText(geometry.analyticVolume * 1e9)} mm³；圆弧离散体积误差上限 {numberText(geometry.volumeErrorBound * 1e9)} mm³。未计对象缩放。</p></section>;
}
