import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Circle, CircleDot, Frame, Hexagon, MousePointer2, Pentagon, RectangleHorizontal, Scan, SquareRoundCorner, Undo2, X } from 'lucide-react';
import { compileProfileSolid, previewSketchExtrusion, PROFILE_POINT_LIMIT, SCENE_PARAMETER_LIMITS, type ProfilePoint, type SolidProfile } from '@societas/scene-core';
import type { SceneSession } from './session.js';
import type { SceneViewport } from './viewport.js';
import type { SnapSettings } from './snapping.js';
import { axisPlane, drawingGuide, drawingTrace, footprint, planePoint, solidPreview, surfacePlane, workplaneGrid, worldPoint, type WorkplaneAxis } from './solid-drawing.js';
import { usePointPicking } from './use-point-picking.js';

type Kind = SolidProfile['type'];
const shapes = {
  rectangle: ['矩形', RectangleHorizontal], 'rounded-rectangle': ['圆角板', SquareRoundCorner], frame: ['方框', Frame],
  circle: ['圆形', Circle], ring: ['圆管', CircleDot], 'regular-polygon': ['正多边形', Hexagon], polygon: ['自由轮廓', Pentagon],
} as const;
const fields = {
  width: '宽度', depth: '进深', radius: '外半径', boreRadius: '内孔半径', cornerRadius: '圆角半径', wall: '边框厚度', sides: '边数', height: '拉伸高度',
};
type Dimension = keyof typeof fields;
const dimensions: Record<Kind, Dimension[]> = {
  rectangle: ['width', 'depth'], 'rounded-rectangle': ['width', 'depth', 'cornerRadius'], frame: ['width', 'depth', 'wall'],
  circle: ['radius'], ring: ['radius', 'boreRadius'], 'regular-polygon': ['radius', 'sides'], polygon: [],
};
const defaults = { width: '1', depth: '0.7', radius: '0.4', boreRadius: '0.25', cornerRadius: '0.08', wall: '0.1', sides: '6', height: '0.25' };
const rounded = (value: number) => String(Number(value.toPrecision(8)));

function profileOf(kind: Kind, values: typeof defaults, points: ProfilePoint[]): SolidProfile {
  const width = Number(values.width), depth = Number(values.depth), radius = Number(values.radius);
  switch (kind) {
    case 'rectangle': return { type: kind, width, depth };
    case 'rounded-rectangle': return { type: kind, width, depth, cornerRadius: Number(values.cornerRadius) };
    case 'frame': return { type: kind, width, depth, wall: Number(values.wall) };
    case 'circle': return { type: kind, radius };
    case 'ring': return { type: kind, radius, boreRadius: Number(values.boreRadius) };
    case 'regular-polygon': return { type: kind, radius, sides: Number(values.sides) };
    case 'polygon': return { type: kind, points };
  }
}

