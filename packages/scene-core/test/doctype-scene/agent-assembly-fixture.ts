import { identityTransform, migrateToAssembly, validateDocument, type AssemblyDocument } from '@societas/scene-core';
import { cid, COMPONENT_IDS, componentAgentFixture } from './agent-component-fixture.js';

export const ASSEMBLY_IDS = { ...COMPONENT_IDS, free: cid(22), parentFrame: cid(50), childFrame: cid(51), joint: cid(60) };

/** Two grounded participants and one free instance sharing editable sources. */
export function assemblyAgentFixture(): AssemblyDocument {
  const document = migrateToAssembly(componentAgentFixture()), ids = ASSEMBLY_IDS;
  document.scene.componentFrames[ids.parentFrame] = { name: 'Rail origin', definitionId: ids.definition, origin: [0, 0, 0], rotation: [0, 0, 0, 1] };
  document.scene.componentFrames[ids.childFrame] = { name: 'Slider origin', definitionId: ids.definition, origin: [0, 0, 0], rotation: [0, 0, 0, 1] };
  document.scene.fixedInstances = [ids.first];
  document.scene.joints[ids.joint] = {
    type: 'prismatic', name: 'Slide', parent: { instanceId: ids.first, frameId: ids.parentFrame },
    child: { instanceId: ids.second, frameId: ids.childFrame }, q: 0.02, min: -0.04, max: 0.04,
  };
  document.scene.nodes[ids.second]!.transform = identityTransform();
  document.scene.nodes[ids.free] = { ...document.scene.nodes[ids.second]!, name: 'Unbound component', order: 4, transform: { ...identityTransform(), position: [0.3, 0, 0] } };
  validateDocument(document);
  return document;
}
