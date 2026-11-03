import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { TransformControls } from 'three/addons/controls/TransformControls.js';
import { GLTFLoader, type GLTF } from 'three/addons/loaders/GLTFLoader.js';
import { GLTFExporter } from 'three/addons/exporters/GLTFExporter.js';
import { GEOMETRY_SEGMENTS, type SceneDocument, type SavedView, type Transform, type MaterialPatch } from '@societas/scene-core';
import { ownBuffer } from '@societas/scene-core';

type AssetLease = { gltf: GLTF; release(): void };
interface Resources { root: THREE.Group; objects: Map<string, THREE.Object3D>; geometries: Set<THREE.BufferGeometry>; materials: Set<THREE.Material>; lights: Set<THREE.Light>; leases: AssetLease[] }
export interface AnchorRect { top: number; left: number; width: number; height: number }
export type AnchorState = { status: 'visible'; rect: AnchorRect } | { status: 'missing' | 'hidden' | 'offscreen' | 'occluded' | 'unavailable' };
export const ANCHOR_STATE_LABELS: Record<AnchorState['status'], string> = { visible: '可见', missing: '对象已删除', hidden: '对象已隐藏', offscreen: '对象在视野外', occluded: '对象被遮挡', unavailable: '视口尚未就绪' };
function objectVisible(object: THREE.Object3D): boolean { let current: THREE.Object3D | null = object; while (current) { if (!current.visible) return false; current = current.parent; } return true; }
export function framingDistance(bounds: THREE.Box3, camera: THREE.PerspectiveCamera): number {
  const radius = bounds.getBoundingSphere(new THREE.Sphere()).radius;
  const vertical = THREE.MathUtils.degToRad(camera.getEffectiveFOV()) / 2, horizontal = Math.atan(Math.tan(vertical) * camera.aspect);
  // Fit the bounding sphere in both axes, including narrow comment panes.
  return Math.max(radius / Math.sin(Math.min(vertical, horizontal)) * 1.1, 0.3);
}

/** Resolves a screen anchor without moving the camera or changing document state. */
export function projectObjectAnchor(object: THREE.Object3D | undefined, root: THREE.Object3D, camera: THREE.Camera, rect: AnchorRect): AnchorState {
  if (!object) return { status: 'missing' };
  if (!objectVisible(object)) return { status: 'hidden' };
  if (rect.width <= 0 || rect.height <= 0) return { status: 'unavailable' };
  const box = new THREE.Box3().setFromObject(object), center = box.isEmpty() ? object.getWorldPosition(new THREE.Vector3()) : box.getCenter(new THREE.Vector3());
  const projected = center.clone().project(camera);
  if (![projected.x, projected.y, projected.z].every(Number.isFinite) || projected.z < -1 || projected.z > 1 || Math.abs(projected.x) > 1 || Math.abs(projected.y) > 1) return { status: 'offscreen' };
  const origin = camera.getWorldPosition(new THREE.Vector3()), distance = origin.distanceTo(center);
  const ray = new THREE.Raycaster(origin, center.clone().sub(origin).normalize(), 0, distance);
  const first = ray.intersectObject(root, true).find(hit => objectVisible(hit.object));
  if (first) {
    let ancestor: THREE.Object3D | null = first.object;
    while (ancestor && ancestor !== object) ancestor = ancestor.parent;
    if (!ancestor) return { status: 'occluded' };
  }
  return { status: 'visible', rect: { left: rect.left + (projected.x + 1) * rect.width / 2 - 6, top: rect.top + (1 - projected.y) * rect.height / 2 - 6, width: 12, height: 12 } };
}

