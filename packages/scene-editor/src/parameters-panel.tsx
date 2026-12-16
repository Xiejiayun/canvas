import { useEffect, useMemo, useState } from 'react';
import { evaluateSceneGeometry, formatParameterExpression, identityTransform, newId, parseParameterExpression, type LengthParameter, type ParameterExpression, type PrototypeDocument, type SketchDocument, type RevolveDocument, type ConstraintDocument, type BooleanDocument, type ComponentDocument, type AssemblyDocument, type MechanismDocument, type SpaceDocument, type SceneNode } from '@societas/scene-core';
import type { SceneSession } from './session.js';
import { usePendingForm } from './pending-form.js';

const run = (session: SceneSession, action: () => void): void => { try { action(); } catch (error) { session.report(error); } };
const millimetres = (metres: number): string => String(Number((metres * 1000).toPrecision(10)));

export function ExpressionField({ session, label, expression, parameters, commit }: { session: SceneSession; label: string; expression: ParameterExpression; parameters: Record<string, LengthParameter>; commit(value: ParameterExpression): void }) {
  const formatted = formatParameterExpression(expression, parameters), [text, setText] = useState(formatted), [invalid, setInvalid] = useState(false);
  usePendingForm(session, invalid && text !== formatted);
  useEffect(() => { setText(formatted); setInvalid(false); }, [formatted]);
  const reset = () => { setText(formatted); setInvalid(false); session.clearError(); };
  return <div className="expression-field"><label className="full-field"><span>{label}</span><input aria-label={label} aria-invalid={invalid || undefined} value={text} onChange={event => { const next = event.target.value; setText(next); if (next === formatted) setInvalid(false); }} onBlur={() => { if (text === formatted) { setInvalid(false); return; } try { const parsed = parseParameterExpression(text, parameters); setInvalid(false); run(session, () => commit(parsed)); } catch (error) { setInvalid(true); session.report(error); } }} onKeyDown={event => { if (event.nativeEvent.isComposing) return; if (event.key === 'Enter') event.currentTarget.blur(); else if (event.key === 'Escape' && text !== formatted) { event.preventDefault(); event.stopPropagation(); reset(); } }}/></label>{invalid && text !== formatted && <div className="sketch-actions"><span className="sketch-validation" role="status">表达式尚未生效；修正或重置后可保存或关闭。</span><button type="button" onClick={reset}>重置 {label}</button></div>}</div>;
}

