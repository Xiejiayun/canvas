/** Real WebGL and TransformControls events; internal identities are inspected only by this regression. */
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { SceneViewport } from '../src/viewport.ts';
import { SceneSession } from '../src/session.ts';
import { createEmptyDocument, createAssetImport, applyOperations, cloneDocument, identityTransform, validateDocument, valuesEqual } from '@societas/scene-core';
import { assemblyFixture, assemblyIds } from './assembly-fixture.ts';
globalThis.sceneViewportProbe = async rawBytes => {
  const checks = [], errors = [], commits = [], id = n => '10000000-0000-4000-8000-' + String(n).padStart(12, '0');
  const assert = (condition, message) => { if (!condition) throw Error(message); };
  const frame = () => new Promise(resolve => globalThis.requestAnimationFrame(() => globalThis.requestAnimationFrame(resolve)));
  const check = name => checks.push(name), close = (a,b) => Math.abs(a-b) < 1e-8;
  let reads = 0, readBarrier;
  const viewport = new SceneViewport(globalThis.document.querySelector('#viewport'), async () => { reads++; if (readBarrier) await readBarrier; return new Uint8Array(rawBytes); }, {
    select() {}, error(error) { errors.push(String(error)); }, transform(operations) { commits.push(operations); }
  });
  try {
    let doc = createEmptyDocument();
    doc.scene.materials[id(9)] = { name:'Shared',type:'standard',baseColor:'#4488cc',roughness:.5,metalness:0 };
    doc.scene.nodes[id(1)] = {kind:'group',name:'Parent',parentId:null,order:0,visible:true,locked:false,transform:identityTransform()};
    for (const n of [2,3]) doc.scene.nodes[id(n)] = {kind:'primitive',name:'Box '+n,parentId:id(1),order:n,visible:true,locked:false,transform:{...identityTransform(),position:[n*2,0,0]},geometry:{type:'box',width:1,height:1,depth:1},materialId:id(9)};
    doc.scene.nodes[id(4)] = {kind:'light',name:'Sun',parentId:null,order:4,visible:true,locked:false,transform:{...identityTransform(),position:[2,5,3]},light:{type:'directional',color:'#ffffff',intensityCandela:2,distance:0,castShadow:true}};
    validateDocument(doc); await viewport.setDocument(doc); viewport.focus(); await viewport.ready(); await frame();
    const initial = viewport.resources, light = [...initial.lights][0], shadow = light.shadow.map;
    assert(shadow, 'Directional shadow was not allocated');
    let geometryDisposals = 0, shadowDisposals = 0;
    for(const geometry of initial.geometries) geometry.addEventListener('dispose',()=>geometryDisposals++);
    shadow.addEventListener('dispose',()=>shadowDisposals++);
    viewport.setSelection([id(2)],true);
    doc = cloneDocument(doc); doc.scene.nodes[id(2)].name='Renamed'; doc.scene.nodes[id(2)].locked=true;
    await viewport.setDocument(doc); await viewport.ready();
    assert(viewport.resources===initial && initial.objects.get(id(2)).name==='Renamed' && !viewport.controls.object, 'Metadata update rebuilt resources or retained locked controls');
    check('Legacy rename/lock retain every render resource and immediately detach locked controls');
    doc=cloneDocument(doc);doc.scene.nodes[id(2)].locked=false;doc.scene.nodes[id(1)].transform.position=[10,2,3];doc.scene.nodes[id(1)].transform.scale=[2,1,1];doc.scene.nodes[id(3)].visible=false;
    await viewport.setDocument(doc);await viewport.ready();
    const child=initial.objects.get(id(2)), bounds=new THREE.Box3().setFromObject(child);
    assert(viewport.resources===initial && close(bounds.min.x,17) && close(bounds.max.x,19) && !initial.objects.get(id(3)).visible && viewport.controls.object===child,'Legacy TRS/visibility or controls stale');
    assert(light.shadow.map===shadow && geometryDisposals===0 && shadowDisposals===0,'Incremental edit replaced geometry or shadow target');
    const shadowBounds=bounds.clone().applyMatrix4(light.shadow.camera.matrixWorldInverse);
    assert(shadowBounds.min.x>=light.shadow.camera.left-1e-8 && shadowBounds.max.x<=light.shadow.camera.right+1e-8,'Moved caster escaped fitted shadow camera');
    check('Ancestor TRS and visibility update world bounds and shadow fitting without reallocating resources');
    const bytes=await viewport.glb(), exported=await new GLTFLoader().parseAsync(bytes.slice().buffer,'');
    const exportedNode=exported.scene.getObjectByName('Renamed');
    assert(exportedNode && close(new THREE.Box3().setFromObject(exported.scene).max.x,19),'GLB export omitted the incremental pose/name or included hidden geometry');
    exported.scene.traverse(object=>{if(object.isMesh){object.geometry.dispose();for(const material of Array.isArray(object.material)?object.material:[object.material])material.dispose();}});
    check('Actual GLB export/loader preserves renamed moved geometry and excludes hidden objects');
    doc=cloneDocument(doc);doc.scene.nodes[id(2)].geometry.width=2;
    await viewport.setDocument(doc);await viewport.ready();
    assert(viewport.resources!==initial && geometryDisposals===2 && shadowDisposals===1,'Geometry fallback did not release each original resource once');
    check('Geometry changes rebuild and release old geometries/shadow exactly once');

    const compatibleResources=viewport.resources, asset=await createAssetImport(new Uint8Array(rawBytes),'Pending asset');
    const candidate=applyOperations(doc,[asset.operation]).document, assetReadsBefore=reads;
    let finishRead, stale, staleDisposals=0, staleMaterialDisposals=0, staleLeaseReleases=0, loading;
    readBarrier=new Promise(resolve=>{finishRead=resolve;});
    const build=viewport.build;
    viewport.build=async function(document) {
      const resources=await build.call(this,document);
      if(document===candidate) {
        stale=resources;
        for(const geometry of resources.geometries) geometry.addEventListener('dispose',()=>staleDisposals++);
        for(const material of resources.materials) material.addEventListener('dispose',()=>staleMaterialDisposals++);
        for(const lease of resources.leases) {const release=lease.release;lease.release=()=>{staleLeaseReleases++;release();};}
      }
      return resources;
    };
    try {
      loading=viewport.setDocument(candidate);
      assert(reads>assetReadsBefore,'Candidate did not await the real asset reader');
      const latest=cloneDocument(doc);latest.scene.nodes[id(2)].name='Latest while loading';
      await viewport.setDocument(latest);const currentLoad=viewport.loaded;
      finishRead();await loading;await viewport.ready();
      assert(viewport.resources===compatibleResources && viewport.renderedDocument===latest && viewport.loaded===currentLoad,'Stale asset build replaced the newer compatible update');
      assert(compatibleResources.objects.get(id(2)).name==='Latest while loading','Compatible update did not become visible');
      assert(stale && staleDisposals===stale.geometries.size && staleMaterialDisposals===stale.materials.size && staleLeaseReleases===stale.leases.length && staleLeaseReleases>0,'Stale build resources were not released exactly once');
      doc=latest;
    } finally {finishRead();readBarrier=undefined;await loading;viewport.build=build;}
    check('Compatible updates supersede real asynchronous asset loads and release stale geometry/material/asset resources once');

    const mutable=applyOperations(doc,[asset.operation]).document, baseline=cloneDocument(mutable);
    let finishMutationRead, mutationLoading;
    readBarrier=new Promise(resolve=>{finishMutationRead=resolve;});
    try {
      mutationLoading=viewport.setDocument(mutable);
      mutable.scene.nodes[id(2)].geometry.width=3;
      finishMutationRead();await mutationLoading;await viewport.ready();
      const mutatedResources=viewport.resources;
      assert(close(new THREE.Box3().setFromObject(mutatedResources.objects.get(id(2))).getSize(new THREE.Vector3()).x,6),'Delayed build did not observe the in-place mutation');
      await viewport.setDocument(baseline);await viewport.ready();
      assert(viewport.resources!==mutatedResources && close(new THREE.Box3().setFromObject(viewport.resources.objects.get(id(2))).getSize(new THREE.Vector3()).x,4),'An in-place edit during loading poisoned the next document reuse key');
    } finally {finishMutationRead();readBarrier=undefined;await mutationLoading;}
    check('In-place edits during real asynchronous GLB loading cannot cache geometry under an obsolete source key');

    doc=assemblyFixture(.04);
    const freeIds=Array.from({length:20},(_,i)=>id(100+i));
    freeIds.forEach((value,i)=>doc.scene.nodes[value]={kind:'group',name:'Free '+i,parentId:null,order:100+i,visible:true,locked:false,transform:{...identityTransform(),position:[i*.01,.1,0]}});
    validateDocument(doc);await viewport.setDocument(doc);viewport.setSelection(freeIds,true);await viewport.ready();await frame();
    const assemblyResources=viewport.resources, solved=assemblyResources.assembly;
    assert(solved && close(assemblyResources.objects.get(assemblyIds.second).position.x,.04),'Assembly build did not retain its solved pose');
    let frameReads=0;const frames=doc.scene.componentFrames;
    Object.defineProperty(doc.scene,'componentFrames',{enumerable:true,configurable:true,get(){frameReads++;return frames;}});
    viewport.controls.axis='X';viewport.controls.dragging=true;
    viewport.controls.object.position.x+=.125;viewport.controls.dispatchEvent({type:'objectChange'});await frame();
    assert(freeIds.every((value,i)=>close(assemblyResources.objects.get(value).position.x,i*.01+.125)),'Assembly multi-preview did not apply every displacement');
    viewport.cancelTransform();
    assert(frameReads===0 && freeIds.every((value,i)=>close(assemblyResources.objects.get(value).position.x,i*.01)) && commits.length===0,'Gesture re-read full assembly source or failed to restore baseline');
    Object.defineProperty(doc.scene,'componentFrames',{enumerable:true,configurable:true,writable:true,value:frames});
    check('20-object assembly preview and cancel reuse the build solution without reading assembly frames or committing');
    doc=cloneDocument(doc);doc.scene.nodes[assemblyIds.second].name='Follower';await viewport.setDocument(doc);
    assert(viewport.resources===assemblyResources && viewport.resources.assembly===solved,'Assembly metadata discarded its compatible solution');
    doc=cloneDocument(doc);doc.scene.joints[assemblyIds.joint].q=.02;await viewport.setDocument(doc);
    assert(viewport.resources!==assemblyResources && viewport.resources.assembly!==solved && close(viewport.resources.objects.get(assemblyIds.second).position.x,.02),'Changed joint reused an obsolete assembly solution');
    check('Assembly metadata reuses resources while a changed joint replaces the solution and rendered pose');

    const imported=await createAssetImport(new Uint8Array(rawBytes),'Real asset');
    doc=applyOperations(createEmptyDocument(),[imported.operation]).document;
    doc=applyOperations(doc,[{type:'duplicate',ids:[imported.instanceId]}]).document;
    validateDocument(doc);await viewport.setDocument(doc);await viewport.ready();
    const assetResources=viewport.resources, assetReads=reads;
    const meshNodeIndices=new Set(doc.scene.assets[imported.assetId].metadata.nodes.filter(node=>node.meshIndex!==undefined).map(node=>node.nodeIndex));
    // A meshless source parent also has rendered children. Put it first so this
    // regression cannot accidentally pass because random UUID order picked the mesh.
    const instanceNodes=Object.entries(doc.scene.nodes).filter(([,node])=>node.kind==='asset-node' && node.instanceId===imported.instanceId)
      .sort(([,a],[,b])=>Number(meshNodeIndices.has(a.sourceNodeIndex))-Number(meshNodeIndices.has(b.sourceNodeIndex)));
    assert(instanceNodes[0] && !meshNodeIndices.has(instanceNodes[0][1].sourceNodeIndex) && assetResources.objects.get(instanceNodes[0][0]).children.length,'Fixture must expose a meshless parent before mesh nodes');
    const meshNode=instanceNodes.find(([,node])=>meshNodeIndices.has(node.sourceNodeIndex));
    assert(meshNode,'Fixture has no mesh node');
    const meshes=resources=>{const found=[];resources.root.traverse(object=>{if(object.isMesh)found.push(object);});return found;};
    const nodeMesh=(resources,key)=>{let mesh;resources.objects.get(key).traverse(object=>{if(object.isMesh)mesh=object;});return mesh;};
    const otherNode=Object.entries(doc.scene.nodes).find(([,node])=>node.kind==='asset-node' && node.instanceId!==imported.instanceId && node.sourceNodeIndex===meshNode[1].sourceNodeIndex);
    assert(otherNode,'Fixture has no second instance mesh');
    const originals=meshes(assetResources), otherColour=nodeMesh(assetResources,otherNode[0]).material.color.getHexString();
    doc=cloneDocument(doc);doc.scene.nodes[imported.instanceId].transform.position=[3,0,0];doc.scene.nodes[meshNode[0]].name='Asset renamed';await viewport.setDocument(doc);
    assert(viewport.resources===assetResources && reads===assetReads && meshes(viewport.resources).every((mesh,i)=>mesh===originals[i]),'Asset TRS/rename reloaded or cloned existing resources');
    check('GLB instance TRS/rename retains loaded asset meshes without another asset read');
    const before=cloneDocument(doc);doc=cloneDocument(doc);doc.scene.nodes[meshNode[0]].materialOverride={baseColor:'#ef4444'};await viewport.setDocument(doc);
    const updated=nodeMesh(viewport.resources,meshNode[0]), untouched=nodeMesh(viewport.resources,otherNode[0]);
    assert(viewport.resources!==assetResources,'Asset material override did not rebuild render resources');
    assert(updated.material.color.getHexString()==='ef4444',`Asset mesh override did not apply: ${updated.material.color.getHexString()}`);
    assert(untouched.material.color.getHexString()===otherColour,`Asset material override changed the other instance: ${untouched.material.color.getHexString()} instead of ${otherColour}`);
    assert(updated.material!==untouched.material,'Asset instances share a mutable material after an override');
    assert(valuesEqual(before.scene.nodes[meshNode[0]].materialOverride,undefined),'Original asset node was mutated');
    check('Asset material overrides rebuild isolated materials and leave the other instance unchanged');
    const gestureStates = [];
    const gestureViewport = new SceneViewport(globalThis.document.querySelector('#viewport'), async () => new Uint8Array(rawBytes), {
      select() {}, error(error) { errors.push(String(error)); }, transform() {}, gesture(active) { gestureStates.push(active); }
    });
    try {
      const gestureDoc = createEmptyDocument();
      gestureDoc.scene.materials[id(9)] = { name:'Shared',type:'standard',baseColor:'#4488cc',roughness:.5,metalness:0 };
      gestureDoc.scene.nodes[id(2)] = {kind:'primitive',name:'Box',parentId:null,order:0,visible:true,locked:false,transform:identityTransform(),geometry:{type:'box',width:1,height:1,depth:1},materialId:id(9)};
      validateDocument(gestureDoc); await gestureViewport.setDocument(gestureDoc); gestureViewport.setSelection([id(2)], true); await gestureViewport.ready();
      gestureViewport.controls.dispatchEvent({ type: 'dragging-changed', value: true });
      assert(gestureStates.at(-1) === true, 'TransformControls drag start did not notify gesture(true)');
      const gestureSession = new SceneSession({
        resolveResource: async () => new Uint8Array(),
        stageResource: async () => ({ kind: 'canvas-resource', hash: 'sha256:' + '0'.repeat(64), sizeBytes: 0, mediaType: 'model/gltf-binary' }),
        saveContent: async () => ({ revisionId: 'rev-2' }),
        saveDraft: async () => {},
        download: async () => {},
        selectMarker: async () => {},
        eventRoot: () => null,
        ownsKeyboard: () => false,
      }, { placementId: 'p-1', revisionId: 'rev-1', readOnly: false, title: 'Gesture test' }, gestureDoc);
      try {
        gestureSession.pendingInput = true;
        gestureSession.setGesturePending(true);
        // Simulate entry.tsx onBlurCapture firing when pointerdown on <canvas> blurs a focused input
        gestureSession.pendingInput = false;
        assert(gestureSession.pendingInput === true, 'Blurring a text field clobbered active gizmo gesturePending');
        gestureViewport.cancelTransform();
        assert(gestureStates.at(-1) === false, 'TransformControls cancel did not notify gesture(false)');
        gestureSession.setGesturePending(false);
        assert(gestureSession.pendingInput === false, 'Ending gizmo drag did not clear gesturePending');
      } finally {
        gestureSession.dispose();
      }
      check('TransformControls drag lifecycle preserves session.pendingInput across field blur');
    } finally { gestureViewport.dispose(); }
    assert(errors.length===0 && commits.length===0,'Unexpected viewport error or commit');
    return {checks,errors,assetReads:reads,assemblyFrameReadsDuringPreview:frameReads};
  } finally {viewport.dispose();}
};