function disposeGltf(gltf: GLTF): void {
  const geometries = new Set<THREE.BufferGeometry>(), materials = new Set<THREE.Material>(), textures = new Set<THREE.Texture>();
  for (const scene of gltf.scenes) scene.traverse(object => {
    if (object instanceof THREE.Mesh) { geometries.add(object.geometry); for (const material of Array.isArray(object.material) ? object.material : [object.material]) materials.add(material); }
  });
  for (const material of materials) for (const value of Object.values(material)) if (value instanceof THREE.Texture) textures.add(value);
  for (const geometry of geometries) geometry.dispose();
  for (const material of materials) material.dispose();
  for (const texture of textures) { texture.dispose(); const image: unknown = texture.image; if (typeof ImageBitmap !== 'undefined' && image instanceof ImageBitmap) image.close(); }
}

class AssetPool {
  private entries = new Map<string, { count: number; promise: Promise<GLTF> }>();
  constructor(private read: (hash: string) => Promise<Uint8Array>) {}
  async acquire(hash: string): Promise<AssetLease> {
    const bytes = await this.read(hash);
    let entry = this.entries.get(hash);
    if (!entry) {
      const manager = new THREE.LoadingManager();
      manager.setURLModifier(url => { if (!url.startsWith('blob:') && !url.startsWith('data:')) throw new Error('GLB 包含外部资源请求'); return url; });
      const loader = new GLTFLoader(manager);
      entry = { count: 0, promise: loader.parseAsync(ownBuffer(bytes), '') };
      this.entries.set(hash, entry);
    }
    entry.count++;
    const current = entry;
    try {
      const gltf = await entry.promise;
      let released = false;
      return { gltf, release: () => { if (released) return; released = true; if (--current.count === 0) { this.entries.delete(hash); disposeGltf(gltf); } } };
    } catch (error) { if (--entry.count === 0) this.entries.delete(hash); throw error; }
  }
}

export function releaseSceneResources(resources: Resources): void {
  for (const geometry of resources.geometries) geometry.dispose();
  for (const material of resources.materials) material.dispose();
  // Shadow render targets belong to their lights, not to mesh materials.
  for (const light of resources.lights) light.dispose();
  for (const lease of resources.leases) lease.release();
  resources.root.clear();
}
function applyTransform(object: THREE.Object3D, transform: Transform): void { object.position.fromArray(transform.position); object.quaternion.fromArray(transform.rotation); object.scale.fromArray(transform.scale); }
function overrideMaterial(source: THREE.Material, override: MaterialPatch | undefined): THREE.Material {
  const material = source.clone();
  if (material instanceof THREE.MeshStandardMaterial && override) {
    if (override.baseColor !== undefined) material.color.set(override.baseColor);
    if (override.roughness !== undefined) material.roughness = override.roughness;
    if (override.metalness !== undefined) material.metalness = override.metalness;
  }
  return material;
}

/** GLTFLoader may reuse a mesh dependency as a transformed source node. */
export function cloneAssetMesh(source: THREE.Object3D, override: MaterialPatch | undefined, sourceNodes: ReadonlySet<THREE.Object3D>): THREE.Object3D {
  const clonePrimitive = (object: THREE.Object3D): THREE.Object3D => {
    const cloned = object.clone(false);
    // Source node descendants are already separate document nodes. Primitive
    // children of a multi-primitive mesh are retained, including their TRS.
    for (const child of object.children) if (!sourceNodes.has(child)) cloned.add(clonePrimitive(child));
    return cloned;
  };
  const mesh = clonePrimitive(source);
  // The document's asset-node already owns the source node TRS. Reset the
  // dependency root even when GLTFLoader has mutated its cached mesh object.
  mesh.position.set(0, 0, 0); mesh.quaternion.identity(); mesh.scale.set(1, 1, 1); mesh.updateMatrix();
  mesh.traverse(child => {
    if (!(child instanceof THREE.Mesh)) return;
    child.material = Array.isArray(child.material) ? child.material.map(material => overrideMaterial(material, override)) : overrideMaterial(child.material, override);
    child.castShadow = child.receiveShadow = true;
  });
  return mesh;
}

export interface ViewportCallbacks {
  select(id: string | null, additive: boolean): void;
  transform(id: string, transform: Transform): void;
  error(error: unknown): void;
  ready?(): void;
  gesture?(active: boolean): void;
}