export function SolidPanel({ session, viewport, snapping, close }: {
  session: SceneSession; viewport: SceneViewport; snapping: SnapSettings; close(): void;
}) {
  const owner = useRef({}), baseline = useRef(session.state.document), lastCamera = useRef(viewport.cameraMode);
  const blocked = session.state.readOnly || session.state.saving || session.state.restoring || baseline.current !== session.state.document;
  const [kind, setKind] = useState<Kind>('rectangle');
  const [values, setValues] = useState(defaults);
  const [color, setColor] = useState('#77a7bf');
  const [plane, setPlane] = useState<WorkplaneAxis | 'surface'>(snapping.plane);
  const [frame, setFrame] = useState(() => axisPlane(snapping.plane));
  const [snap, setSnap] = useState(snapping.grid);
  const [reverse, setReverse] = useState(false);
  const [action, setAction] = useState<'place' | 'surface' | 'extent'>('place');
  const [center, setCenter] = useState<ProfilePoint>([0, 0]);
  const [first, setFirst] = useState<ProfilePoint | null>(null);
  const [points, setPoints] = useState<ProfilePoint[]>([]);
  const [warning, setWarning] = useState('');
  const free = kind === 'polygon', radial = dimensions[kind].includes('radius');
  const position = useMemo(() => worldPoint(frame, free ? [0, 0] : center, reverse ? -Number(values.height) : 0), [frame, center, free, reverse, values.height]);
  const result = useMemo(() => {
    if (free && points.length < 3) return { error: '至少选择 3 个顶点，轮廓将自动闭合。' };
    const height = Number(values.height), profile = profileOf(kind, values, points);
    if (profile.type === 'regular-polygon' && (!Number.isInteger(profile.sides) || profile.sides < 3 || profile.sides > PROFILE_POINT_LIMIT)) return { error: `边数应为 3–${PROFILE_POINT_LIMIT} 的整数。` };
    const { minDimension, maxDimension } = SCENE_PARAMETER_LIMITS;
    if ([...dimensions[kind], 'height' as const].some(key => !(Number(values[key]) >= minDimension && Number(values[key]) <= maxDimension))) return { error: `尺寸应在 ${minDimension}–${maxDimension} 米之间。` };
    try {
      const source = { name: shapes[kind][0], height, profile };
      const { sketch } = compileProfileSolid(source, 0);
      return { mesh: previewSketchExtrusion(sketch, height), source };
    } catch (error) {
      return { error: free ? '轮廓无效，请检查交叉、重合或过短的边。' : error instanceof Error ? error.message : String(error) };
    }
  }, [free, kind, values, points]);

  useLayoutEffect(() => {
    const registration = owner.current;
    session.setPendingForm(registration, true);
    return () => session.setPendingForm(registration, false);
  }, [session]);
  useLayoutEffect(() => {
    if (lastCamera.current === viewport.cameraMode) return;
    lastCamera.current = viewport.cameraMode;
    if (viewport.cameraMode === 'perspective' || plane === 'surface' || first || free && points.length) return;
    const next = viewport.cameraMode === 'front' ? 'xy' : viewport.cameraMode === 'right' ? 'yz' : 'xz';
    if (plane !== next) { setPlane(next); setFrame(axisPlane(next)); setCenter([0, 0]); setWarning(''); }
  });
  useLayoutEffect(() => {
    const grid = workplaneGrid(frame, snapping.step);
    const remove = viewport.showPreview(grid);
    return () => { remove(); grid.dispose(); };
  }, [viewport, frame, snapping.step]);
  useLayoutEffect(() => {
    if (!result.mesh || action !== 'place') return;
    const preview = solidPreview(result.mesh, color);
    preview.body.position.fromArray(position); preview.body.quaternion.fromArray(frame.rotation);
    const remove = viewport.showPreview(preview.body);
    return () => { remove(); preview.dispose(); };
  }, [viewport, result.mesh, position, frame, color, action]);
  useLayoutEffect(() => {
    const path = first ? [first] : free ? points : [];
    if (!path.length) return;
    const guide = drawingGuide(frame, path, path.length > 2);
    const remove = viewport.showPreview(guide.group);
    return () => { remove(); guide.dispose(); };
  }, [viewport, first, free, frame, points]);
  useLayoutEffect(() => {
    const start = first ?? (free ? points.at(-1) : null);
    if (!start || blocked || free && points.length === PROFILE_POINT_LIMIT) return;
    const trace = drawingTrace(frame, start, free ? 'polygon' : radial ? 'radius' : 'rectangle', points.length > 1 ? points[0] : undefined);
    const remove = viewport.showPreview(trace.line);
    const stop = viewport.trackDrawingRay(ray => {
      trace.update(ray && planePoint(ray, frame, snap ? snapping.step : null)); viewport.requestRender();
    });
    return () => { stop(); remove(); trace.dispose(); };
  }, [viewport, first, free, frame, points, radial, blocked, snap, snapping.step]);

  const resetAction = () => { setAction('place'); setFirst(null); setWarning(''); };
  const undoPoint = () => { setPoints(previous => previous.slice(0, -1)); setWarning(''); };
  usePointPicking(viewport, true, ({ ray, hit }) => {
    if (blocked) return;
    setWarning('');
    if (action === 'surface') {
      if (!hit || !hit.normal.lengthSq()) { setWarning('请单击已有实体的可见表面。'); return; }
      setPlane('surface'); setFrame(surfacePlane(hit.point, hit.normal)); setCenter([0, 0]);
      if (free) setPoints([[0, 0]]);
      resetAction(); return;
    }
    const next = planePoint(ray, frame, snap ? snapping.step : null);
    if (!next) { setWarning('当前视线与工作面平行或背离，请调整视角。'); return; }
    if (free) {
      if (points.length >= PROFILE_POINT_LIMIT) { setWarning(`最多 ${PROFILE_POINT_LIMIT} 个顶点。`); return; }
      if (points.some(point => Math.hypot(point[0] - next[0], point[1] - next[1]) < SCENE_PARAMETER_LIMITS.minDimension)) { setWarning('无需重复顶点，轮廓将自动闭合。'); return; }
      setPoints([...points, next]); return;
    }
    if (action === 'extent') {
      if (!first) { setFirst(next); return; }
      const size = footprint(first, next, radial);
      if ((radial ? size.radius : Math.min(size.width, size.depth)) < SCENE_PARAMETER_LIMITS.minDimension) { setWarning('两点间距过小，请重选第二点。'); return; }
      setValues(previous => ({ ...previous, ...(radial ? { radius: rounded(size.radius) } : { width: rounded(size.width), depth: rounded(size.depth) }) }));
      setCenter(size.center); resetAction(); return;
    }
    setCenter(next);
  });

  const submit = () => {
    if (!result.source || action !== 'place' || blocked) return;
    try {
      const solid = compileProfileSolid({ ...result.source, position, rotation: frame.rotation, baseColor: color }, Object.keys(session.state.document.scene.nodes).length);
      session.apply(solid.operations);
      session.setPendingForm(owner.current, false);
      session.select([solid.id]); close();
    } catch (error) { setWarning(error instanceof Error ? error.message : String(error)); }
  };
  useLayoutEffect(() => {
    const root = session.host.eventRoot();
    if (!root) return;
    const keydown = (event: KeyboardEvent) => {
      if (event.isComposing || !session.host.ownsKeyboard(event)) return;
      if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); if (action === 'place') close(); else resetAction(); return; }
      if ((event.target as HTMLElement).closest('input,textarea,select,button,[contenteditable="true"]')) return;
      if (event.key === 'Enter') { event.preventDefault(); submit(); }
      if (free && (event.key === 'Backspace' || (event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'z')) { event.preventDefault(); event.stopPropagation(); undoPoint(); }
    };
    root.addEventListener('keydown', keydown, true);
    return () => root.removeEventListener('keydown', keydown, true);
  });

  const hint = action === 'surface' ? '点击模型表面，沿命中三角面的法线拉伸。' : free ? `依次点击工作面 · 已选 ${points.length} 个顶点` : action === 'extent'
    ? radial ? first ? '再点圆周上的一点。' : '先点中心。' : first ? '再点对角。' : '先点一个角。'
    : '点击工作面定位底面中心，拖动可调整视角。';
  return <aside className="solid-panel" aria-label="轮廓拉伸工具">
    <div className="panel-heading"><h2>绘制实体</h2><span>米</span><button type="button" aria-label="取消绘制" title="取消绘制 · Esc" className="tool" onClick={close}><X size={16}/></button></div>
    <fieldset disabled={blocked} className="solid-fields">
      <div className="shape-picker" role="group" aria-label="轮廓类型">{(Object.keys(shapes) as Kind[]).map(key => {
        const [label, Icon] = shapes[key];
        return <button type="button" key={key} aria-pressed={kind === key} onClick={() => { setKind(key); resetAction(); }}><Icon size={17}/>{label}</button>;
      })}</div>
      <div className="plane-picker">
        <select aria-label="绘制工作面" value={plane} disabled={free && points.length > 0} onChange={event => {
          const next = event.target.value as WorkplaneAxis;
          setPlane(next); setFrame(axisPlane(next)); setCenter([0, 0]); resetAction();
          if (viewport.cameraMode !== 'perspective') viewport.setCameraMode(next === 'xz' ? 'top' : next === 'xy' ? 'front' : 'right');
        }}>
          <option value="xz">水平 XZ</option><option value="xy">正面 XY</option><option value="yz">侧面 YZ</option>
          {plane === 'surface' && <option value="surface" disabled>拾取的面</option>}
        </select>
        <button type="button" disabled={free && points.length > 0} aria-pressed={action === 'surface'} onClick={() => { resetAction(); if (action !== 'surface') setAction('surface'); }}><Scan size={14}/>贴合表面</button>
      </div>
      {free ? <div className="plane-picker">
        <button type="button" disabled={!points.length} onClick={undoPoint}><Undo2 size={14}/>撤回一点</button>
        <button type="button" disabled={!points.length} onClick={() => { setPoints([]); resetAction(); }}>重画轮廓</button>
      </div> : <button type="button" aria-pressed={action === 'extent'} onClick={() => { resetAction(); if (action !== 'extent') setAction('extent'); }}><MousePointer2 size={14}/>{action === 'extent' ? '取消两点绘制' : '两点定尺寸'}</button>}
      <label className="check-field"><input type="checkbox" checked={snap} onChange={event => setSnap(event.target.checked)}/>工作面吸附 · {rounded(snapping.step * 1000)} mm</label>
      <label className="check-field"><input type="checkbox" checked={reverse} onChange={event => setReverse(event.target.checked)}/>向工作面背侧拉伸</label>
      <div className="solid-dimensions">{[...dimensions[kind], 'height' as const].map(key => <label key={key}><span>{fields[key]}</span>
        <input type="number" aria-label={`绘制${fields[key]}`} value={values[key]} step={key === 'sides' ? 1 : 0.01} min={key === 'sides' ? 3 : SCENE_PARAMETER_LIMITS.minDimension} max={key === 'sides' ? PROFILE_POINT_LIMIT : SCENE_PARAMETER_LIMITS.maxDimension} onChange={event => { setValues({ ...values, [key]: event.target.value }); setWarning(''); }}/>
      </label>)}
        <label><span>材质颜色</span><input aria-label="绘制材质颜色" type="color" value={color} onChange={event => setColor(event.target.value)}/></label>
      </div>
      <p className="muted">{result.mesh && `底面积 ${Number(result.mesh.analyticArea.toPrecision(5))} m² · 体积 ${Number(result.mesh.analyticVolume.toPrecision(5))} m³`}</p>
      <p className="muted">创建后可在检查器继续编辑草图和高度。贴面定位不建立装配关系。</p>
    </fieldset>
    <div className="solid-footer">
      <p role="status" className={warning || blocked ? 'solid-warning' : ''}>{blocked ? '场景已变化或变为只读，请取消后重试。' : warning || hint}</p>
      {result.error && action === 'place' && <p className="solid-warning">{result.error}</p>}
      <button className="primary" type="button" disabled={blocked || !result.source || action !== 'place'} onClick={submit}>创建实体</button>
    </div>
  </aside>;
}
