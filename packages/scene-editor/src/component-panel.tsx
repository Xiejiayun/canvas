import { useEffect, useState } from 'react';
import { componentDependents, isComponentSource, identityTransform, newId, valuesEqual, type ComponentDefinition, type ComponentDocument, type AssemblyDocument, type MechanismDocument, type SpaceDocument, type ComponentInstanceNode } from '@societas/scene-core';
import type { SceneSession } from './session.js';
import { usePendingForm } from './pending-form.js';

const run = (session: SceneSession, action: () => void): void => { try { action(); } catch (error) { session.report(error); } };
function selectionError(document: ComponentDocument | AssemblyDocument | MechanismDocument | SpaceDocument, ids: string[]): string | null {
  if (!ids.length || !ids.every(id => isComponentSource(document.scene.nodes[id]))) return '请选择同一父对象下的实体，支持基本实体、参数箱体、拉伸体、旋转体及布尔结果。';
  if (ids.some(id => document.scene.nodes[id]!.parentId !== document.scene.nodes[ids[0]!]!.parentId)) return '组件的源必须位于同一父对象下。';
  return null;
}

function DefinitionEditor({ session, document, id, component }: { session: SceneSession; document: ComponentDocument | AssemblyDocument | MechanismDocument | SpaceDocument; id: string; component: ComponentDefinition }) {
  const [baseline, setBaseline] = useState(component), [draft, setDraft] = useState(component), [dirty, setDirty] = useState(false);
  usePendingForm(session, dirty);
  const stale = !valuesEqual(baseline, component), error = selectionError(document, draft.nodeIds);
  const users = Object.entries(document.scene.nodes).filter(([, node]) => node.kind === 'component-instance' && node.definitionId === id);
  useEffect(() => { if (!dirty) { setBaseline(component); setDraft(component); } }, [component, dirty]);
  const reset = () => { setBaseline(component); setDraft(component); setDirty(false); };
  return <section><h3>组件定义</h3><label className="full-field"><span>定义名称</span><input aria-label="组件定义名称" value={draft.name} onChange={event => { setDraft({ ...draft, name: event.target.value }); setDirty(true); }}/></label>
    <div className="sketch-actions">{draft.nodeIds.map(source => <button key={source} onClick={() => session.select([source])}>编辑组件源 · {document.scene.nodes[source]?.name ?? source}</button>)}</div>
    <button disabled={!!selectionError(document, session.state.selected)} onClick={() => { setDraft({ ...draft, nodeIds: [...session.state.selected] }); setDirty(true); }}>用选中实体替换定义源</button>
    {dirty && <p className="sketch-validation" role="status">组件定义草稿尚未应用；先应用定义修改，再保存。</p>}
    {stale && dirty && <p className="sketch-validation" role="status">定义已改变，本地草稿已保留；重置定义修改后再应用。</p>}
    {error && <p className="sketch-validation" role="status">{error}</p>}
    <div className="sketch-actions"><button disabled={!dirty || stale || !!error || !draft.name.trim()} onClick={() => run(session, () => { const current = session.state.document; if (current.version !== 7 && current.version !== 8 && current.version !== 9 && current.version !== 10 || !valuesEqual(current.scene.components[id], baseline)) throw new Error('组件定义已改变，请重置后再应用'); session.apply([{ type: 'setComponent', id, component: draft }]); setDirty(false); })}>应用定义修改</button><button onClick={reset}>重置定义修改</button></div>
    <p className="muted">影响 {users.length} 个实例。源的局部位置、旋转和缩放定义组件形状；源父对象的世界变换不计入组件。</p>
    <div className="sketch-actions">{users.map(([instanceId, node]) => <button key={instanceId} onClick={() => session.select([instanceId])}>选择实例 · {node.name}</button>)}</div>
    <button disabled={users.length > 0} onClick={() => run(session, () => session.apply([{ type: 'deleteComponent', id }]))}>删除未使用定义</button>
  </section>;
}

