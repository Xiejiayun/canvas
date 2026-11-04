import { useState } from 'react';
import { formatParameterExpression, newId, parseParameterExpression, type LengthParameter, type ParameterExpression, type Sketch, type SketchConstraint, type SketchConstraintSystem, type SketchPoint, type SketchPointRef } from '@societas/scene-core';

type PointDraft = [string, string];
type ConstraintDraft =
  | Extract<SketchConstraint, { type: 'coincident' | 'horizontal' | 'vertical' | 'equal-projection' | 'midpoint' }>
  | { type: 'fixed'; point: SketchPointRef; position: PointDraft }
  | { type: 'coordinate'; point: SketchPointRef; axis: 'x' | 'y'; value: string }
  | { type: 'dimension'; from: SketchPointRef; to: SketchPointRef; axis: 'x' | 'y'; value: string }
  | { type: 'radius'; circleId: string; value: string };
export interface ConstraintSystemDraft {
  constructionLines: Record<string, { start: PointDraft; end: PointDraft }>;
  retiredConstructionIds: string[];
  constraints: Record<string, ConstraintDraft>;
  retiredConstraintIds: string[];
}
export interface PrimitiveIdentity { id: string; name: string; type: 'line' | 'circle' | 'arc' }
const labels = { coincident: '重合', horizontal: '水平', vertical: '垂直', fixed: '固定点', coordinate: '坐标尺寸', dimension: '两点投影尺寸', radius: '圆半径', 'equal-projection': '投影长度相等', midpoint: '中点' } satisfies Record<SketchConstraint['type'], string>;
const types = Object.keys(labels) as SketchConstraint['type'][];
export const emptyConstraintSystem = (): SketchConstraintSystem => ({ constructionLines: {}, retiredConstructionIds: [], constraints: {}, retiredConstraintIds: [] });
export function constraintDraft(system: SketchConstraintSystem, parameters: Record<string, LengthParameter>): ConstraintSystemDraft {
  const expression = (value: ParameterExpression) => formatParameterExpression(value, parameters);
  const point = (value: SketchPoint): PointDraft => [expression(value[0]), expression(value[1])];
  return { ...system, constructionLines: Object.fromEntries(Object.entries(system.constructionLines).map(([id, line]) => [id, { start: point(line.start), end: point(line.end) }])), constraints: Object.fromEntries(Object.entries(system.constraints).map(([id, value]): [string, ConstraintDraft] => [id, value.type === 'fixed' ? { ...value, position: point(value.position) } : 'value' in value ? { ...value, value: expression(value.value) } : structuredClone(value)])) };
}
export function parseConstraintDraft(draft: ConstraintSystemDraft, parameters: Record<string, LengthParameter>): SketchConstraintSystem {
  const expression = (value: string) => parseParameterExpression(value, parameters);
  const point = (value: PointDraft): SketchPoint => [expression(value[0]), expression(value[1])];
  return { ...draft, constructionLines: Object.fromEntries(Object.entries(draft.constructionLines).map(([id, line]) => [id, { start: point(line.start), end: point(line.end) }])), constraints: Object.fromEntries(Object.entries(draft.constraints).map(([id, value]): [string, SketchConstraint] => [id, value.type === 'fixed' ? { ...value, position: point(value.position) } : 'value' in value ? { ...value, value: expression(value.value) } : structuredClone(value)])) };
}

/** A template made from the same editable constraints offered by the form. */
export function rectangleConstraintSystem(sketch: Sketch, width: ParameterExpression, height: ParameterExpression, radius?: ParameterExpression): SketchConstraintSystem {
  const system = emptyConstraintSystem(), add = (value: SketchConstraint) => { system.constraints[newId()] = value; };
  const point = (index: number, endpoint: 'start' | 'end'): SketchPointRef => ({ primitiveId: sketch.outer[index]!, point: endpoint });
  sketch.outer.forEach((lineId, index) => {
    add({ type: 'coincident', a: point(index, 'end'), b: point((index + 1) % 4, 'start') });
    add({ type: index % 2 === 0 ? 'horizontal' : 'vertical', lineId });
  });
  const first = sketch.primitives[sketch.outer[0]!]!;
  if (first.type !== 'line') throw new Error('矩形模板需要直线');
  add({ type: 'fixed', point: point(0, 'start'), position: first.start });
  add({ type: 'dimension', from: point(0, 'start'), to: point(0, 'end'), axis: 'x', value: width });
  add({ type: 'dimension', from: point(1, 'start'), to: point(1, 'end'), axis: 'y', value: height });
  const circleId = sketch.holes[0]?.[0], circle = circleId ? sketch.primitives[circleId] : undefined;
  if (circleId && circle?.type === 'circle') {
    add({ type: 'midpoint', point: { primitiveId: circleId, point: 'center' }, start: point(0, 'start'), end: point(2, 'start') });
    add({ type: 'radius', circleId, value: radius ?? circle.radius });
  }
  return system;
}