/** Rendering resources are derived; only completed gestures enter the operation engine. */
export class SceneViewport {
  readonly renderer: THREE.WebGLRenderer;
  readonly scene = new THREE.Scene();
  readonly camera = new THREE.PerspectiveCamera(45, 1, 0.01, 10_000);
  readonly orbit: OrbitControls;
  readonly controls: TransformControls;
  private helpers = new THREE.Group();
  private grid = new THREE.GridHelper(20, 40, '#a6aea3', '#d3d8cf');
  private ambient = new THREE.HemisphereLight('#ffffff', '#7d828d', 0.4);
  private selectionHelpers: THREE.BoxHelper[] = [];
  private resources: Resources | undefined;
  private pool: AssetPool;
  private resizeObserver: ResizeObserver;
  private callbacks: ViewportCallbacks;
  private document: SceneDocument | undefined;
  private selected: string[] = [];
  private editable = true;
  private thumbnail: boolean;
  private transparent = false;
  private disposed = false;
  private lost = false;
  private generation = 0;
  private frame = 0;
  private pointerDown = new THREE.Vector2();
  private dragging = false;
  private gestureId: string | null = null;
  private initialCamera = true;
  private drawListeners = new Set<() => void>();
  private loaded: Promise<void> = Promise.resolve();
  private exportLeases = new Map<Resources, number>();
  private retiredResources = new Set<Resources>();

