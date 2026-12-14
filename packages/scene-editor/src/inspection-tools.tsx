import { useLayoutEffect, useState } from 'react';
import { Box, FlipHorizontal2, Grid3X3, Maximize, ScanLine, Triangle, Waypoints } from 'lucide-react';
import { DEFAULT_INSPECTION, type InspectionSettings } from './inspection.js';
import type { SceneViewport } from './viewport.js';

const modes = [
  ['material', '材质', Box], ['clay', '白模', Waypoints], ['wireframe', '线框', Triangle], ['section', '剖切', ScanLine],
] as const;

export function InspectionTools({ viewport, active }: { viewport: SceneViewport; active: boolean }) {
  const [settings, setSettings] = useState(DEFAULT_INSPECTION);
  const update = (patch: Partial<InspectionSettings>) => setSettings(previous => ({ ...previous, ...patch }));
  const [local, setLocal] = useState(false);
  useLayoutEffect(() => { viewport.setInspection(active ? settings : { ...DEFAULT_INSPECTION, grid: false }); }, [viewport, settings, active]);
  useLayoutEffect(() => { viewport.setSpace(local ? 'local' : 'world'); }, [viewport, local]);
  if (!active) return null;
  return <div className="inspection-tools" data-display-mode={settings.mode}>
    {settings.mode === 'section' && <div className="section-strip" role="group" aria-label="剖切设置">
      <select aria-label="剖切轴" value={settings.axis} onChange={event => update({ axis: event.target.value as InspectionSettings['axis'] })}>
        <option value="x">X 轴</option><option value="y">Y 轴</option><option value="z">Z 轴</option>
      </select>
      <input type="range" min="0" max="100" aria-label="剖切位置" value={Math.round(settings.fraction * 100)} onChange={event => update({ fraction: event.target.valueAsNumber / 100 })}/>
      <output>{Math.round(settings.fraction * 100)}%</output>
      <button type="button" title="反转剖切方向" aria-label="反转剖切方向" aria-pressed={settings.reversed} onClick={() => update({ reversed: !settings.reversed })}><FlipHorizontal2 size={15}/></button>
      <span>仅查看 · 不封口</span>
    </div>}
    <div className="inspection-strip" role="group" aria-label="视口显示">
      {modes.map(([mode, name, Icon]) => <button key={mode} type="button" aria-label={name} title={`${name} · 仅当前视口，不影响导出`} aria-pressed={settings.mode === mode} onClick={() => update({ mode })}>
        <Icon size={15}/><span>{name}</span>
      </button>)}
      <span className="divider"/>
      <button type="button" title="显示网格" aria-label="显示网格" aria-pressed={settings.grid} onClick={() => update({ grid: !settings.grid })}><Grid3X3 size={15}/></button>
      <button type="button" title="适应全部可见对象" aria-label="适应全部可见对象" onClick={() => viewport.focus([])}><Maximize size={15}/></button>
      <button type="button" aria-label="局部变换坐标" title="变换坐标系 · 捕捉与轴锁定优先使用世界坐标" aria-pressed={local} disabled={settings.mode === 'section'} onClick={() => setLocal(value => !value)}>{local ? '局部' : '世界'}</button>
    </div>
  </div>;
}
