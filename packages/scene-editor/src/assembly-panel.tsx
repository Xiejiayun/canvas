import { useEffect, useMemo, useState } from 'react';
import { Euler, Quaternion } from 'three';
import { evaluateAssembly, newId, valuesEqual, type AssemblyDocument, type MechanismDocument, type SpaceDocument, type ComponentFrame, type MechanismJoint, type SceneOperation, type Vec3 } from '@societas/scene-core';
import type { SceneSession } from './session.js';
import { usePendingForm } from './pending-form.js';

type AssemblySource = AssemblyDocument | MechanismDocument | SpaceDocument;

const run = (session: SceneSession, action: () => void): void => { try { action(); } catch (error) { session.report(error); } };
const text = (value: number): string => String(Number(value.toPrecision(12)));
function finite(value: string, label: string): number { const number = Number(value); if (!value.trim() || !Number.isFinite(number)) throw new Error(`${label}必须是有限数值`); return number; }
function Field({ label, value, change, numeric = false }: { label: string; value: string; change(value: string): void; numeric?: boolean }) {
  return <label className="full-field"><span>{label}</span><input aria-label={label} type={numeric ? 'number' : 'text'} step={numeric ? 'any' : undefined} value={value} onChange={event => change(event.target.value)}/></label>;
}
interface FrameDraft { name: string; definitionId: string; origin: [string, string, string]; angles: [string, string, string] }
const freshFrame = (): FrameDraft => ({ name: '滑动基准', definitionId: '', origin: ['0', '0', '0'], angles: ['0', '0', '0'] });
function frameDraft(frame: ComponentFrame): FrameDraft {
  const rotation = new Euler().setFromQuaternion(new Quaternion().fromArray(frame.rotation), 'XYZ');
  return { name: frame.name, definitionId: frame.definitionId, origin: frame.origin.map(value => text(value * 1000)) as FrameDraft['origin'], angles: [rotation.x, rotation.y, rotation.z].map(value => text(value * 180 / Math.PI)) as FrameDraft['angles'] };
}
function parseFrame(draft: FrameDraft, baseline?: ComponentFrame): ComponentFrame {
  const previous = baseline ? frameDraft(baseline) : undefined;
  const origin = draft.origin.map((value, index) => previous?.origin[index] === value ? baseline!.origin[index]! : finite(value, '基准原点') / 1000) as Vec3;
  const angles = draft.angles.map(value => finite(value, '基准旋转') * Math.PI / 180) as Vec3;
  // Display precision must not rewrite a frame orientation when only its name
  // or origin changes. Recompute the quaternion only after an angle edit.
  const rotation = previous && valuesEqual(previous.angles, draft.angles) ? baseline!.rotation : new Quaternion().setFromEuler(new Euler(...angles, 'XYZ')).toArray();
  return { name: draft.name, definitionId: draft.definitionId, origin, rotation };
}
function FrameFields({ document, draft, change, prefix }: { document: AssemblySource; draft: FrameDraft; change(value: FrameDraft): void; prefix: string }) {
  return <><Field label={`${prefix}基准名称`} value={draft.name} change={name => change({ ...draft, name })}/>
    <label className="full-field"><span>所属组件定义</span><select aria-label={`${prefix}基准组件定义`} value={draft.definitionId} onChange={event => change({ ...draft, definitionId: event.target.value })}><option value="">选择组件定义</option>{Object.entries(document.scene.components).map(([id, definition]) => <option key={id} value={id}>{definition.name}</option>)}</select></label>
    <div className="assembly-vectors">{(['X', 'Y', 'Z'] as const).map((axis, index) => <Field key={axis} numeric label={`${prefix}基准原点 ${axis}（mm）`} value={draft.origin[index]!} change={value => { const origin = [...draft.origin] as FrameDraft['origin']; origin[index] = value; change({ ...draft, origin }); }}/>)}</div>
    <div className="assembly-vectors">{(['X', 'Y', 'Z'] as const).map((axis, index) => <Field key={axis} numeric label={`${prefix}基准旋转 ${axis}（度）`} value={draft.angles[index]!} change={value => { const angles = [...draft.angles] as FrameDraft['angles']; angles[index] = value; change({ ...draft, angles }); }}/>)}</div>
  </>;
}
function FrameEditor({ session, document, id, frame }: { session: SceneSession; document: AssemblySource; id: string; frame: ComponentFrame }) {
  const [baseline, setBaseline] = useState(frame), [draft, setDraft] = useState(() => frameDraft(frame)), [dirty, setDirty] = useState(false);
  usePendingForm(session, dirty);
  const stale = !valuesEqual(baseline, frame), used = Object.values(document.scene.joints).some(joint => joint.parent.frameId === id || joint.child.frameId === id);
  const reset = () => { setBaseline(frame); setDraft(frameDraft(frame)); setDirty(false); };
  useEffect(() => { if (!dirty) { setBaseline(frame); setDraft(frameDraft(frame)); } }, [frame, dirty]);
  return <section><h3>编辑基准系</h3><FrameFields document={document} prefix="编辑" draft={draft} change={value => { setDraft(value); setDirty(true); }}/>
    {dirty && <p className="sketch-validation" role="status">基准草稿尚未应用；先应用基准修改，再保存。</p>}
    {dirty && stale && <p className="sketch-validation" role="status">基准已改变，草稿已保留；重置后再应用。</p>}
    <div className="sketch-actions"><button disabled={!dirty || stale} onClick={() => run(session, () => { const current = session.state.document; if ((current.version !== 8 && current.version !== 9 && current.version !== 10) || !valuesEqual(current.scene.componentFrames[id], baseline)) throw new Error('基准已改变，请重置后再应用'); session.apply([{ type: 'setComponentFrame', id, frame: parseFrame(draft, baseline) }]); setDirty(false); })}>应用基准修改</button><button onClick={reset}>重置基准修改</button><button disabled={used} onClick={() => run(session, () => session.apply([{ type: 'deleteComponentFrame', id }]))}>删除未使用基准</button></div>
    <p className="muted">基准属于组件定义；修改会影响所有使用该基准的运动关系。原点沿组件局部坐标计量，旋转顺序为 XYZ，运动轴为基准的 +X。</p>
  </section>;
}
interface JointDraft { type: MechanismJoint['type']; name: string; parent: MechanismJoint['parent']; child: MechanismJoint['child']; q: string; min: string; max: string }
const jointName = (type: MechanismJoint['type']): string => type === 'revolute' ? '转动副' : '移动副';
const displayPosition = (type: MechanismJoint['type'], value: number): string => text(type === 'revolute' ? value * 180 / Math.PI : value * 1000);
const freshJoint = (type: MechanismJoint['type']): JointDraft => ({ type, name: type === 'revolute' ? '铰链角度' : '滑动行程', parent: { instanceId: '', frameId: '' }, child: { instanceId: '', frameId: '' }, q: '0', min: type === 'revolute' ? '0' : '-40', max: type === 'revolute' ? '110' : '40' });
const jointDraft = (joint: MechanismJoint): JointDraft => ({ ...joint, q: displayPosition(joint.type, joint.q), min: displayPosition(joint.type, joint.min), max: displayPosition(joint.type, joint.max) });
function parseJoint(draft: JointDraft, baseline?: MechanismJoint): MechanismJoint {
  const previous = baseline ? jointDraft(baseline) : undefined;
  const value = (key: 'q' | 'min' | 'max'): number => {
    // Name-only edits must preserve the stored radian/metre value exactly.
    if (previous?.[key] === draft[key]) return baseline![key];
    const number = finite(draft[key], draft.type === 'revolute' ? '角度' : '行程');
    if (draft.type === 'revolute' && Math.abs(number) > 360) throw new Error('角度与限位必须在 -360° 到 360° 之间');
    return draft.type === 'revolute' ? number * Math.PI / 180 : number / 1000;
  };
  return { type: draft.type, name: draft.name, parent: draft.parent, child: draft.child, q: value('q'), min: value('min'), max: value('max') };
}
const jointOperation = (id: string, joint: MechanismJoint): SceneOperation => joint.type === 'revolute' ? { type: 'setRevoluteJoint', id, joint } : { type: 'setPrismaticJoint', id, joint };
function JointEnd({ document, value, change, label }: { document: AssemblySource; value: MechanismJoint['parent']; change(value: MechanismJoint['parent']): void; label: string }) {
  const instance = document.scene.nodes[value.instanceId], definitionId = instance?.kind === 'component-instance' ? instance.definitionId : null;
  const frames = Object.entries(document.scene.componentFrames).filter(([, frame]) => frame.definitionId === definitionId);
  return <><label className="full-field"><span>{label}实例</span><select aria-label={`${label}实例`} value={value.instanceId} onChange={event => change({ instanceId: event.target.value, frameId: '' })}><option value="">选择组件实例</option>{Object.entries(document.scene.nodes).filter(([, node]) => node.kind === 'component-instance').map(([id, node]) => <option key={id} value={id}>{node.name}</option>)}</select></label>
    <label className="full-field"><span>{label}基准系</span><select aria-label={`${label}基准系`} value={frames.some(([id]) => id === value.frameId) ? value.frameId : ''} onChange={event => change({ ...value, frameId: event.target.value })}><option value="">选择命名基准</option>{frames.map(([id, frame]) => <option key={id} value={id}>{frame.name}</option>)}</select></label></>;
}
function JointValues({ draft, change, prefix }: { draft: JointDraft; change(value: JointDraft): void; prefix: string }) {
  const revolute = draft.type === 'revolute', fields = revolute ? [['q', '角度 q'], ['min', '角度下限'], ['max', '角度上限']] as const : [['q', '位置 q'], ['min', '下限'], ['max', '上限']] as const;
  return <><Field label={`${prefix}${jointName(draft.type)}名称`} value={draft.name} change={name => change({ ...draft, name })}/>{fields.map(([field, label]) => <Field key={field} numeric label={`${prefix}${label}（${revolute ? '度' : 'mm'}）`} value={draft[field]} change={value => change({ ...draft, [field]: value })}/>)}</>;
}
function JointCreator({ session, document, type, created }: { session: SceneSession; document: AssemblySource; type: MechanismJoint['type']; created(id: string): void }) {
  const [draft, setDraft] = useState(() => freshJoint(type)), label = jointName(type);
  return <details className="parameter-create"><summary>创建{label}</summary><JointEnd document={document} label={`${label}父`} value={draft.parent} change={parent => setDraft({ ...draft, parent })}/><JointEnd document={document} label={`${label}子`} value={draft.child} change={child => setDraft({ ...draft, child })}/><JointValues prefix="新建" draft={draft} change={setDraft}/>
    <button disabled={!draft.parent.frameId || !draft.child.frameId || !draft.name.trim()} onClick={() => run(session, () => { const id = newId(); session.apply([jointOperation(id, parseJoint(draft))]); created(id); })}>建立{label}</button><p className="muted">建立关系会按基准对齐子实例。仅支持有固定根的无环机构，每个子实例只能有一个驱动。{type === 'revolute' && '角度按基准 +X 轴右手方向计量，限位包含端点；越界会拒绝，不会自动绕回。'}</p>
  </details>;
}
function JointEditor({ session, document, id, joint }: { session: SceneSession; document: AssemblySource; id: string; joint: MechanismJoint }) {
  const [baseline, setBaseline] = useState(joint), [draft, setDraft] = useState(() => jointDraft(joint)), [dirty, setDirty] = useState(false);
  usePendingForm(session, dirty);
  const stale = !valuesEqual(baseline, joint), reset = () => { setBaseline(joint); setDraft(jointDraft(joint)); setDirty(false); };
  const label = jointName(joint.type), revolute = joint.type === 'revolute', applyLabel = revolute ? '应用角度与限位' : '应用行程与限位', unit = revolute ? '°' : 'mm';
  useEffect(() => { if (!dirty) { setBaseline(joint); setDraft(jointDraft(joint)); } }, [joint, dirty]);
  return <section><h3>{label} · {joint.name}</h3><p className="muted">{document.scene.nodes[joint.parent.instanceId]!.name} / {document.scene.componentFrames[joint.parent.frameId]!.name} → {document.scene.nodes[joint.child.instanceId]!.name} / {document.scene.componentFrames[joint.child.frameId]!.name}</p>
    <output aria-label={revolute ? '转动副当前角度' : '移动副当前行程'}>q = {displayPosition(joint.type, joint.q)} {unit}；闭区间 [{displayPosition(joint.type, joint.min)}, {displayPosition(joint.type, joint.max)}] {unit}；1 个{revolute ? '旋转' : '平移'}自由度</output>
    <JointValues prefix="编辑" draft={draft} change={value => { setDraft(value); setDirty(true); }}/>
    {dirty && <p className="sketch-validation" role="status">{label}草稿尚未应用；先{applyLabel}，再保存。</p>}{dirty && stale && <p className="sketch-validation" role="status">{label}已改变，草稿已保留；重置后再应用。</p>}
    <div className="sketch-actions"><button disabled={!dirty || stale} onClick={() => run(session, () => { const current = session.state.document; if ((current.version !== 8 && current.version !== 9 && current.version !== 10) || !valuesEqual(current.scene.joints[id], baseline)) throw new Error(`${label}已改变，请重置后再应用`); session.apply([jointOperation(id, parseJoint(draft, baseline))]); setDirty(false); })}>{applyLabel}</button><button onClick={reset}>重置{label}修改</button></div>
    <div className="sketch-actions">{([['移到下限', joint.min], ['移到零位', 0], ['移到上限', joint.max]] as const).map(([name, q]) => <button key={name} disabled={dirty || q < joint.min || q > joint.max} onClick={() => run(session, () => session.apply([{ type: 'setJointPosition', id, q }]))}>{revolute ? name.replace('移到', '转到') : name}</button>)}</div>
    <div className="sketch-actions"><button onClick={() => session.select([joint.parent.instanceId])}>选择{label}父实例</button><button onClick={() => session.select([joint.child.instanceId])}>选择{label}子实例</button><button onClick={() => run(session, () => session.apply([{ type: 'deleteJoint', id }]))}>解除{label}</button></div>
    <p className="muted">解除后保留当前姿态。链条从末端依次解除，才能解除上游关系或取消固定根。</p>
  </section>;
}

