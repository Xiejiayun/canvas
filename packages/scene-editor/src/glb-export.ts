import * as THREE from 'three';
import { GLTFExporter } from 'three/addons/exporters/GLTFExporter.js';
import { prepareSceneGlb, type SceneDocument, type MeshExportReport } from '@societas/scene-core';

/** Work on a private hierarchy; live geometries and materials remain owned by the viewport. */
export async function exportGlb(document: SceneDocument, root: THREE.Group): Promise<{ bytes: Uint8Array; report: MeshExportReport }> {
  const prepared = prepareSceneGlb(document), output = root.clone(true), geometries = new Map<string, THREE.BufferGeometry>();
  const objects = new Map<string, THREE.Object3D>();
  output.traverse(object => { if (typeof object.userData['nodeId'] === 'string') objects.set(object.userData['nodeId'], object); });
  try {
    for (const mesh of prepared.meshes) {
      const object = objects.get(mesh.nodeId), target = object?.children.filter(child => child instanceof THREE.Mesh)[mesh.partIndex ?? 0];
      if (!(target instanceof THREE.Mesh)) throw new Error(`导出对象与当前场景不一致：${mesh.nodeId}`);
      let geometry = geometries.get(mesh.sourceId);
      if (!geometry) {
        geometry = new THREE.BufferGeometry();
        geometry.setAttribute('position', new THREE.Float32BufferAttribute(mesh.positions, 3));
        geometry.setIndex(mesh.indices);
        if (mesh.normals) geometry.setAttribute('normal', new THREE.Float32BufferAttribute(mesh.normals, 3));
        else {
          const indexed = geometry; geometry = indexed.toNonIndexed(); indexed.dispose(); geometry.computeVertexNormals();
        }
        geometries.set(mesh.sourceId, geometry);
      }
      target.geometry = geometry;
    }
    // Keep a protection region's transform and authored descendants, excluding only its own mesh.
    const zones = document.version === 10 ? document.scene.clearanceZones : [];
    for (const id of zones) for (const child of [...(objects.get(id)?.children ?? [])]) if (child instanceof THREE.Mesh) child.removeFromParent();
    const remove: THREE.Object3D[] = [];
    output.traverse(object => { object.userData = {}; if (object instanceof THREE.Light || object instanceof THREE.Camera) remove.push(object); });
    for (const object of remove) object.removeFromParent();
    const bytes = await new GLTFExporter().parseAsync(output, { binary: true, onlyVisible: true, trs: true });
    if (!(bytes instanceof ArrayBuffer)) throw new Error('GLB 导出器未返回二进制数据');
    return { bytes: new Uint8Array(bytes), report: prepared.report };
  } finally { for (const geometry of geometries.values()) geometry.dispose(); }
}
