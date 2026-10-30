import { memo, useMemo, type ReactNode } from 'react';
import { Box, Eye, EyeOff, Layers, Lightbulb, Lock, Unlock } from 'lucide-react';
import type { SceneDocument, SceneNode } from '@societas/scene-core';
import type { SceneSession } from './session.js';

/** One scan per document change; sibling ordering matches the document engine. */
export function indexChildren(nodes: SceneDocument['scene']['nodes']): Map<string | null, [string, SceneNode][]> {
  const children = new Map<string | null, [string, SceneNode][]>();
  for (const entry of Object.entries(nodes)) {
    const parentId = entry[1].parentId;
    const siblings = children.get(parentId);
    if (siblings) siblings.push(entry); else children.set(parentId, [entry]);
  }
  for (const siblings of children.values()) siblings.sort(([a, one], [b, two]) => one.order - two.order || a.localeCompare(b));
  return children;
}

export const ObjectTree = memo(function ObjectTree({ session, nodes, selected, disabled }: {
  session: SceneSession; nodes: SceneDocument['scene']['nodes']; selected: string[]; disabled: boolean;
}) {
  const children = useMemo(() => indexChildren(nodes), [nodes]);
  const run = (action: () => void) => { try { action(); } catch (error) { session.report(error); } };
  const tree = (parentId: string | null, depth = 0): ReactNode => (children.get(parentId) ?? []).map(([id, node]) => <div key={id}>
    <div className={`tree-row ${selected.includes(id) ? 'selected' : ''}`} style={{ paddingLeft: 10 + depth * 13 }}>
      <button className="tree-name" aria-label={`选择 ${node.name}`} aria-pressed={selected.includes(id)} onClick={event => session.select(event.shiftKey ? [...new Set([...selected, id])] : [id])}>
        {node.kind === 'group' ? <Layers size={14}/> : node.kind === 'light' ? <Lightbulb size={14}/> : <Box size={14}/>}<span>{node.name}</span>
      </button>
      <button className="mini" aria-label={`${node.visible ? '隐藏' : '显示'} ${node.name}`} disabled={disabled} onClick={() => run(() => session.apply([{ type: 'updateNode', id, patch: { visible: !node.visible } }]))}>{node.visible ? <Eye size={12}/> : <EyeOff size={12}/>}</button>
      <button className="mini" aria-label={`${node.locked ? '解锁' : '锁定'} ${node.name}`} disabled={disabled} onClick={() => run(() => session.apply([{ type: 'updateNode', id, patch: { locked: !node.locked } }]))}>{node.locked ? <Lock size={12}/> : <Unlock size={12}/>}</button>
    </div>{tree(id, depth + 1)}
  </div>);
  return <>{tree(null)}</>;
});