export function ParametersPanel({ session, importLegacy }: { session: SceneSession; importLegacy(): void }) {
  const document = session.state.document;
  const [name, setName] = useState('width'), [expression, setExpression] = useState('120 mm');
  const [dimensions, setDimensions] = useState({ width: 'width', height: '32 mm', depth: '80 mm' });
  const evaluation = useMemo(() => document.version !== 1 ? evaluateSceneGeometry(document) : null, [document]);
  if (document.version === 1 || !evaluation) return null;
  const disabled = session.state.readOnly || session.state.saving || session.state.restoring;
  const addBox = () => run(session, () => {
    const id = newId(), materialId = newId();
    const parsed = { width: parseParameterExpression(dimensions.width, document.scene.parameters), height: parseParameterExpression(dimensions.height, document.scene.parameters), depth: parseParameterExpression(dimensions.depth, document.scene.parameters) };
    session.apply([{ type: 'createNode', id, node: { kind: 'parametric-box', name: '参数箱体', parentId: null, order: Object.keys(document.scene.nodes).length, visible: true, locked: false, transform: identityTransform(), dimensions: parsed, materialId }, material: { name: '原型材质', type: 'standard', baseColor: '#8dace0', roughness: 0.55, metalness: 0 } }]);
    session.select([id]);
  });
  return <div className="properties parameter-panel"><h2>参数原型</h2><fieldset disabled={disabled}>
    <p className="muted">长度支持 mm、cm、m；表达式可引用参数名称并使用 + - * / 和括号。</p>
    {Object.entries(document.scene.parameters).map(([id, parameter]) => <section key={id} className="parameter-row">
      <label className="full-field"><span>参数名称</span><input aria-label={`参数 ${parameter.name} 名称`} key={parameter.name} defaultValue={parameter.name} onBlur={event => { if (event.target.value !== parameter.name) run(session, () => session.apply([{ type: 'setParameter', id, parameter: { ...parameter, name: event.target.value } }])); }}/></label>
      <ExpressionField session={session} label={`${parameter.name} 表达式`} expression={parameter.expression} parameters={document.scene.parameters} commit={value => run(session, () => session.apply([{ type: 'setParameter', id, parameter: { ...parameter, expression: value } }]))}/>
      <div className="parameter-value"><output aria-label={`${parameter.name} 求值`}>{millimetres(evaluation.parameters[id]!)} mm</output><button aria-label={`删除参数 ${parameter.name}`} onClick={() => run(session, () => session.apply([{ type: 'deleteParameter', id }]))}>删除</button></div>
    </section>)}
    <details className="parameter-create" open={!Object.keys(document.scene.parameters).length}><summary>添加长度参数</summary>
      <label className="full-field"><span>名称</span><input aria-label="新参数名称" value={name} onChange={event => setName(event.target.value)}/></label>
      <label className="full-field"><span>表达式</span><input aria-label="新参数表达式" value={expression} onChange={event => setExpression(event.target.value)}/></label>
      <button onClick={() => run(session, () => session.apply([{ type: 'setParameter', id: newId(), parameter: { name, expression: parseParameterExpression(expression, document.scene.parameters) } }]))}>创建长度参数</button>
    </details>
    <details className="parameter-create" open><summary>添加参数箱体</summary>
      {(['width', 'height', 'depth'] as const).map(axis => <label className="full-field" key={axis}><span>{({ width: '宽度', height: '高度', depth: '深度' })[axis]}</span><input aria-label={`新箱体${({ width: '宽度', height: '高度', depth: '深度' })[axis]}`} value={dimensions[axis]} onChange={event => setDimensions(previous => ({ ...previous, [axis]: event.target.value }))}/></label>)}
      <button onClick={addBox}>创建参数箱体</button><p className="muted">先创建 width = 120 mm，再使用 width × 32 mm × 80 mm。修改 width 会更新所有引用它的箱体。</p>
    </details>
    {document.version === 2 && <details className="parameter-create"><summary>导入旧 Scene 副本</summary><p className="muted">在空白 Scene 中导入兼容的旧版原生 ZIP，创建可编辑副本。原始文档保留；检查结果后保存。</p><button onClick={importLegacy}>导入旧 Scene 为原型副本</button></details>}
  </fieldset></div>;
}

export function ParametricBoxProperties({ session, document, id, node }: { session: SceneSession; document: PrototypeDocument | SketchDocument | RevolveDocument | ConstraintDocument | BooleanDocument | ComponentDocument | AssemblyDocument | MechanismDocument | SpaceDocument; id: string; node: Extract<SceneNode, { kind: 'parametric-box' }> }) {
  const evaluation = useMemo(() => evaluateSceneGeometry(document), [document]), geometry = evaluation.geometries[id]!;
  if (geometry.type !== 'box') return null;
  return <section><h3>参数箱体尺寸</h3>
    {(['width', 'height', 'depth'] as const).map(axis => <ExpressionField session={session} key={axis} label={`箱体${({ width: '宽度', height: '高度', depth: '深度' })[axis]}表达式`} expression={node.dimensions[axis]} parameters={document.scene.parameters} commit={value => run(session, () => session.apply([{ type: 'setParametricBox', id, dimensions: { ...node.dimensions, [axis]: value } }]))}/>)}
    <p className="muted">源尺寸 {millimetres(geometry.width)} × {millimetres(geometry.height)} × {millimetres(geometry.depth)} mm</p>
    <output className="parameter-volume" aria-label="箱体体积（立方毫米）">{Number((evaluation.volumes[id]! * 1e9).toPrecision(12))} mm³</output><p className="muted">体积按源尺寸计算，未计对象缩放。</p>
  </section>;
}
