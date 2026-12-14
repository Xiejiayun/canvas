import { describe, expect, it } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createDeskDocument, childrenOf } from '@societas/scene-core';
import { indexChildren, ObjectTree } from '../src/object-tree.js';
import type { SceneSession } from '../src/session.js';

describe('Object tree hierarchy', () => {
  it('keeps every ancestor of matching objects and omits unrelated siblings', () => {
    const nodes = createDeskDocument().scene.nodes;
    const [childId, child] = Object.entries(nodes).find(([, node]) => node.parentId)!;
    child.name = 'Custom 椅子';
    const filtered = indexChildren(nodes, '  CUSTOM 椅子 ');
    expect(filtered.get(child.parentId)?.map(([id]) => id)).toEqual([childId]);
    expect(filtered.get(null)).toHaveLength(1);
    expect(indexChildren(nodes, 'missing-name').size).toBe(0);
  });
  it('preserves engine sibling order and hierarchy regardless of record insertion order', () => {
    const document = createDeskDocument();
    document.scene.nodes = Object.fromEntries(Object.entries(document.scene.nodes).reverse());
    const before = structuredClone(document.scene.nodes), indexed = indexChildren(document.scene.nodes);
    for (const parentId of [null, ...Object.keys(document.scene.nodes)]) {
      expect((indexed.get(parentId) ?? []).map(([id]) => id)).toEqual(childrenOf(document, parentId));
    }
    expect(document.scene.nodes).toEqual(before);
  });
  it('keeps selection labels and read-only controls when rendered independently of the viewport', () => {
    const document = createDeskDocument(), selected = [Object.keys(document.scene.nodes)[0]!];
    const markup = renderToStaticMarkup(createElement(ObjectTree, { session: {} as SceneSession, nodes: document.scene.nodes, selected, disabled: true }));
    for (const node of Object.values(document.scene.nodes)) expect(markup).toContain(`aria-label="选择 ${node.name}"`);
    expect(markup.match(/aria-pressed="true"/g)).toHaveLength(1);
    expect(markup.match(/disabled=""/g)).toHaveLength(Object.keys(document.scene.nodes).length * 2);
  });
});