  constructor(private element: HTMLElement, readAsset: (hash: string) => Promise<Uint8Array>, callbacks: ViewportCallbacks, thumbnail = false) {
    this.thumbnail = thumbnail; this.callbacks = callbacks; this.pool = new AssetPool(readAsset);
    this.renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, preserveDrawingBuffer: true, powerPreference: 'high-performance' });
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.shadowMap.enabled = true; this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.renderer.setPixelRatio(Math.min(devicePixelRatio || 1, 2));
    this.renderer.domElement.setAttribute('aria-label', '3D 场景视口'); this.renderer.domElement.tabIndex = 0;
    element.appendChild(this.renderer.domElement);
    this.orbit = new OrbitControls(this.camera, this.renderer.domElement); this.orbit.enableDamping = false; this.orbit.minDistance = 0.05; this.orbit.maxDistance = 2000;
    this.orbit.addEventListener('change', this.requestRender);
    this.controls = new TransformControls(this.camera, this.renderer.domElement);
    this.controls.setSpace('world'); this.controls.addEventListener('change', this.requestRender);
    this.controls.addEventListener('dragging-changed', event => {
      this.dragging = !!event.value; this.callbacks.gesture?.(this.dragging); this.orbit.enabled = !event.value;
      if (event.value) this.gestureId = this.selected.length === 1 ? this.selected[0]! : null;
      else if (this.gestureId && this.controls.object) {
        const object = this.controls.object, id = this.gestureId; this.gestureId = null;
        const transform: Transform = { position: object.position.toArray(), rotation: object.quaternion.toArray(), scale: object.scale.toArray() };
        try { this.callbacks.transform(id, transform); } catch (error) { this.callbacks.error(error); const node = this.document?.scene.nodes[id]; if (node) applyTransform(object, node.transform); }
      }
    });
    this.helpers.add(this.grid, this.controls.getHelper()); this.grid.position.y = -0.002;
    this.helpers.visible = !thumbnail; this.scene.add(this.helpers, this.ambient);
    this.renderer.domElement.addEventListener('pointerdown', this.onPointerDown);
    this.renderer.domElement.addEventListener('pointerup', this.onPointerUp);
    this.renderer.domElement.addEventListener('webglcontextlost', this.onContextLost);
    this.renderer.domElement.addEventListener('webglcontextrestored', this.onContextRestored);
    this.resizeObserver = new ResizeObserver(this.resize); this.resizeObserver.observe(element); this.resize();
  }
  private onContextLost = (event: Event): void => { event.preventDefault(); this.lost = true; this.callbacks.error(new Error('WebGL 上下文丢失；文档数据已保留，请恢复显卡上下文或重新打开视图')); };
  private onContextRestored = (): void => { this.lost = false; this.requestRender(); this.callbacks.ready?.(); };
  private resize = (): void => {
    if (this.disposed) return;
    const width = Math.max(1, this.element.clientWidth), height = Math.max(1, this.element.clientHeight);
    this.renderer.setSize(width, height); this.camera.aspect = width / height; this.camera.updateProjectionMatrix(); this.requestRender();
  };
  private onPointerDown = (event: PointerEvent): void => { this.pointerDown.set(event.clientX, event.clientY); };
  private onPointerUp = (event: PointerEvent): void => {
    if (event.button !== 0 || this.dragging || this.controls.axis || new THREE.Vector2(event.clientX, event.clientY).distanceTo(this.pointerDown) > 4 || !this.resources) return;
    const rect = this.renderer.domElement.getBoundingClientRect();
    const ray = new THREE.Raycaster(); ray.setFromCamera(new THREE.Vector2((event.clientX - rect.left) / rect.width * 2 - 1, -(event.clientY - rect.top) / rect.height * 2 + 1), this.camera);
    const hit = ray.intersectObject(this.resources.root, true).find(value => this.isObjectVisible(value.object));
    let object = hit?.object;
    while (object && typeof object.userData['nodeId'] !== 'string') object = object.parent ?? undefined;
    this.callbacks.select(object?.userData['nodeId'] as string | undefined ?? null, event.shiftKey || event.ctrlKey || event.metaKey);
  };
  private isObjectVisible(object: THREE.Object3D): boolean { return objectVisible(object); }
  onDraw(listener: () => void): () => void { this.drawListeners.add(listener); return () => this.drawListeners.delete(listener); }
  requestRender = (): void => {
    if (this.frame || this.disposed || this.lost) return;
    this.frame = requestAnimationFrame(() => { this.frame = 0; if (this.disposed || this.lost) return; for (const helper of this.selectionHelpers) helper.update(); this.renderer.render(this.scene, this.camera); for (const listener of this.drawListeners) listener(); });
  };
  async setDocument(document: SceneDocument): Promise<void> {
    if (this.disposed) throw new Error('Scene 视口已关闭');
    const generation = ++this.generation; this.document = document;
    const task = this.build(document).then(next => {
      if (this.disposed || generation !== this.generation) { releaseSceneResources(next); return; }
      const previous = this.resources; if (previous) this.scene.remove(previous.root);
      this.resources = next; this.scene.add(next.root); this.setSelection(this.selected, this.editable);
      if (previous) this.retireResources(previous);
      this.scene.background = this.transparent ? null : new THREE.Color(document.scene.environment.background); this.renderer.toneMappingExposure = document.scene.environment.exposure; this.ambient.intensity = document.scene.environment.ambientIntensity;
      if (this.initialCamera) { const view = document.scene.views['default'] ?? Object.values(document.scene.views)[0]; if (view) this.setCamera(view); this.initialCamera = false; }
      this.requestRender(); this.callbacks.ready?.();
    });
    this.loaded = task;
    try { await task; } catch (error) { if (generation === this.generation && !this.disposed) this.callbacks.error(error); throw error; }
  }
  private async build(document: SceneDocument): Promise<Resources> {
    const resources: Resources = { root: new THREE.Group(), objects: new Map(), geometries: new Set(), materials: new Set(), lights: new Set(), leases: [] };
    resources.root.name = 'Scene';
    const assets = new Map<string, { gltf: GLTF; sourceNodes: Set<THREE.Object3D> }>();
    try {
      for (const [id, asset] of Object.entries(document.scene.assets)) {
        const lease = await this.pool.acquire(asset.sha256); resources.leases.push(lease);
        // Use the actual node objects, not parser.associations: GLTFLoader
        // reduces that map per scene and can omit nodes from another scene.
        const sourceNodes = new Set<THREE.Object3D>(await Promise.all(asset.metadata.nodes.map(node => lease.gltf.parser.getDependency('node', node.nodeIndex))));
        assets.set(id, { gltf: lease.gltf, sourceNodes });
      }
      for (const [id, node] of Object.entries(document.scene.nodes)) {
        const object = new THREE.Group(); object.name = node.name; object.userData = { nodeId: id }; object.visible = node.visible; applyTransform(object, node.transform);
        if (node.kind === 'primitive') {
          let geometry: THREE.BufferGeometry;
          switch (node.geometry.type) {
            case 'box': geometry = new THREE.BoxGeometry(node.geometry.width, node.geometry.height, node.geometry.depth); break;
            case 'sphere': geometry = new THREE.SphereGeometry(node.geometry.radius, GEOMETRY_SEGMENTS.sphereWidth, GEOMETRY_SEGMENTS.sphereHeight); break;
            case 'cylinder': geometry = new THREE.CylinderGeometry(node.geometry.radiusTop, node.geometry.radiusBottom, node.geometry.height, GEOMETRY_SEGMENTS.cylinderRadial); break;
            case 'plane': geometry = new THREE.PlaneGeometry(node.geometry.width, node.geometry.height); break;
          }
          const source = document.scene.materials[node.materialId]!;
          const material = new THREE.MeshStandardMaterial({ color: source.baseColor, roughness: source.roughness, metalness: source.metalness, side: node.geometry.type === 'plane' ? THREE.DoubleSide : THREE.FrontSide });
          resources.geometries.add(geometry); resources.materials.add(material);
          const mesh = new THREE.Mesh(geometry, material); mesh.castShadow = mesh.receiveShadow = true; object.add(mesh);
        } else if (node.kind === 'light') {
          let light: THREE.Light;
          if (node.light.type === 'point') light = new THREE.PointLight(node.light.color, node.light.intensityCandela, node.light.distance);
          else {
            const directed = node.light.type === 'spot' ? new THREE.SpotLight(node.light.color, node.light.intensityCandela, node.light.distance, node.light.angle ?? Math.PI / 4) : new THREE.DirectionalLight(node.light.color, node.light.intensityCandela);
            directed.target.position.set(0, -1, 0); object.add(directed.target); light = directed;
          }
          light.castShadow = !!node.light.castShadow; resources.lights.add(light); object.add(light);
        } else if (node.kind === 'asset-node') {
          const instance = document.scene.nodes[node.instanceId];
          if (instance?.kind !== 'asset-instance') throw new Error('导入模型实例映射失效');
          const asset = document.scene.assets[instance.assetId]!, { gltf, sourceNodes } = assets.get(instance.assetId)!;
          const metadata = asset.metadata.nodes.find(value => value.nodeIndex === node.sourceNodeIndex);
          if (!metadata) throw new Error('导入模型节点映射失效');
          if (metadata.meshIndex !== undefined) {
            // Only the mesh is cloned. The source node's TRS and children are
            // represented by document nodes, so applying them again would double-transform.
            const source = await gltf.parser.getDependency('mesh', metadata.meshIndex) as THREE.Object3D;
            const mesh = cloneAssetMesh(source, node.materialOverride, sourceNodes);
            mesh.traverse(child => {
              if (!(child instanceof THREE.Mesh)) return;
              for (const material of Array.isArray(child.material) ? child.material : [child.material]) resources.materials.add(material);
            });
            object.add(mesh);
          }
        }
        resources.objects.set(id, object);
      }
      for (const [id, node] of Object.entries(document.scene.nodes)) (node.parentId ? resources.objects.get(node.parentId)! : resources.root).add(resources.objects.get(id)!);
      resources.root.updateMatrixWorld(true); return resources;
    } catch (error) { releaseSceneResources(resources); throw error; }
  }
  setSelection(ids: string[], editable: boolean): void {
    this.selected = ids; this.editable = editable; this.controls.detach();
    for (const helper of this.selectionHelpers) { this.helpers.remove(helper); helper.dispose(); }
    this.selectionHelpers = [];
    for (const id of ids) {
      const object = this.resources?.objects.get(id); if (!object || !this.isObjectVisible(object)) continue;
      const box = new THREE.Box3().setFromObject(object); if (!box.isEmpty()) { const helper = new THREE.BoxHelper(object, '#24463a'); this.selectionHelpers.push(helper); this.helpers.add(helper); }
    }
    const id = ids.length === 1 ? ids[0] : undefined, node = id ? this.document?.scene.nodes[id] : undefined;
    if (editable && !this.thumbnail && id && node && !this.locked(id)) { const object = this.resources?.objects.get(id); if (object && this.isObjectVisible(object)) this.controls.attach(object); }
    this.requestRender();
  }
  private locked(id: string): boolean { let node = this.document?.scene.nodes[id]; while (node) { if (node.locked) return true; node = node.parentId ? this.document?.scene.nodes[node.parentId] : undefined; } return false; }
  setTool(mode: 'translate' | 'rotate' | 'scale'): void { this.controls.setMode(mode); this.requestRender(); }
  configureThumbnail(background: 'document' | 'transparent', dpr: number): void { this.transparent = background === 'transparent'; this.renderer.setPixelRatio(Math.max(0.5, Math.min(dpr, 2))); this.scene.background = this.transparent ? null : new THREE.Color(this.document?.scene.environment.background ?? '#f5f5f4'); this.resize(); }
  setSpace(space: 'local' | 'world'): void { this.controls.setSpace(space); }
  setCamera(view: SavedView): void { this.camera.position.fromArray(view.position); this.camera.fov = view.fovDegrees; this.orbit.target.fromArray(view.target); this.camera.updateProjectionMatrix(); this.orbit.update(); this.requestRender(); }
  cameraView(name = '保存视角'): SavedView { return { name, projection: 'perspective', position: this.camera.position.toArray(), target: this.orbit.target.toArray(), fovDegrees: this.camera.fov }; }
  focus(ids: string[] = this.selected): boolean {
    if (!this.resources) return false;
    const box = new THREE.Box3();
    const objects = ids.length ? ids.flatMap(id => { const value = this.resources?.objects.get(id); return value && this.isObjectVisible(value) ? [value] : []; }) : [this.resources.root];
    for (const object of objects) box.expandByObject(object);
    if (box.isEmpty()) return false;
    const center = box.getCenter(new THREE.Vector3());
    const direction = this.camera.position.clone().sub(this.orbit.target).normalize();
    this.orbit.target.copy(center); this.camera.position.copy(center).addScaledVector(direction, framingDistance(box, this.camera)); this.orbit.update(); this.requestRender(); return true;
  }
  anchorState(id: string): AnchorState {
    if (this.document && !this.document.scene.nodes[id]) return { status: 'missing' };
    const object = this.resources?.objects.get(id);
    if (!object || !this.resources || this.disposed || this.lost) return { status: 'unavailable' };
    return projectObjectAnchor(object, this.resources.root, this.camera, this.renderer.domElement.getBoundingClientRect());
  }
  anchor(id: string): AnchorRect | null { const result = this.anchorState(id); return result.status === 'visible' ? result.rect : null; }
  async png(): Promise<Uint8Array> {
    await this.loadedCurrent(); const generation = this.generation;
    const helpersVisible = this.helpers.visible; this.helpers.visible = false;
    try { this.renderer.render(this.scene, this.camera); const blob = await new Promise<Blob>((resolve, reject) => this.renderer.domElement.toBlob(blob => blob ? resolve(blob) : reject(new Error('PNG 编码失败')), 'image/png')); const bytes = new Uint8Array(await blob.arrayBuffer()); this.assertAvailable(); if (generation !== this.generation) throw new Error('导出期间场景已改变，请重试'); return bytes; }
    finally { this.helpers.visible = helpersVisible; this.requestRender(); }
  }
  async glb(): Promise<Uint8Array> {
    await this.loadedCurrent(); const resources = this.resources, generation = this.generation;
    if (!resources) throw new Error('场景未加载');
    // The exported clone shares geometry and textures. Hold the original leases
    // until the asynchronous exporter finishes, including during close/switch.
    this.exportLeases.set(resources, (this.exportLeases.get(resources) ?? 0) + 1);
    try {
      const output = resources.root.clone(true);
      output.traverse(object => { object.userData = {}; });
      const remove: THREE.Object3D[] = []; output.traverse(object => { if (object instanceof THREE.Light || object instanceof THREE.Camera) remove.push(object); }); for (const object of remove) object.removeFromParent();
      const result = await new GLTFExporter().parseAsync(output, { binary: true, onlyVisible: true, trs: true });
      this.assertAvailable(); if (generation !== this.generation) throw new Error('导出期间场景已改变，请重试');
      if (!(result instanceof ArrayBuffer)) throw new Error('GLB 导出器未返回二进制数据');
      return new Uint8Array(result);
    } finally {
      const remaining = this.exportLeases.get(resources)! - 1;
      if (remaining) this.exportLeases.set(resources, remaining);
      else {this.exportLeases.delete(resources); if (this.retiredResources.delete(resources)) releaseSceneResources(resources);}
    }
  }
  private assertAvailable(): void {if (this.disposed || this.lost) throw new Error('WebGL 视口已关闭或上下文不可用');}
  private async loadedCurrent(): Promise<void> {
    for (;;) {const task = this.loaded; await task; this.assertAvailable(); if (task === this.loaded) return;}
  }
  private retireResources(resources: Resources): void {
    if (this.exportLeases.has(resources)) this.retiredResources.add(resources);
    else releaseSceneResources(resources);
  }
  async ready(): Promise<void> { await this.loadedCurrent(); await new Promise<void>(resolve => requestAnimationFrame(() => resolve())); this.assertAvailable(); await this.loadedCurrent(); this.renderer.render(this.scene, this.camera); }
  /** Capture before disposal; no GL queries or context restoration are performed. */
  exportState(): { disposed: boolean; contextLost: boolean; canvasConnected: boolean } {
    return { disposed: this.disposed, contextLost: this.lost, canvasConnected: this.renderer.domElement.isConnected };
  }
  diagnostics(): Record<string, unknown> { return { renderer: this.renderer.getContext().getParameter(this.renderer.getContext().RENDERER), width: this.element.clientWidth, height: this.element.clientHeight, dpr: this.renderer.getPixelRatio(), triangles: this.renderer.info.render.triangles, calls: this.renderer.info.render.calls, geometries: this.renderer.info.memory.geometries, textures: this.renderer.info.memory.textures }; }
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true; this.generation++; if (this.frame) cancelAnimationFrame(this.frame); this.resizeObserver.disconnect(); this.orbit.dispose(); this.controls.dispose();
    for (const helper of this.selectionHelpers) helper.dispose(); this.grid.dispose(); if (this.resources) {this.retireResources(this.resources); this.resources = undefined;}
    this.renderer.domElement.removeEventListener('pointerdown', this.onPointerDown); this.renderer.domElement.removeEventListener('pointerup', this.onPointerUp); this.renderer.domElement.removeEventListener('webglcontextlost', this.onContextLost); this.renderer.domElement.removeEventListener('webglcontextrestored', this.onContextRestored);
    this.renderer.dispose();
    // Canvas repeatedly mounts short-lived editors. Release the GPU context now
    // instead of waiting for browser GC to reclaim detached canvas elements.
    this.renderer.forceContextLoss(); this.renderer.domElement.remove(); this.drawListeners.clear();
  }
}
