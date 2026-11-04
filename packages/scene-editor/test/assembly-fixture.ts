import { applyOperations, migrateToAssembly, type AssemblyDocument } from '@societas/scene-core';
import { componentFixture, componentIds, cid } from '../../scene-core/test/doctype-scene/component-fixtures.js';

export const assemblyIds = { ...componentIds, frame: cid(800), joint: cid(801), group: cid(802) };
/** Small shared-source fixture; the case-C Boolean sleeve is covered by real E2E. */
export function assemblyFixture(q = .04): AssemblyDocument {
  const document = migrateToAssembly(componentFixture()), ids = assemblyIds;
  return applyOperations(document, [
    { type: 'setComponentFrame', id: ids.frame, frame: { name: '滑动基准', definitionId: ids.definition, origin: [0, 0, 0], rotation: [0, 0, 0, 1] } },
    { type: 'setAssemblyFixed', id: ids.first, fixed: true },
    { type: 'setPrismaticJoint', id: ids.joint, joint: { type: 'prismatic', name: '测试行程', parent: { instanceId: ids.first, frameId: ids.frame }, child: { instanceId: ids.second, frameId: ids.frame }, q, min: -.04, max: .04 } },
  ]).document as AssemblyDocument;
}