function Field({ label, value, change }: { label: string; value: string; change(value: string): void }) {
  return <label className="full-field"><span>{label}</span><input aria-label={label} value={value} onChange={event => change(event.target.value)}/></label>;
}
function Select({ label, value, choices, change }: { label: string; value: string; choices: { value: string; label: string }[]; change(value: string): void }) {
  return <label className="full-field"><span>{label}</span><select aria-label={label} value={value} onChange={event => change(event.target.value)}>{!choices.some(choice => choice.value === value) && <option value={value}>{value ? `已缺失：${value}` : '选择引用'}</option>}{choices.map(choice => <option value={choice.value} key={choice.value}>{choice.label}</option>)}</select></label>;
}
export function ConstraintFields({ draft, baseline, primitives, conflicts, change }: { draft: ConstraintSystemDraft; baseline: SketchConstraintSystem | undefined; primitives: PrimitiveIdentity[]; conflicts: string[]; change(value: ConstraintSystemDraft): void }) {
  const [newType, setNewType] = useState<SketchConstraint['type']>('coincident');
  const lines = [...primitives.filter(value => value.type === 'line'), ...Object.keys(draft.constructionLines).map((id, index) => ({ id, type: 'line' as const, name: `构造线${index + 1}` }))];
  const entities = [...lines, ...primitives.filter(value => value.type === 'circle')];
  const points = entities.flatMap(entity => (entity.type === 'line' ? ['start', 'end'] as const : ['center'] as const).map(point => ({ value: JSON.stringify({ primitiveId: entity.id, point }), label: `${entity.name} ${{ start: '起点', end: '终点', center: '圆心' }[point]} · ${entity.id.slice(0, 8)}` })));
  const lineChoices = lines.map(value => ({ value: value.id, label: `${value.name} · ${value.id.slice(0, 8)}` })), circleChoices = primitives.filter(value => value.type === 'circle').map(value => ({ value: value.id, label: `${value.name} · ${value.id.slice(0, 8)}` }));
  const defaultPoint = (index = 0): SketchPointRef => points[index] ? JSON.parse(points[index]!.value) as SketchPointRef : { primitiveId: '', point: 'start' };
  const initial = (type: SketchConstraint['type']): ConstraintDraft => {
    switch (type) {
      case 'coincident': return { type, a: defaultPoint(), b: defaultPoint(1) };
      case 'horizontal': case 'vertical': return { type, lineId: lines[0]?.id ?? '' };
      case 'fixed': return { type, point: defaultPoint(), position: ['0 mm', '0 mm'] };
      case 'coordinate': return { type, point: defaultPoint(), axis: 'x', value: '0 mm' };
      case 'dimension': return { type, from: defaultPoint(), to: defaultPoint(1), axis: 'x', value: '10 mm' };
      case 'radius': return { type, circleId: circleChoices[0]?.value ?? '', value: '5 mm' };
      case 'equal-projection': return { type, firstLineId: lines[0]?.id ?? '', secondLineId: lines[1]?.id ?? '', axis: 'x' };
      case 'midpoint': return { type, point: defaultPoint(), start: defaultPoint(1), end: defaultPoint(2) };
    }
  };
  const retire = (ids: string[], id: string, existed: boolean) => existed ? [...new Set([...ids, id])] : ids;
  return <section className="constraint-fields"><h3>线性约束</h3><p className="muted">坐标是求解初值；尺寸和固定点才是驱动条件。投影尺寸有正负方向。圆弧联动、相切及其他非线性条件暂不支持。</p>
    {Object.entries(draft.constructionLines).map(([id, line], index) => { const name = `构造线${index + 1}`; return <details className="sketch-primitive" key={id} open={!baseline?.constructionLines[id]}><summary>{name} · {id.slice(0, 8)}</summary>{(['start', 'end'] as const).map(endpoint => <div className="sketch-point" key={endpoint}>{(['X', 'Y'] as const).map((axis, axisIndex) => <Field key={axis} label={`${name} ${endpoint === 'start' ? '起点' : '终点'} ${axis}`} value={line[endpoint][axisIndex]!} change={value => { const point = [...line[endpoint]] as PointDraft; point[axisIndex] = value; change({ ...draft, constructionLines: { ...draft.constructionLines, [id]: { ...line, [endpoint]: point } } }); }}/>)}</div>)}<button aria-label={`删除${name}`} onClick={() => { const constructionLines = { ...draft.constructionLines }; delete constructionLines[id]; change({ ...draft, constructionLines, retiredConstructionIds: retire(draft.retiredConstructionIds, id, !!baseline?.constructionLines[id]) }); }}>删除构造线</button></details>; })}
    <button onClick={() => change({ ...draft, constructionLines: { ...draft.constructionLines, [newId()]: { start: ['0 mm', '0 mm'], end: ['10 mm', '10 mm'] } } })}>添加构造线</button>
    {Object.entries(draft.constraints).map(([id, constraint], index) => {
      const label = `约束${index + 1}`, patch = (value: ConstraintDraft) => change({ ...draft, constraints: { ...draft.constraints, [id]: value } });
      const pointField = (name: string, value: SketchPointRef, update: (point: SketchPointRef) => void) => <Select label={`${label} ${name}`} value={JSON.stringify(value)} choices={points} change={value => update(JSON.parse(value) as SketchPointRef)}/>;
      const lineField = (name: string, value: string, update: (id: string) => void) => <Select label={`${label} ${name}`} value={value} choices={lineChoices} change={update}/>;
      return <details className="sketch-primitive" data-constraint-id={id} data-conflicting={conflicts.includes(id)} key={id} open={!baseline?.constraints[id]}><summary>{label} · {labels[constraint.type]} · {id.slice(0, 8)}{conflicts.includes(id) ? ' · 冲突' : ''}</summary>
        <Select label={`${label} 类型`} value={constraint.type} choices={types.map(value => ({ value, label: labels[value] }))} change={value => {
          if (!baseline?.constraints[id]) { patch(initial(value as SketchConstraint['type'])); return; }
          const replacementId = newId();
          change({ ...draft, constraints: Object.fromEntries(Object.entries(draft.constraints).map(([key, item]) => key === id ? [replacementId, initial(value as SketchConstraint['type'])] : [key, item])), retiredConstraintIds: retire(draft.retiredConstraintIds, id, true) });
        }}/>
        {constraint.type === 'coincident' && <>{pointField('点 A', constraint.a, a => patch({ ...constraint, a }))}{pointField('点 B', constraint.b, b => patch({ ...constraint, b }))}</>}
        {(constraint.type === 'horizontal' || constraint.type === 'vertical') && lineField('直线', constraint.lineId, lineId => patch({ ...constraint, lineId }))}
        {(constraint.type === 'fixed' || constraint.type === 'coordinate' || constraint.type === 'midpoint') && pointField('目标点', constraint.point, point => patch({ ...constraint, point }))}
        {constraint.type === 'fixed' && <div className="sketch-point">{(['X', 'Y'] as const).map((axis, axisIndex) => <Field key={axis} label={`${label} 固定 ${axis}`} value={constraint.position[axisIndex]!} change={value => { const position = [...constraint.position] as PointDraft; position[axisIndex] = value; patch({ ...constraint, position }); }}/>)}</div>}
        {constraint.type === 'dimension' && <>{pointField('起点', constraint.from, from => patch({ ...constraint, from }))}{pointField('终点', constraint.to, to => patch({ ...constraint, to }))}</>}
        {constraint.type === 'radius' && <Select label={`${label} 整圆`} value={constraint.circleId} choices={circleChoices} change={circleId => patch({ ...constraint, circleId })}/>}
        {constraint.type === 'equal-projection' && <>{lineField('直线 A', constraint.firstLineId, firstLineId => patch({ ...constraint, firstLineId }))}{lineField('直线 B', constraint.secondLineId, secondLineId => patch({ ...constraint, secondLineId }))}</>}
        {constraint.type === 'midpoint' && <>{pointField('区间起点', constraint.start, start => patch({ ...constraint, start }))}{pointField('区间终点', constraint.end, end => patch({ ...constraint, end }))}</>}
        {'axis' in constraint && <Select label={`${label} 方向`} value={constraint.axis} choices={[{ value: 'x', label: 'X' }, { value: 'y', label: 'Y' }]} change={axis => patch({ ...constraint, axis: axis as 'x' | 'y' })}/>}
        {'value' in constraint && <Field label={`${label} 尺寸表达式`} value={constraint.value} change={value => patch({ ...constraint, value })}/>}
        <button aria-label={`删除${label}`} onClick={() => { const constraints = { ...draft.constraints }; delete constraints[id]; change({ ...draft, constraints, retiredConstraintIds: retire(draft.retiredConstraintIds, id, !!baseline?.constraints[id]) }); }}>删除约束</button>
      </details>;
    })}
    <Select label="新约束类型" value={newType} choices={types.map(value => ({ value, label: labels[value] }))} change={value => setNewType(value as SketchConstraint['type'])}/><button onClick={() => change({ ...draft, constraints: { ...draft.constraints, [newId()]: initial(newType) } })}>添加约束</button>
  </section>;
}