export function ComponentPanel({ session, importLegacy }: { session: SceneSession; importLegacy(): void }) {
  const document = session.state.document;
  const [name, setName] = useState('支座'), [definitionId, setDefinitionId] = useState(''), [hide, setHide] = useState(true);
  if (document.version !== 7 && document.version !== 8 && document.version !== 9 && document.version !== 10) return null;
  const selected = session.state.selected, error = selectionError(document, selected), component = document.scene.components[definitionId];
  return <div className="properties component-panel"><h2>组件</h2><fieldset disabled={session.state.readOnly || session.state.saving || session.state.restoring}>
    <label className="full-field"><span>新组件名称</span><input aria-label="新组件名称" value={name} onChange={event => setName(event.target.value)}/></label>
    <label className="check-field"><input aria-label="隐藏组件源" type="checkbox" checked={hide} onChange={event => setHide(event.target.checked)}/>隐藏源实体</label>
    {error && <p className="muted" role="status">{error}</p>}
    <button disabled={!!error || !name.trim()} onClick={() => run(session, () => { const id = newId(); session.apply([{ type: 'setComponent', id, component: { name, nodeIds: [...selected] } }, ...(hide ? selected.map(source => ({ type: 'updateNode' as const, id: source, patch: { visible: false } })) : [])]); setDefinitionId(id); })}>从选中实体创建组件</button>
    <label className="full-field"><span>定义</span><select disabled={session.hasPendingForms} aria-label="组件定义" value={component ? definitionId : ''} onChange={event => setDefinitionId(event.target.value)}><option value="">选择组件定义</option>{Object.entries(document.scene.components).map(([id, definition]) => <option key={id} value={id}>{definition.name}</option>)}</select></label>
    <button disabled={!component} onClick={() => run(session, () => { if (!component) return; const id = newId(); session.apply([{ type: 'createNode', id, node: { kind: 'component-instance', definitionId, name: `${component.name}实例`, parentId: null, order: Object.keys(document.scene.nodes).length, transform: identityTransform(), visible: true, locked: false } }]); session.select([id]); })}>创建组件实例</button>
    {component && <DefinitionEditor key={definitionId} session={session} document={document} id={definitionId} component={component}/>}
    <p className="muted">普通复制继续共享定义。修改源会更新所有共享实例；实例的变换和材质可以独立编辑。</p>
    {document.version === 7 && <details className="parameter-create"><summary>导入旧 Scene 副本</summary><p className="muted">在空白 Scene 中导入兼容的旧版原生 ZIP，创建可编辑副本。原始文档保留；检查结果后保存。</p><button onClick={importLegacy}>导入旧 Scene 为组件副本</button></details>}
  </fieldset></div>;
}

export function ComponentProperties({ session, document, id, node }: { session: SceneSession; document: ComponentDocument | AssemblyDocument | MechanismDocument | SpaceDocument; id: string; node: ComponentInstanceNode }) {
  const component = document.scene.components[node.definitionId]!;
  return <section><h3>组件实例</h3><label className="full-field"><span>共享定义</span><select aria-label="实例组件定义" value={node.definitionId} onChange={event => run(session, () => session.apply([{ type: 'setComponentInstance', id, definitionId: event.target.value }]))}>{Object.entries(document.scene.components).map(([definitionId, definition]) => <option key={definitionId} value={definitionId}>{definition.name}</option>)}</select></label>
    <div className="sketch-actions">{component.nodeIds.map(source => <button key={source} onClick={() => session.select([source])}>定位实例源 · {document.scene.nodes[source]!.name}</button>)}</div>
    <button disabled={!node.materialOverride} onClick={() => run(session, () => session.apply([{ type: 'setComponentInstance', id, definitionId: node.definitionId, materialOverride: null }]))}>恢复定义材质</button>
    <button onClick={() => run(session, () => session.apply([{ type: 'makeComponentIndependent', id }]))}>转为独立副本</button>
    <p className="muted">独立副本保留当前实例及其变换，并复制完整源、参数和轮廓依赖。随后可通过“定位实例源”编辑副本，其他实例保持原定义。</p>
  </section>;
}

export function ComponentSourceImpact({ session, id }: { session: SceneSession; id: string }) {
  const document = session.state.document, instances = componentDependents(document, [id]);
  if (!instances.length) return null;
  return <section><h3>影响的组件实例</h3><p className="muted">修改此源会更新以下共享实例；锁定实例也会保护其源。</p><div className="sketch-actions">{instances.map(instance => <button key={instance} onClick={() => session.select([instance])}>{document.scene.nodes[instance]!.name}</button>)}</div></section>;
}
