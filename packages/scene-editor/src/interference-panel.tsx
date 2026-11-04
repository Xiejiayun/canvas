import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { analyzeInterference, type InterferenceInterval, type InterferencePair, type InterferenceReport } from '@societas/scene-core';
import type { SceneSession } from './session.js';
import type { SceneViewport } from './viewport.js';
import { captureAnalysis, analysisIsCurrent, type AnalysisBinding } from './interference-analysis.js';
import { MeasurementLine } from './precision-panel.js';
import { measurementNumber } from './measurement.js';

const statusNames = { separated: '分离', touching: '接触', penetrating: '穿透', unknown: '未知' };
const mm = (value: number): string => `${measurementNumber(value * 1000)} mm`;
const coordinate = (q: number, angle: boolean, precise = false): string => {
  const value = angle ? q * 180 / Math.PI : q * 1000;
  return `${precise ? Number(value.toPrecision(16)).toString() : measurementNumber(value)}${angle ? '°' : ' mm'}`;
};
const intervalText = (interval: InterferenceInterval, angle: boolean, precise = false): string => {
  const value = (q: number) => coordinate(q, angle, precise);
  return `${interval.includeMin ? '[' : '('}${value(interval.min)}, ${value(interval.max)}${interval.includeMax ? ']' : ')'}`;
};

function PairResult({ pair, name, showWitness, active }: { pair: InterferencePair; name(id: string): string; showWitness(): void; active: boolean }) {
  return <section className="interference-pair" data-testid="interference-pair" data-a-id={pair.aId} data-b-id={pair.bId} data-status={pair.status} data-distance={pair.distance ?? undefined} data-overlap-volume={pair.overlapVolume ?? undefined} data-clearance-satisfied={pair.clearanceSatisfied ?? undefined}>
    <h3>{name(pair.aId)} / {name(pair.bId)}</h3>
    <p><strong>{statusNames[pair.status]}</strong>{pair.distance !== null && ` · 净空 ${mm(pair.distance)}`}</p>
    {pair.overlapVolume !== null && <p>交叠体积 {measurementNumber(pair.overlapVolume * 1e9)} mm³</p>}
    <p className="muted">{pair.clearanceSatisfied === null ? '最小净空是否满足：未知' : pair.clearanceSatisfied ? '满足本次最小净空要求' : '未满足本次最小净空要求'}</p>
    {pair.reason && <p className="muted">{pair.reason}</p>}
    {pair.witness && <><button type="button" aria-pressed={active} onClick={showWitness}>查看见证 {name(pair.aId)} / {name(pair.bId)}</button>{active && <p className="muted">{(['a', 'b'] as const).map(key => `${key.toUpperCase()} (${pair.witness![key].map(value => measurementNumber(value * 1000)).join(', ')}) mm`).join('；')}</p>}</>}
  </section>;
}

