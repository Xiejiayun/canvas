import { describe, it, expect } from 'vitest';
import { applyOperations, encodeSnapshot, identityTransform, evaluateAssembly, validateDocument, worldMatrix } from '@societas/scene-core';
import { ASSEMBLY_IDS as ids, assemblyAgentFixture } from './agent-assembly-fixture.js';
import { cid } from './agent-component-fixture.js';

describe('S10 independent adversarial review probes', () => {
  it('resolves a rotated frame and translated child origin by a hand-derived vector', () => {
    const doc = assemblyAgentFixture();
    doc.scene.componentFrames[ids.parentFrame]!.origin = [.01, .02, 0];
    doc.scene.componentFrames[ids.parentFrame]!.rotation = [0, 0, Math.SQRT1_2, Math.SQRT1_2];
    doc.scene.componentFrames[ids.childFrame]!.origin = [.003, 0, 0];
    validateDocument(doc);
    const m = worldMatrix(doc, ids.second);
    for (const [index, value] of [[12,.01],[13,.037],[14,0],[0,0],[1,1],[4,-1],[5,0]] as const) expect(m[index]).toBeCloseTo(value, 13);
  });
  it('a hidden locked downstream participant prevents changing the upstream frame and joint', () => {
    const doc = assemblyAgentFixture(), joint = cid(81);
    doc.scene.nodes[ids.free]!.transform = identityTransform();
    doc.scene.nodes[ids.free]!.visible = false; doc.scene.nodes[ids.free]!.locked = true;
    doc.scene.joints[joint] = { ...doc.scene.joints[ids.joint]!, name: 'Tip', parent: { instanceId: ids.second, frameId: ids.parentFrame }, child: { instanceId: ids.free, frameId: ids.childFrame }, q: .01 };
    validateDocument(doc); const before = encodeSnapshot(doc);
    expect(() => applyOperations(doc,[{type:'setComponentFrame',id:ids.parentFrame,frame:{...doc.scene.componentFrames[ids.parentFrame]!,origin:[.01,0,0]}}])).toThrow('locked');
    expect(() => applyOperations(doc,[{type:'setJointPosition',id:ids.joint,q:-.04}])).toThrow('locked');
    expect(encodeSnapshot(doc)).toEqual(before);
  });
  it('retargeting a relation preserves the old freed child pose and protects the new child', () => {
    const doc = assemblyAgentFixture(), before = encodeSnapshot(doc);
    const joint = {...doc.scene.joints[ids.joint]!, child:{instanceId:ids.free,frameId:ids.childFrame}};
    const after = applyOperations(doc,[{type:'setPrismaticJoint',id:ids.joint,joint}]).document;
    if(after.version!==8) throw new Error('version');
    expect(after.scene.nodes[ids.second]!.transform.position).toEqual([.02,0,0]);
    expect(evaluateAssembly(after).worldTransforms[ids.free]!.position).toEqual([.02,0,0]);
    expect(after.scene.nodes[ids.free]!.transform).toEqual(identityTransform());
    doc.scene.nodes[ids.free]!.locked=true;
    expect(()=>applyOperations(doc,[{type:'setPrismaticJoint',id:ids.joint,joint}])).toThrow('locked');
    doc.scene.nodes[ids.free]!.locked=false; expect(encodeSnapshot(doc)).toEqual(before);
  });
  it('duplicates a complete grouped mechanism as free rigid poses without copying its relations', () => {
    const doc=assemblyAgentFixture(), group=cid(82);
    doc.scene.nodes[group]={kind:'group',name:'Group',parentId:null,order:10,visible:true,locked:false,transform:{...identityTransform(),rotation:[0,0,Math.sin(.32),Math.cos(.32)],position:[.12,.03,-.01]}};
    doc.scene.nodes[ids.first]!.parentId=group; doc.scene.nodes[ids.second]!.parentId=group;
    validateDocument(doc);
    const result=applyOperations(doc,[{type:'duplicate',ids:[group],worldOffset:[.03,.04,.05]}]).document;
    if(result.version!==8)throw new Error('version');
    expect(result.scene.joints).toEqual(doc.scene.joints); expect(result.scene.fixedInstances).toEqual(doc.scene.fixedInstances);
    const copies=Object.keys(result.scene.nodes).filter(id=>!doc.scene.nodes[id]);
    const child=copies.find(id=>result.scene.nodes[id]!.name===doc.scene.nodes[ids.second]!.name)!;
    const a=worldMatrix(doc,ids.second),b=worldMatrix(result,child);
    for(let i=0;i<16;i++)expect(b[i]).toBeCloseTo(a[i]!+(i===12?.03:i===13?.04:i===14?.05:0),12);
  });
});
