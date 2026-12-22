import { useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { Vector3 } from 'three';
import { nodeBounds, type SceneDocument, type Vec3 } from '@societas/scene-core';
import type { SceneViewport } from './viewport.js';
import { usePointPicking } from './use-point-picking.js';
import { Numeric } from './number-field.js';
import { boundsMeasurement, measurePoints, measurementNumber, resolveMeasurementPoint, type MeasurementPoint } from './measurement.js';

type Points = [MeasurementPoint | null, MeasurementPoint | null];
const axes = ['X', 'Y', 'Z'] as const;

export function MeasurementLine({ a, b, viewport, element }: { a: Vec3 | null; b: Vec3 | null; viewport: SceneViewport | null; element: RefObject<HTMLDivElement | null> }) {
  const [, redraw] = useState(0);
  useLayoutEffect(() => viewport?.onDraw(() => redraw(tick => tick + 1)), [viewport]);
  const rect = element.current?.getBoundingClientRect();
  if (!viewport || !rect) return null;
  const points = [a, b].map(position => {
    if (!position) return null;
    const point = new Vector3(...position).project(viewport.camera);
    if (![point.x, point.y, point.z].every(Number.isFinite) || Math.abs(point.z) > 1) return null;
    return { x: (point.x + 1) * rect.width / 2, y: (1 - point.y) * rect.height / 2 };
  });
  const [start, end] = points;
  return <svg className="measurement-line" width={rect.width} height={rect.height} aria-hidden="true">
    {start && end && <line x1={start.x} y1={start.y} x2={end.x} y2={end.y}/>}
    {points.map((point, index) => point && <g key={index}><circle cx={point.x} cy={point.y} r="4"/><text x={point.x + 8} y={point.y - 8}>{index === 0 ? 'A' : 'B'}</text></g>)}
  </svg>;
}

/** Temporary world points or bounds references; no save/undo entry is produced. */
export function PrecisionPanel({ document, selected, viewport, element, close }: {
  document: SceneDocument; selected: string[]; viewport: SceneViewport | null; element: RefObject<HTMLDivElement | null>; close(): void;
}) {
  const [points, setPoints] = useState<Points>([null, null]);
  const [picking, setPicking] = useState<'both' | 0 | 1 | null>(null);
  const [missed, setMissed] = useState(false);
  const [unit, setUnit] = useState<'m' | 'cm' | 'mm'>('m');
  const scale = { m: 1, cm: 100, mm: 1000 }[unit];
  const closeButton = useRef<HTMLButtonElement>(null);
  const stopButton = useRef<HTMLButtonElement>(null);
  const isPicking = picking !== null;
  useLayoutEffect(() => (stopButton.current ?? closeButton.current)?.focus(), [isPicking]);
  const selectedId = selected.length === 1 ? selected[0] : undefined;
  const canSample = !!selectedId && !!nodeBounds(document, selectedId);
  const positions = points.map(point => resolveMeasurementPoint(document, point));
  const a = positions[0], b = positions[1], result = a && b ? measurePoints(a, b) : null;
  const setPoint = (index: number, point: MeasurementPoint) => setPoints(previous => previous.map((entry, i) => i === index ? point : entry) as Points);
  usePointPicking(viewport, isPicking, ({ hit }) => {
    if (picking === null) return;
    setMissed(!hit);
    if (!hit) return;
    const sampled: MeasurementPoint = { kind: 'world', position: hit.point.toArray() };
    if (picking === 'both') { setPoints([sampled, null]); setPicking(1); }
    else { setPoint(picking, sampled); setPicking(null); }
  });
  return <>
    {(a || b) && <MeasurementLine a={a ?? null} b={b ?? null} viewport={viewport} element={element}/>}
    <section className="precision-panel" data-picking={isPicking || undefined} aria-label="临时测量" onKeyDown={event => { if (!event.nativeEvent.isComposing && event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); close(); } }}>
      <div className="precision-heading"><h2>测量 · 世界坐标（米）</h2><button ref={closeButton} aria-label="关闭测量" onClick={close}>关闭</button></div>
      {isPicking ? <div className="measure-actions"><span role="status">{missed ? '未命中，请重试 · ' : ''}点击模型表面取点 {picking === 1 ? 'B' : 'A'}</span><button ref={stopButton} onClick={() => { setMissed(false); setPicking(null); }}>停止取点</button></div> : <>
      <div className="measure-actions"><button disabled={!viewport} onClick={() => setPicking('both')}>表面两点测距</button><button onClick={() => setPoints([null, null])}>清空</button>
        <select aria-label="测量结果单位" value={unit} onChange={event => setUnit(event.target.value as typeof unit)}><option>m</option><option>cm</option><option>mm</option></select>
      </div>
      <output className="measurement-result" aria-label="测量距离" data-distance={result?.distance}>{result ? `${measurementNumber(result.distance * scale)} ${unit}` : '请设置两个有效端点'}</output>
      {result && <p className="muted">{axes.map((axis, index) => `Δ${axis} ${measurementNumber(result.delta[index]! * scale)} ${unit}`).join(' · ')}</p>}
      <p className="muted">包围盒为世界轴向范围，曲面及旋转模型可能有余量。虚线可穿过物体，不代表可见边。</p>
      <div className="measure-actions">{axes.map((axis, index) => <button key={axis} disabled={!canSample} onClick={() => setPoints(boundsMeasurement(selectedId!, index as 0 | 1 | 2))}>测量 {axis} 尺寸</button>)}</div>
      {points.map((point, index) => {
        const label = index === 0 ? 'A' : 'B', position = positions[index];
        return <fieldset key={label} className="measure-point"><legend>端点 {label}</legend>
          <div className="precision-heading"><p className="muted">{point?.kind === 'bounds' ? position ? `跟随：${document.scene.nodes[point.nodeId]?.name} 的包围盒` : '引用对象已删除或无几何，请重新取点' : point ? '固定世界坐标' : '输入坐标或从选中对象取点'}</p><button disabled={!viewport} onClick={() => setPicking(index === 0 ? 0 : 1)}>{label} 表面取点</button></div>
          <div className="vector-inputs">{axes.map((axis, axisIndex) => <Numeric key={axis} label={`${label} ${axis}（米）`} value={position?.[axisIndex] ?? 0} step={0.001} onCommit={number => {
            const next: Vec3 = position ? [...position] : [0, 0, 0]; next[axisIndex] = number; setPoint(index, { kind: 'world', position: next });
          }}/>)}</div>
          <div className="measure-actions"><button onClick={() => setPoint(index, { kind: 'world', position: [0, 0, 0] })}>{label} 世界原点</button>{(['最小角', '中心', '最大角'] as const).map((name, sample) => <button key={name} disabled={!canSample} onClick={() => setPoint(index, { kind: 'bounds', nodeId: selectedId!, fraction: [sample / 2, sample / 2, sample / 2] })}>{label} {name}</button>)}</div>
        </fieldset>;
      })}
      <p className="muted">表面点取自显示网格，固定在世界坐标；关闭即清除，不写入文档。</p>
      </>}
    </section>
  </>;
}