/** Read-only reports never enter the document, undo journal, or native archive. */
export function InterferencePanel({ session, viewport, element }: { session: SceneSession; viewport: SceneViewport | null; element: RefObject<HTMLDivElement | null> }) {
  const { document, selected, compatibilityError } = session.state;
  const [clearance, setClearance] = useState('0'), [samples, setSamples] = useState('9'), [jointId, setJointId] = useState('');
  const [result, setResult] = useState<{ binding: AnalysisBinding; key: string; conditions: number; report: InterferenceReport } | null>(null);
  const [busy, setBusy] = useState(false), [expired, setExpired] = useState(false), [witnessIndex, setWitnessIndex] = useState<number | null>(null);
  const generation = useRef(0);
  const joints = document.version === 8 || document.version === 9 || document.version === 10 ? document.scene.joints : {};
  const selectedJoint = joints[jointId] ? jointId : Object.keys(joints)[0] ?? '';
  const requestKey = JSON.stringify([selected, clearance, selectedJoint, samples]);
  const latestKey = useRef(requestKey); latestKey.current = requestKey;
  const conditionRevision = useRef(0);
  // Returning to a previous selection/threshold must not revive discarded evidence or an in-flight request.
  useLayoutEffect(() => { conditionRevision.current++; }, [requestKey]);
  const report = result && result.key === requestKey && result.conditions === conditionRevision.current && analysisIsCurrent(session, result.binding) ? result.report : null;
  const witness = report && witnessIndex !== null ? report.pairs[witnessIndex]?.witness : null;
  useEffect(() => {
    setResult(null); setBusy(false); setExpired(false); setWitnessIndex(null);
    return () => { generation.current++; };
  }, [session]);

  const run = async (sweep: boolean) => {
    const requestGeneration = ++generation.current, conditions = conditionRevision.current;
    let captured: AnalysisBinding | undefined;
    setResult(null); setWitnessIndex(null); setExpired(false);
    try {
      const minimum = Number(clearance), count = Number(samples);
      if (!clearance.trim() || !Number.isFinite(minimum) || minimum < 0) throw new Error('最小净空必须是非负毫米数');
      if (sweep && (!samples.trim() || !Number.isSafeInteger(count) || count < 2 || count > 33)) throw new Error('行程采样数必须是 2–33 的整数');
      const binding = captureAnalysis(session), key = requestKey;
      captured = binding;
      const current = () => generation.current === requestGeneration && latestKey.current === key && conditionRevision.current === conditions && analysisIsCurrent(session, binding);
      setBusy(true);
      const analyzed = await analyzeInterference(binding.document, { nodeIds: [...selected], clearance: minimum / 1000, ...(sweep ? { sweep: { jointId: selectedJoint, samples: count } } : {}) }, { shouldStop: () => !current() });
      if (current()) setResult({ binding, key, conditions, report: analyzed });
      else if (generation.current === requestGeneration) setExpired(true);
    } catch (error) {
      if (generation.current === requestGeneration) {
        if (captured && (!analysisIsCurrent(session, captured) || latestKey.current !== requestKey || conditionRevision.current !== conditions)) setExpired(true);
        else session.report(error);
      }
    }
    finally { if (generation.current === requestGeneration) setBusy(false); }
  };
  const name = (id: string) => document.scene.nodes[id]?.name ?? id;
  const angle = joints[report?.sweep?.jointId ?? '']?.type === 'revolute';
  return <div className="properties parameter-panel interference-panel"><details className="layout-tools"><summary>干涉与净空</summary>
    <p className="muted">在对象树按 Shift 选择 2–16 个实体或组件实例，检查当前草稿的真实形体。组、GLB、球体和圆柱暂不支持，结果为未知。</p>
    <p className="muted">已选择 {selected.length} 个对象。只读文档也可检查；分析不修改姿态或保存报告。</p>
    <label className="full-field"><span>最小净空（毫米）</span><input aria-label="最小净空（毫米）" inputMode="decimal" value={clearance} onChange={event => setClearance(event.target.value)}/></label>
    <button type="button" disabled={busy || selected.length < 2 || selected.length > 16 || !!compatibilityError} onClick={() => void run(false)}>检查选中实体</button>
    {(document.version === 8 || document.version === 9 || document.version === 10) && <>
      <label className="full-field"><span>分析运动副</span><select aria-label="分析运动副" value={selectedJoint} onChange={event => setJointId(event.target.value)}><option value="">请选择运动副</option>{Object.entries(joints).map(([id, joint]) => <option key={id} value={id}>{joint.name}</option>)}</select></label>
      <label className="full-field"><span>行程采样数</span><input aria-label="行程采样数" inputMode="numeric" value={samples} onChange={event => setSamples(event.target.value)}/></label>
      <button type="button" disabled={busy || selected.length < 2 || selected.length > 16 || !selectedJoint || !!compatibilityError} onClick={() => void run(true)}>检查完整行程</button>
      <p className="muted">检查所选运动副在当前草稿中的全部限位。解析区间只证明是否穿透；净空要求只评估当前姿态与采样姿态。</p>
    </>}
    {busy && <p role="status">正在检查…</p>}
    {(expired || result && !report) && <p role="status">检查条件或场景已变化，请重新检查</p>}
    {report && <div role="region" aria-label="干涉分析结果" data-fingerprint={report.inputFingerprint}>
      <p className="muted">本次最小净空：{mm(report.clearance)}。以下是当前姿态。</p>
      {report.pairs.map((pair, index) => <PairResult key={`${pair.aId}/${pair.bId}`} pair={pair} name={name} active={witnessIndex === index} showWitness={() => setWitnessIndex(witnessIndex === index ? null : index)}/>)}
      {report.sweep && <section data-testid="interference-sweep" data-method={report.sweep.method} data-status={report.sweep.status}>
        <h3>完整行程 · {intervalText({ min: report.sweep.min, max: report.sweep.max, includeMin: true, includeMax: true }, angle)}</h3>
        <p>{report.sweep.method === 'analytic-boxes' ? '解析区间' : '离散采样'} · {report.sweep.status === 'clear' ? '已证明全程无穿透' : report.sweep.status === 'interference' ? '发现干涉' : '全程结论未知'}</p>
        {report.sweep.method === 'sampled' && <p className="muted">采样分离不等于全程安全。采样之间的区间尚未证明。</p>}
        {report.sweep.method === 'analytic-boxes' && report.sweep.unresolved.length > 0 && <p className="muted">名义接触边界是计算模型中的等式位置，不等同于已证实的静态接触。受数值分辨率限制，端点附近或未能可靠分类的区间仍未判定；已证穿透区间已排除这些范围。</p>}
        {report.sweep.pairs.map(pair => <div key={`${pair.aId}/${pair.bId}`} data-a-id={pair.aId} data-b-id={pair.bId} data-boundary-resolution={pair.boundaryResolution}><h3>{name(pair.aId)} / {name(pair.bId)}</h3>
          {pair.boundaryResolution > 0 && <p className="muted">端点数值分辨率 {coordinate(pair.boundaryResolution, angle, true)}</p>}
          {(['penetration', 'touching'] as const).flatMap(kind => pair[kind].map((interval, index) => <p key={`${kind}-${index}`} data-kind={kind} data-a-id={pair.aId} data-b-id={pair.bId} data-min={interval.min} data-max={interval.max} data-include-min={interval.includeMin} data-include-max={interval.includeMax}>{kind === 'penetration' ? '已证穿透区间' : '名义接触边界'} {intervalText(interval, angle, kind === 'penetration')}</p>))}
        </div>)}
        {report.sweep.samples.length > 0 && <details className="parameter-create"><summary>采样姿态（{report.sweep.samples.length}）</summary>{report.sweep.samples.map((sample, index) => <div key={index} data-q={sample.q}><h3>q = {angle ? `${measurementNumber(sample.q * 180 / Math.PI)}°` : mm(sample.q)}</h3>{sample.pairs.map(pair => <p key={`${pair.aId}/${pair.bId}`} data-a-id={pair.aId} data-b-id={pair.bId} data-status={pair.status} data-distance={pair.distance ?? undefined}>{name(pair.aId)} / {name(pair.bId)}：{statusNames[pair.status]}{pair.distance !== null ? `，净空 ${mm(pair.distance)}` : ''}{pair.clearanceSatisfied === false ? '，未满足最小净空' : ''}</p>)}</div>)}</details>}
        {report.sweep.unresolved.map((interval, index) => <p className="muted" key={index} data-testid="interference-unresolved" data-min={interval.min} data-max={interval.max} data-include-min={interval.includeMin} data-include-max={interval.includeMax}>未证明区间（未判定）{intervalText(interval, angle, true)}；区间宽度 {coordinate(interval.max - interval.min, angle, true)}</p>)}
        {report.sweep.reason && <p className="muted">{report.sweep.reason}</p>}
      </section>}
      <p className="muted">结果仅适用于本次草稿与检查条件。见证虚线可穿过物体，不代表可见边。</p>
    </div>}
  </details>{witness && element.current && createPortal(<div data-testid="interference-witness"><MeasurementLine a={witness.a} b={witness.b} viewport={viewport} element={element}/></div>, element.current)}</div>;
}