export function AssemblyInstanceProperties({ session, document, id }: { session: SceneSession; document: AssemblySource; id: string }) {
  const fixed = document.scene.fixedInstances.includes(id), joint = Object.values(document.scene.joints).find(value => value.child.instanceId === id);
  return <section><h3>装配状态</h3><p className="muted">{fixed ? '固定根：当前位置作为装配基准。' : joint ? `由${jointName(joint.type)}「${joint.name}」定位，请通过 q 调整${joint.type === 'revolute' ? '角度' : '位置'}。` : '自由实例：定位后可固定为根，或由运动副驱动。'}</p><button disabled={!!joint} onClick={() => run(session, () => session.apply([{ type: 'setAssemblyFixed', id, fixed: !fixed }]))}>{fixed ? '取消固定实例' : '固定实例'}</button></section>;
}

export function AssemblyPanel({ session, importLegacy }: { session: SceneSession; importLegacy(): void }) {
  const document = session.state.document;
  const [frame, setFrame] = useState(freshFrame), [frameId, setFrameId] = useState(''), [jointId, setJointId] = useState('');
  const evaluation = useMemo(() => document.version === 8 || document.version === 9 || document.version === 10 ? evaluateAssembly(document) : null, [document]);
  if ((document.version !== 8 && document.version !== 9 && document.version !== 10) || !evaluation) return null;
  const mechanism = (document.version === 9 || document.version === 10), selectedFrame = document.scene.componentFrames[frameId], selectedJoint = document.scene.joints[jointId];
  const kinds = mechanism ? ['prismatic', 'revolute'] as const : ['prismatic'] as const;
  return <div className="properties assembly-panel"><h2>{mechanism ? '机构与角度' : '装配与行程'}</h2><fieldset disabled={session.state.readOnly || session.state.saving || session.state.restoring}>
    <output aria-label="有固定根的装配自由度">有固定根的装配：{evaluation.degreesOfFreedom} 个自由度</output>
    <p className="muted">创建组件实例与命名基准，固定根实例，再连接父、子基准。这里只统计已连接到固定根的关系；未参与的自由对象不计入。每个移动副沿父基准的 +X 滑动，其他五个自由度受约束。{mechanism && '每个转动副绕父基准 +X 按右手方向旋转，可以和移动副串联。'}</p>
    <details className="parameter-create"><summary>创建命名基准系</summary><FrameFields document={document} prefix="新建" draft={frame} change={setFrame}/><button disabled={!frame.definitionId || !frame.name.trim()} onClick={() => run(session, () => { const id = newId(); session.apply([{ type: 'setComponentFrame', id, frame: parseFrame(frame) }]); setFrameId(id); })}>创建命名基准</button></details>
    <label className="full-field"><span>已有基准</span><select disabled={session.hasPendingForms} aria-label="命名基准系" value={selectedFrame ? frameId : ''} onChange={event => setFrameId(event.target.value)}><option value="">选择基准</option>{Object.entries(document.scene.componentFrames).map(([id, value]) => <option key={id} value={id}>{document.scene.components[value.definitionId]!.name} · {value.name}</option>)}</select></label>
    {selectedFrame && <FrameEditor key={frameId} session={session} document={document} id={frameId} frame={selectedFrame}/>}
    {kinds.map(type => <JointCreator key={type} session={session} document={document} type={type} created={setJointId}/>)}
    {kinds.map(type => <label key={type} className="full-field"><span>已有{jointName(type)}</span><select disabled={session.hasPendingForms} aria-label={jointName(type)} value={selectedJoint?.type === type ? jointId : ''} onChange={event => setJointId(event.target.value)}><option value="">选择{jointName(type)}</option>{Object.entries(document.scene.joints).filter(([, value]) => value.type === type).map(([id, value]) => <option key={id} value={id}>{value.name}</option>)}</select></label>)}
    {selectedJoint && <JointEditor key={jointId} session={session} document={document} id={jointId} joint={selectedJoint}/>}
    {document.version !== 10 && <details className="parameter-create"><summary>导入旧 Scene 副本</summary><p className="muted">在空白 Scene 中导入兼容的旧版原生 ZIP，创建可编辑副本。原始文档保留；检查结果后保存。</p><button onClick={importLegacy}>导入旧 Scene 为{mechanism ? '机构' : '装配'}副本</button></details>}
  </fieldset></div>;
}
