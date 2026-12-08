import { useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { Vector3 } from 'three';
import { nodeBounds, type SceneDocument, type Vec3 } from '@societas/scene-core';
import type { SceneViewport } from './viewport.js';
import { Numeric } from './number-field.js';
import { boundsMeasurement, measurePoints, measurementNumber, resolveMeasurementPoint, type MeasurementPoint } from './measurement.js';

type Points = [MeasurementPoint | null, MeasurementPoint | null];
const axes = ['X', 'Y', 'Z'] as const;

export function MeasurementLine({ a, b, viewport, element }: { a: Vec3; b: Vec3; viewport: SceneViewport | null; element: RefObject<HTMLDivElement | null> }) {
  const [, redraw] = useState(0);
  useLayoutEffect(() => viewport?.onDraw(() => redraw(tick => tick + 1)), [viewport]);
  const rect = element.current?.getBoundingClientRect();
  if (!viewport || !rect) return null;
  const points = [a, b].map(point => new Vector3(...point).project(viewport.camera));
  if (points.some(point => ![point.x, point.y, point.z].every(Number.isFinite) || point.z < -1 || point.z > 1)) return null;
  const [start, end] = points.map(point => ({ x: (point.x + 1) * rect.width / 2, y: (1 - point.y) * rect.height / 2 }));
  return <svg className="measurement-line" width={rect.width} height={rect.height} aria-hidden="true">
    <line x1={start!.x} y1={start!.y} x2={end!.x} y2={end!.y}/>
    {[start!, end!].map((point, index) => <g key={index}><circle cx={point.x} cy={point.y} r="4"/><text x={point.x + 8} y={point.y - 8}>{index === 0 ? 'A' : 'B'}</text></g>)}
  </svg>;
}

/** Temporary world points or bounds references; no save/undo entry is produced. */
export function PrecisionPanel({ document, selected, viewport, element, topOffset, close }: {
  document: SceneDocument; selected: string[]; viewport: SceneViewport | null; element: RefObject<HTMLDivElement | null>; topOffset?: number; close(): void;
}) {
  const [points, setPoints] = useState<Points>([null, null]);
  const closeButton = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => closeButton.current?.focus(), []);
  const selectedId = selected.length === 1 ? selected[0] : undefined;
  const canSample = !!selectedId && !!nodeBounds(document, selectedId);
  const positions = points.map(point => resolveMeasurementPoint(document, point));
  const a = positions[0], b = positions[1], result = a && b ? measurePoints(a, b) : null;
  const setPoint = (index: number, point: MeasurementPoint) => setPoints(previous => previous.map((entry, i) => i === index ? point : entry) as Points);
  return <>
    {a && b && result && <MeasurementLine a={a} b={b} viewport={viewport} element={element}/>}
    <section className="precision-panel" style={topOffset !== undefined ? { top: `${topOffset}px`, maxHeight: `calc(100% - ${topOffset + 64}px)` } : undefined} aria-label="临时测量" onKeyDown={event => { if (!event.nativeEvent.isComposing && event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); close(); } }}>
      <div className="precision-heading"><h2>测量 · 世界坐标（米）</h2><button ref={closeButton} aria-label="关闭测量" onClick={close}>关闭</button></div>
      <p className="muted">包围盒为世界轴向范围，曲面及旋转模型可能有余量。虚线可穿过物体，不代表可见边。</p>
      <div className="measure-actions">{axes.map((axis, index) => <button key={axis} disabled={!canSample} onClick={() => setPoints(boundsMeasurement(selectedId!, index as 0 | 1 | 2))}>测量 {axis} 尺寸</button>)}</div>
      {points.map((point, index) => {
        const label = index === 0 ? 'A' : 'B', position = positions[index];
        return <fieldset key={label} className="measure-point"><legend>端点 {label}</legend>
          <p className="muted">{point?.kind === 'bounds' ? position ? `跟随：${document.scene.nodes[point.nodeId]?.name} 的包围盒` : '引用对象已删除或无几何，请重新取点' : point ? '固定世界坐标' : '输入坐标或从选中对象取点'}</p>
          <div className="vector-inputs">{axes.map((axis, axisIndex) => <Numeric key={axis} label={`${label} ${axis}（米）`} value={position?.[axisIndex] ?? 0} step={0.001} onCommit={number => {
            const next: Vec3 = position ? [...position] : [0, 0, 0]; next[axisIndex] = number; setPoint(index, { kind: 'world', position: next });
          }}/>)}</div>
          <div className="measure-actions"><button onClick={() => setPoint(index, { kind: 'world', position: [0, 0, 0] })}>{label} 世界原点</button>{(['最小角', '中心', '最大角'] as const).map((name, sample) => <button key={name} disabled={!canSample} onClick={() => setPoint(index, { kind: 'bounds', nodeId: selectedId!, fraction: [sample / 2, sample / 2, sample / 2] })}>{label} {name}</button>)}</div>
        </fieldset>;
      })}
      <output className="measurement-result" aria-label="测量距离" data-distance={result?.distance}>{result ? `${measurementNumber(result.distance)} m` : '请设置两个有效端点'}</output>
      {result && <p className="muted">{axes.map((axis, index) => `Δ${axis} ${measurementNumber(result.delta[index]!)} m`).join(' · ')}</p>}
      <p className="muted">仅供当前视图测量；关闭即清除，不写入文档。</p>
    </section>
  </>;
}
