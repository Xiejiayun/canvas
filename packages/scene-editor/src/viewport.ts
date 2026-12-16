import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { TransformControls } from 'three/addons/controls/TransformControls.js';
import { GLTFLoader, type GLTF } from 'three/addons/loaders/GLTFLoader.js';
import { exportGlb } from './glb-export.js';
import type { AssemblyEvaluation, MeshExportReport } from '@societas/scene-core';
import { GEOMETRY_SEGMENTS, evaluateSceneGeometry, resolveNodeGeometry, resolveComponentParts, resolveNodeTransform, previewSelectionTransform, descendantsOf, isNodeLocked, selectedRoots, translatedTransform, transformSchema, validateSchema, validateTransform, valuesEqual, type Geometry, type GeneratedGeometry, type Material, type SceneDocument, type AnySavedView, type Transform, type MaterialPatch, type SceneOperation, type SelectionTransformOperation } from '@societas/scene-core';
import { ownBuffer } from '@societas/scene-core';
import { assemblyTransformError } from './assembly-transform.js';
import { ViewportCamera, type CameraMode, type SceneCamera } from './camera.js';
import { clearanceMeshes, SceneInspection, surfaceHit, visibleBounds, type InspectionSettings, type ViewportPick } from './inspection.js';
import { createStudioEnvironment, DEFAULT_VIEW_LIGHTING, fitSceneShadows, type ViewLightingMode } from './presentation.js';
import { DEFAULT_SNAP_SETTINGS, collectSnapTargets, excludedSnapNodes, gridDisplayStep, snapTargetVisible, snapTranslation, type SnapResult, type SnapSettings, type SnapTarget } from './snapping.js';
export { framingDistance, type CameraMode } from './camera.js';

type AssetLease = { gltf: GLTF; release(): void };
interface MaterialBinding { material: THREE.MeshStandardMaterial; sourceMaterialId: string; sourceNodeId?: string; instanceId?: string }
interface Resources {
  root: THREE.Group; objects: Map<string, THREE.Object3D>; geometries: Set<THREE.BufferGeometry>;
  materials: Set<THREE.Material>; lights: Set<THREE.Light>; leases: AssetLease[];
  assembly?: AssemblyEvaluation; materialBindings?: Map<string, MaterialBinding[]>;
}
export interface AnchorRect { top: number; left: number; width: number; height: number }
export type AnchorState = { status: 'visible'; rect: AnchorRect } | { status: 'missing' | 'hidden' | 'offscreen' | 'occluded' | 'unavailable' };
export const ANCHOR_STATE_LABELS: Record<AnchorState['status'], string> = { visible: '可见', missing: '对象已删除', hidden: '对象已隐藏', offscreen: '对象在视野外', occluded: '对象被遮挡', unavailable: '视口尚未就绪' };
function objectVisible(object: THREE.Object3D): boolean { let current: THREE.Object3D | null = object; while (current) { if (!current.visible) return false; current = current.parent; } return true; }
/** Resolves a screen anchor without moving the camera or changing document state. */
export function projectObjectAnchor(object: THREE.Object3D | undefined, root: THREE.Object3D, camera: THREE.Camera, rect: AnchorRect, options?: { skipOcclusion?: boolean; cut?: THREE.Plane | null }): AnchorState {
  if (!object) return { status: 'missing' };
  if (!objectVisible(object)) return { status: 'hidden' };
  if (rect.width <= 0 || rect.height <= 0) return { status: 'unavailable' };
  camera.updateMatrixWorld(true);
  const box = new THREE.Box3().setFromObject(object), center = box.isEmpty() ? object.getWorldPosition(new THREE.Vector3()) : box.getCenter(new THREE.Vector3());
  if (options?.cut && options.cut.distanceToPoint(center) < 0) return { status: 'hidden' };
  const projected = center.clone().project(camera);
  if (![projected.x, projected.y, projected.z].every(Number.isFinite) || projected.z < -1 || projected.z > 1 || Math.abs(projected.x) > 1 || Math.abs(projected.y) > 1) return { status: 'offscreen' };
  if (!options?.skipOcclusion) {
    const ray = new THREE.Raycaster();
    // setFromCamera uses parallel rays in orthographic views, including off-axis anchors.
    ray.setFromCamera(new THREE.Vector2(projected.x, projected.y), camera);
    ray.far = ray.ray.origin.distanceTo(center);
    const first = ray.intersectObject(root, true).find(hit => objectVisible(hit.object) && (!options?.cut || options.cut.distanceToPoint(hit.point) >= 0));
    if (first) {
      let ancestor: THREE.Object3D | null = first.object;
      while (ancestor && ancestor !== object) ancestor = ancestor.parent;
      if (!ancestor) return { status: 'occluded' };
    }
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

/** Decode embedded images through img-src, without fetch in the isolated Host frame. */
export function createSceneGlbLoader(): GLTFLoader {
  const manager = new THREE.LoadingManager();
  manager.setURLModifier(url => { if (!url.startsWith('blob:') && !url.startsWith('data:')) throw new Error('GLB 包含外部资源请求'); return url; });
  return new GLTFLoader(manager).register(parser => {
    // ImageBitmapLoader uses fetch even for embedded blob URLs. Host deliberately
    // blocks connect-src, while allowing these images through img-src.
    parser.textureLoader = new THREE.TextureLoader(manager);
    return {
      name: 'SCENE_embedded_texture_loader',
      loadTexture: async index => {
        const texture = await parser.loadTexture(index);
        // GLTFLoader normally turns a failed image into a null map. A successful
        // Scene load must not silently replace an authored surface with white.
        if (!texture) throw new Error(`GLB 贴图 ${index + 1} 解码失败；请检查内嵌图片`);
        return texture;
      },
    };
  });
}

class AssetPool {
  private entries = new Map<string, { count: number; promise: Promise<GLTF> }>();
  constructor(private read: (hash: string) => Promise<Uint8Array>) {}
  async acquire(hash: string): Promise<AssetLease> {
    let entry = this.entries.get(hash);
    if (!entry) {
      const loader = createSceneGlbLoader();
      entry = { count: 0, promise: this.read(hash).then(bytes => loader.parseAsync(ownBuffer(bytes), '')) };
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
function applyMaterialValues(target: THREE.MeshStandardMaterial, source: Material, override?: MaterialPatch): void {
  target.color.set(override?.baseColor ?? source.baseColor);
  target.roughness = override?.roughness ?? source.roughness;
  target.metalness = override?.metalness ?? source.metalness;
}
/** Nodes whose authored transform feeds evaluated geometry, component parts, or assembly poses. */
function transformSensitiveNodes(document: SceneDocument): Set<string> {
  const sensitive = new Set<string>();
  if (document.version === 6 || document.version === 7 || document.version === 8 || document.version === 9 || document.version === 10) {
    for (const node of Object.values(document.scene.nodes)) {
      if (node.kind === 'boolean') for (const operand of node.operands) sensitive.add(operand);
    }
  }
  if (document.version === 7 || document.version === 8 || document.version === 9 || document.version === 10) {
    for (const definition of Object.values(document.scene.components)) {
      for (const sourceId of definition.nodeIds) sensitive.add(sourceId);
    }
  }
  if (document.version === 8 || document.version === 9 || document.version === 10) {
    const participants = new Set([
      ...document.scene.fixedInstances,
      ...Object.values(document.scene.joints).flatMap(joint => [joint.parent.instanceId, joint.child.instanceId]),
    ]);
    for (const participant of participants) {
      let cursor: string | null = participant;
      const seen = new Set<string>();
      while (cursor !== null && !seen.has(cursor)) {
        seen.add(cursor);
        sensitive.add(cursor);
        cursor = document.scene.nodes[cursor]?.parentId ?? null;
      }
    }
  }
  return sensitive;
}
/** Keep a value snapshot: callers can mutate a document without replacing its identity. */
function rebuildKey(document: SceneDocument): string {
  const sensitiveTransforms = transformSensitiveNodes(document);
  const materialIds = Object.keys(document.scene.materials).sort();
  const nodes = Object.fromEntries(Object.entries(document.scene.nodes).map(([id, node]) => {
    const source: Record<string, unknown> = { ...node };
    delete source.name; delete source.locked; delete source.visible;
    if (!sensitiveTransforms.has(id)) delete source.transform;
    if (node.kind === 'primitive' || node.kind === 'parametric-box' || node.kind === 'extrusion' || node.kind === 'revolve' || node.kind === 'boolean') {
      delete source.materialId;
    } else if (node.kind === 'component-instance') {
      delete source.materialOverride;
    }
    return [id, source];
  }));
  const sceneRest: Record<string, unknown> = { ...document.scene };
  delete sceneRest['environment']; delete sceneRest['materials']; delete sceneRest['views'];
  // CBOR cloning can reorder object keys, so insertion order is not a change.
  return JSON.stringify({ ...document, scene: { ...sceneRest, nodes, materialIds } }, (_key, value: unknown) =>
    value && typeof value === 'object' && !Array.isArray(value)
      ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)) : value);
}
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
  transform(operations: SceneOperation[], baseline: SceneDocument): void;
  error(error: unknown): void;
  ready?(): void;
  cameraChanged?(mode: CameraMode): void;
  gesture?(active: boolean): void;
}
interface TransformGesture {
  document: SceneDocument; ids: string[]; pivotStart: THREE.Matrix4;
  localStart: Map<string, Transform>;
  assembly?: AssemblyEvaluation;
  worldStart: THREE.Vector3; excluded: Set<string>; snapTargets: SnapTarget[];
  operations: SelectionTransformOperation[]; error: unknown;
}

/** Rendering resources are derived; only completed gestures enter the operation engine. */
export class SceneViewport {
  readonly renderer: THREE.WebGLRenderer;
  readonly scene = new THREE.Scene();
  private cameraState = new ViewportCamera();
  orbit: OrbitControls;
  readonly controls: TransformControls;
  private helpers = new THREE.Group();
  private grid = new THREE.GridHelper(20, 40, '#a6aea3', '#d3d8cf');
  private inspection?: SceneInspection;
  private picking: ((sample: ViewportPick) => void) | null = null;
  private ambient = new THREE.HemisphereLight('#ffffff', '#7d828d', 0.4);
  private selectionHelpers: THREE.BoxHelper[] = [];
  private resources: Resources | undefined;
  private pool: AssetPool;
  private resizeObserver: ResizeObserver;
  private callbacks: ViewportCallbacks;
  private document: SceneDocument | undefined;
  private renderedDocument: SceneDocument | undefined;
  private renderedRebuildKey: string | undefined;
  private selected: string[] = [];
  private editable = true;
  private thumbnail: boolean;
  private presentation = false;
  private lightingMode: ViewLightingMode = DEFAULT_VIEW_LIGHTING;
  private studioEnvironment: THREE.WebGLRenderTarget | undefined;
  private transparent = false;
  private headlessGlb = false;
  private disposed = false;
  private lost = false;
  private generation = 0;
  private frame = 0;
  private cachedWidth = 1;
  private cachedHeight = 1;
  private cachedRect: AnchorRect | null = null;
  private snapHintText = '';
  private snapHintWidth = 0;
  private pointerDown = new THREE.Vector2();
  private tapId: number | null = null;
  private dragging = false;
  private transformPointer = false;
  private pivot = new THREE.Group();
  private gesture: TransformGesture | null = null;
  private previewPending = false;
  private snapping = { ...DEFAULT_SNAP_SETTINGS };
  private space: 'local' | 'world' = 'world';
  private snapHint: HTMLDivElement;
  private snapMark: HTMLDivElement;
  private initialCamera = true;
  private restoredView: { source: AnySavedView; observed: AnySavedView } | undefined;
  private drawListeners = new Set<() => void>();
  private loaded: Promise<void> = Promise.resolve();
  private exportLeases = new Map<Resources, number>();
  private retiredResources = new Set<Resources>();

  constructor(private element: HTMLElement, readAsset: (hash: string) => Promise<Uint8Array>, callbacks: ViewportCallbacks, thumbnail = false, options?: { headlessGlb?: boolean }) {
    this.thumbnail = thumbnail; this.callbacks = callbacks; this.pool = new AssetPool(readAsset);
    this.headlessGlb = !!options?.headlessGlb;
    if (this.headlessGlb) {
      this.renderer = {
        domElement: element.ownerDocument.createElement('canvas'),
        toneMappingExposure: 1,
        setPixelRatio() {}, setSize() {}, render() {}, dispose() {}, forceContextLoss() {}, getPixelRatio: () => 1,
        info: { render: { triangles: 0, calls: 0 }, memory: { geometries: 0, textures: 0 } },
        getContext: () => ({ RENDERER: 0, getParameter: () => 'headless-glb' }),
      } as unknown as THREE.WebGLRenderer;
      this.snapHint = element.ownerDocument.createElement('div');
      this.snapMark = element.ownerDocument.createElement('div');
      this.orbit = { target: this.cameraState.target, enabled: false, enableDamping: false, enableRotate: false, minZoom: 0.001, maxZoom: 1000, minDistance: 0.05, maxDistance: 2000, update() {}, dispose() {}, addEventListener() {}, removeEventListener() {} } as unknown as OrbitControls;
      this.controls = { mode: 'translate', axis: null, dragging: false, enabled: false, object: undefined, camera: this.camera, setSpace() {}, setMode() {}, attach() {}, detach() {}, dispose() {}, addEventListener() {}, getHelper: () => new THREE.Object3D() } as unknown as TransformControls;
      this.resizeObserver = { observe() {}, unobserve() {}, disconnect() {} } as unknown as ResizeObserver;
      this.helpers.visible = false; this.scene.add(this.helpers, this.ambient);
      return;
    }
    this.renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, preserveDrawingBuffer: false, powerPreference: 'high-performance' });
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.shadowMap.enabled = true; this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.renderer.setPixelRatio(Math.min(devicePixelRatio || 1, 2));
    // The same neutral reflection environment is available while editing and in
    // thumbnails. It is a viewing preference, separate from hiding editor aids.
    try { this.applyViewLighting(); }
    catch (error) { this.renderer.dispose(); this.renderer.forceContextLoss(); throw error; }
    this.renderer.domElement.setAttribute('aria-label', '3D 场景视口'); this.renderer.domElement.tabIndex = 0;
    element.appendChild(this.renderer.domElement);
    this.snapHint = element.ownerDocument.createElement('div'); this.snapHint.setAttribute('role', 'status'); this.snapHint.setAttribute('aria-label', '平移捕捉提示'); this.snapHint.hidden = true;
    this.snapHint.style.cssText = 'position:absolute;left:0;top:0;pointer-events:none;z-index:2;max-width:calc(100% - 24px);padding:4px 7px;border:1px solid var(--accent, #24463a);border-radius:4px;background:color-mix(in srgb, var(--paper, #ffffff) 96%, transparent);color:var(--accent, #24463a);font-size:11px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis';
    this.snapMark = element.ownerDocument.createElement('div'); this.snapMark.setAttribute('aria-hidden', 'true'); this.snapMark.hidden = true;
    this.snapMark.style.cssText = 'position:absolute;left:0;top:0;pointer-events:none;z-index:2;width:12px;height:12px;transform:translate(-50%,-50%);border:2px solid var(--accent, #24463a);background:color-mix(in srgb, var(--paper, #ffffff) 72%, transparent);border-radius:50%';
    element.appendChild(this.snapHint); element.appendChild(this.snapMark);
    this.orbit = this.createOrbit();
    this.controls = new TransformControls(this.camera, this.renderer.domElement);
    this.controls.setSpace('world'); this.controls.addEventListener('change', this.requestRender);
    this.controls.addEventListener('dragging-changed', event => {
      this.dragging = !!event.value; this.callbacks.gesture?.(this.dragging); this.orbit.enabled = !event.value;
      if (event.value && this.document && this.document === this.renderedDocument && this.controls.object) {
        this.pivot.updateMatrix();
        this.refreshCachedRect();
        const ids = selectedRoots(this.document, this.selected), excluded = excludedSnapNodes(this.document, ids);
        const localStart = new Map<string, Transform>();
        for (const id of ids) {
          const object = this.resources!.objects.get(id)!;
          localStart.set(id, { position: object.position.toArray(), rotation: object.quaternion.toArray(), scale: object.scale.toArray() });
        }
        this.gesture = { document: this.document, ids, localStart, assembly: this.resources?.assembly, pivotStart: this.pivot.matrix.clone(), worldStart: this.controls.object.getWorldPosition(new THREE.Vector3()), excluded, snapTargets: this.snapping.bounds ? collectSnapTargets(this.document, excluded) : [], operations: [], error: null };
      } else if (!event.value) this.finishTransform();
    });
    this.controls.addEventListener('objectChange', () => { this.previewPending = true; this.requestRender(); });
    this.helpers.add(this.grid, this.pivot, this.controls.getHelper()); this.grid.position.y = -0.002;
    this.helpers.visible = !thumbnail; this.scene.add(this.helpers, this.ambient);
    this.renderer.domElement.addEventListener('pointerdown', this.onPointerDown);
    this.renderer.domElement.addEventListener('pointermove', this.onPointerMove);
    this.renderer.domElement.addEventListener('pointerup', this.onPointerUp);
    this.renderer.domElement.addEventListener('pointercancel', this.onCancelTransform);
    window.addEventListener('blur', this.onCancelTransform);
    window.addEventListener('resize', this.invalidateCachedRect);
    window.addEventListener('scroll', this.invalidateCachedRect, true);
    this.renderer.domElement.addEventListener('webglcontextlost', this.onContextLost);
    this.renderer.domElement.addEventListener('webglcontextrestored', this.onContextRestored);
    this.resizeObserver = new ResizeObserver(this.resize); this.resizeObserver.observe(element); this.resize();
  }
  get camera(): SceneCamera { return this.cameraState.camera; }
  get cameraMode(): CameraMode { return this.cameraState.cameraMode; }
  private createOrbit(): OrbitControls {
    const orbit = new OrbitControls(this.camera, this.renderer.domElement);
    orbit.target = this.cameraState.target; orbit.enableDamping = false; orbit.enableRotate = this.cameraMode === 'perspective';
    orbit.minZoom = 0.001; orbit.maxZoom = 1000;
    this.updateOrbit(orbit); orbit.addEventListener('change', this.requestRender); return orbit;
  }
  private updateOrbit(orbit = this.orbit): void {
    const distance = this.camera.position.distanceTo(this.cameraState.target);
    // Mode switches and focus may legitimately move beyond the usual dolly limits.
    orbit.minDistance = Math.min(0.05, distance); orbit.maxDistance = Math.max(2000, distance); orbit.update();
  }
  private replaceOrbit(): void {
    // OrbitControls caches camera.up at construction; top view requires a fresh basis.
    this.orbit.removeEventListener('change', this.requestRender); this.orbit.dispose(); this.orbit = this.createOrbit(); this.controls.camera = this.camera;
  }
  private onContextLost = (event: Event): void => { event.preventDefault(); this.cancelTransform(); this.lost = true; this.controls.detach(); this.callbacks.error(new Error('WebGL 上下文丢失；文档数据已保留，请恢复显卡上下文或重新打开视图')); };
  private onContextRestored = (): void => {
    this.lost = false;
    try { this.restoreViewLighting(); }
    catch (error) { this.setSelection(this.selected, this.editable); this.callbacks.error(error); return; }
    this.setSelection(this.selected, this.editable); this.callbacks.ready?.();
  };
  private invalidateCachedRect = (): void => { this.cachedRect = null; };
  private refreshCachedRect(): AnchorRect {
    const raw = this.renderer.domElement.getBoundingClientRect();
    const rect: AnchorRect = { left: raw.left, top: raw.top, width: raw.width, height: raw.height };
    this.cachedRect = rect;
    return rect;
  }
  get viewportSize(): { width: number; height: number } { return { width: this.cachedWidth, height: this.cachedHeight }; }
  private resize = (): void => {
    if (this.disposed) return;
    this.cancelTransform();
    const width = Math.max(1, this.element.clientWidth), height = Math.max(1, this.element.clientHeight);
    this.cachedWidth = width; this.cachedHeight = height; this.cachedRect = null;
    this.renderer.setSize(width, height); this.cameraState.resize(width / height); this.requestRender();
  };
  private onPointerDown = (event: PointerEvent): void => {
    this.tapId = event.isPrimary && event.button === 0 ? event.pointerId : null;
    this.pointerDown.set(event.clientX, event.clientY); this.transformPointer = this.dragging;
  };
  private onPointerMove = (event: PointerEvent): void => {
    if (event.pointerId === this.tapId && Math.hypot(event.clientX - this.pointerDown.x, event.clientY - this.pointerDown.y) > 4) this.tapId = null;
    // OrbitControls' fixed 1 mm change threshold misses visible pans at small scales.
    // The queued draw sees the camera after the controls finish this gesture update.
    if (event.buttons || event.pointerType === 'touch') this.requestRender();
  };
  private onPointerUp = (event: PointerEvent): void => {
    if (event.pointerId !== this.tapId) return;
    this.tapId = null;
    if (this.transformPointer) { this.transformPointer = false; return; }
    const resources = this.resources;
    if (this.presentation || this.thumbnail || this.lost || this.dragging || this.controls.object && this.controls.axis || !resources || this.renderedDocument !== this.document) return;
    if (Math.hypot(event.clientX - this.pointerDown.x, event.clientY - this.pointerDown.y) > 4) return;
    const raycaster = this.pointerRay(event);
    if (!raycaster) return;
    const pick = () => surfaceHit(raycaster, resources.root, this.camera, resources.objects, this.inspection?.cut);
    const hit = this.inspection ? this.inspection.withMaterials(resources.root, pick) : pick();
    if (this.picking) this.picking({ ray: raycaster.ray, hit });
    else this.callbacks.select(hit?.nodeId ?? null, event.shiftKey || event.ctrlKey || event.metaKey);
  };
  private pointerRay(event: PointerEvent): THREE.Raycaster | null {
    const rect = this.refreshCachedRect();
    if (!rect.width || !rect.height) return null;
    this.camera.updateMatrixWorld(true);
    const raycaster = new THREE.Raycaster();
    raycaster.setFromCamera(new THREE.Vector2((event.clientX - rect.left) / rect.width * 2 - 1, -(event.clientY - rect.top) / rect.height * 2 + 1), this.camera);
    return raycaster;
  }
  trackDrawingRay(update: (ray: THREE.Ray | null) => void): () => void {
    const canvas = this.renderer.domElement;
    const move = (event: PointerEvent) => update(event.buttons || this.lost ? null : this.pointerRay(event)?.ray ?? null);
    const clear = () => update(null);
    canvas.addEventListener('pointermove', move); canvas.addEventListener('pointerleave', clear);
    canvas.addEventListener('wheel', clear);
    return () => {
      canvas.removeEventListener('pointermove', move); canvas.removeEventListener('pointerleave', clear);
      canvas.removeEventListener('wheel', clear);
    };
  }
  private isObjectVisible(object: THREE.Object3D): boolean { return objectVisible(object); }
  pickPoints(handler: (sample: ViewportPick) => void): () => void {
    if (this.picking) throw new Error('请先完成当前取点操作');
    this.picking = handler; this.tapId = null;
    this.renderer.domElement.style.cursor = 'crosshair';
    this.setSelection(this.selected, this.editable);
    return () => {
      if (this.picking !== handler) return;
      this.picking = null; this.tapId = null;
      if (this.disposed) return;
      this.renderer.domElement.style.cursor = '';
      this.setSelection(this.selected, this.editable);
    };
  }
  showPreview(preview: THREE.Object3D): () => void {
    this.helpers.add(preview); this.requestRender();
    return () => { this.helpers.remove(preview); this.requestRender(); };
  }
  setInspection(settings: InspectionSettings): void {
    if (this.disposed || this.thumbnail || this.headlessGlb) return;
    const wasSection = this.inspection?.settings.mode === 'section';
    this.inspection ??= new SceneInspection();
    this.inspection.update(settings, this.resources?.root);
    this.grid.visible = settings.grid;
    if (wasSection !== (settings.mode === 'section')) this.setSelection(this.selected, this.editable);
    this.requestRender();
  }
  private refreshSection(): void {
    if (this.inspection?.settings.mode === 'section') this.inspection.update(this.inspection.settings, this.resources?.root);
  }
  private renderViewport(): void {
    const draw = () => this.renderer.render(this.scene, this.camera);
    if (!this.inspection || this.presentation || !this.resources) return draw();
    const clipping = this.renderer.localClippingEnabled;
    try {
      this.renderer.localClippingEnabled = !!this.inspection.cut;
      this.inspection.withMaterials(this.resources.root, draw);
    } finally { this.renderer.localClippingEnabled = clipping; }
  }
  onDraw(listener: () => void): () => void { this.drawListeners.add(listener); return () => this.drawListeners.delete(listener); }
  requestRender = (): void => {
    if (this.headlessGlb || this.frame || this.disposed || this.lost) return;
    this.frame = requestAnimationFrame(() => { this.frame = 0; if (this.disposed || this.lost) return; if (this.previewPending) this.previewTransform(); for (const helper of this.selectionHelpers) helper.update(); this.renderViewport(); for (const listener of this.drawListeners) listener(); });
  };
  private syncEnvironment(document: SceneDocument): void {
    this.scene.background = this.transparent ? null : new THREE.Color(document.scene.environment.background);
    this.renderer.toneMappingExposure = document.scene.environment.exposure;
    this.ambient.intensity = document.scene.environment.ambientIntensity;
  }
  private syncFastState(document: SceneDocument): boolean {
    if (!this.resources) return false;
    const sensitiveTransforms = transformSensitiveNodes(document);
    const bindings = this.resources.materialBindings;
    for (const [id, node] of Object.entries(document.scene.nodes)) {
      const object = this.resources.objects.get(id);
      if (!object) return false;
      object.name = node.name;
      object.visible = node.visible;
      if (!sensitiveTransforms.has(id)) applyTransform(object, node.transform);
      const nodeBindings = bindings?.get(id);
      if (nodeBindings) {
        if (node.kind === 'primitive' || node.kind === 'parametric-box' || node.kind === 'extrusion' || node.kind === 'revolve' || node.kind === 'boolean') {
          const source = document.scene.materials[node.materialId];
          if (!source) return false;
          for (const binding of nodeBindings) {
            binding.sourceMaterialId = node.materialId;
            applyMaterialValues(binding.material, source);
          }
        } else if (node.kind === 'component-instance') {
          for (const binding of nodeBindings) {
            const sourceNode = binding.sourceNodeId ? document.scene.nodes[binding.sourceNodeId] : undefined;
            const materialId = sourceNode && 'materialId' in sourceNode && typeof sourceNode.materialId === 'string'
              ? sourceNode.materialId
              : binding.sourceMaterialId;
            const source = document.scene.materials[materialId];
            if (!source) return false;
            binding.sourceMaterialId = materialId;
            applyMaterialValues(binding.material, source, node.materialOverride);
          }
        }
      }
    }
    this.syncEnvironment(document);
    this.resources.root.updateMatrixWorld(true);
    fitSceneShadows(this.resources.root, this.resources.lights);
    return true;
  }
  async setDocument(document: SceneDocument): Promise<void> {
    if (this.disposed) throw new Error('Scene 视口已关闭');
    this.cancelTransform(); this.controls.detach();
    const generation = ++this.generation; this.document = document;
    const key = rebuildKey(document);
    if (this.resources && key === this.renderedRebuildKey && this.syncFastState(document)) {
      this.renderedDocument = document; this.loaded = Promise.resolve(); this.refreshSection();
      this.setSelection(this.selected, this.editable); this.callbacks.ready?.();
      return;
    }
    const task = this.build(document).then(next => {
      if (this.disposed || generation !== this.generation) { releaseSceneResources(next); return; }
      const previous = this.resources; if (previous) this.scene.remove(previous.root);
      // Asset loading yields to callers. An in-place edit during that await can
      // change the built geometry; never label it with the earlier source key.
      this.renderedRebuildKey = rebuildKey(document) === key ? key : undefined;
      this.resources = next; this.renderedDocument = document; this.scene.add(next.root); this.refreshSection(); this.setSelection(this.selected, this.editable);
      if (previous) this.retireResources(previous);
      this.syncEnvironment(document);
      if (this.initialCamera) { const view = document.scene.views['default'] ?? Object.values(document.scene.views)[0]; if (view) this.setCamera(view); this.initialCamera = false; }
      this.requestRender(); this.callbacks.ready?.();
    });
    this.loaded = task;
    try { await task; } catch (error) { if (generation === this.generation && !this.disposed) this.callbacks.error(error); throw error; }
  }
  private async build(document: SceneDocument): Promise<Resources> {
    // The session keeps the parameter source. Derived dimensions exist only for this build.
    const evaluation = document.version !== 1 ? evaluateSceneGeometry(document) : undefined;
    const assembly = evaluation?.assembly;
    const materialBindings = new Map<string, MaterialBinding[]>();
    const resources: Resources = { root: new THREE.Group(), objects: new Map(), geometries: new Set(), materials: new Set(), lights: new Set(), leases: [], assembly, materialBindings };
    resources.root.name = 'Scene';
    // Every source geometry is shared by its visible source and all component parts
    // within this build. The resource Set owns each allocation exactly once.
    const geometryBySource = new Map<string | GeneratedGeometry, THREE.BufferGeometry>();
    const registerBinding = (nodeId: string, binding: MaterialBinding) => {
      const list = materialBindings.get(nodeId);
      if (list) list.push(binding); else materialBindings.set(nodeId, [binding]);
    };
    const meshFor = (id: string, shape: Geometry | GeneratedGeometry, source: Material): THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial> => {
      const key = shape.type === 'mesh' ? shape : id;
      let shared = geometryBySource.get(key);
      if (!shared) {
        let geometry: THREE.BufferGeometry;
        switch (shape.type) {
          case 'mesh': {
            geometry = new THREE.BufferGeometry();
            geometry.setAttribute('position', new THREE.Float32BufferAttribute(shape.positions, 3));
            geometry.setIndex(shape.indices);
            // glTF has no flatShading flag. Split face vertices so exported
            // cap/side normals preserve the same sharp edges as the viewport.
            const indexed = geometry; geometry = indexed.toNonIndexed(); indexed.dispose();
            geometry.computeVertexNormals();
            break;
          }
          case 'box': geometry = new THREE.BoxGeometry(shape.width, shape.height, shape.depth); break;
          case 'sphere': geometry = new THREE.SphereGeometry(shape.radius, GEOMETRY_SEGMENTS.sphereWidth, GEOMETRY_SEGMENTS.sphereHeight); break;
          case 'cylinder': geometry = new THREE.CylinderGeometry(shape.radiusTop, shape.radiusBottom, shape.height, GEOMETRY_SEGMENTS.cylinderRadial); break;
          case 'plane': geometry = new THREE.PlaneGeometry(shape.width, shape.height); break;
        }
        shared = geometry; geometryBySource.set(key, shared); resources.geometries.add(shared);
      }
      const material = new THREE.MeshStandardMaterial({ color: source.baseColor, roughness: source.roughness, metalness: source.metalness, side: shape.type === 'plane' ? THREE.DoubleSide : THREE.FrontSide });
      const zone = document.version === 10 && document.scene.clearanceZones.includes(id);
      if (zone) { material.wireframe = true; material.depthWrite = false; }
      resources.materials.add(material);
      const mesh = new THREE.Mesh(shared, material); mesh.castShadow = mesh.receiveShadow = !zone;
      // A display-only region must not intercept selection, comment or snap rays.
      // Its authored children remain pickable; select the region in the object tree.
      if (zone) { clearanceMeshes.add(mesh); mesh.raycast = () => {}; }
      return mesh;
    };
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
        const object = new THREE.Group(); object.name = node.name; object.userData = { nodeId: id }; object.visible = node.visible; applyTransform(object, resolveNodeTransform(document, id, assembly));
        if (node.kind === 'primitive' || node.kind === 'parametric-box' || node.kind === 'extrusion' || node.kind === 'revolve' || node.kind === 'boolean') {
          const mesh = meshFor(id, resolveNodeGeometry(document, id, evaluation)!, document.scene.materials[node.materialId]!);
          registerBinding(id, { material: mesh.material, sourceMaterialId: node.materialId });
          object.add(mesh);
        } else if (node.kind === 'component-instance') {
          for (const part of resolveComponentParts(document, id, evaluation)) {
            const mesh = meshFor(part.sourceId, part.geometry, part.material);
            const sourceNode = document.scene.nodes[part.sourceId];
            if (sourceNode && 'materialId' in sourceNode && typeof sourceNode.materialId === 'string') {
              registerBinding(id, { material: mesh.material, sourceMaterialId: sourceNode.materialId, sourceNodeId: part.sourceId, instanceId: id });
            }
            applyTransform(mesh, part.transform); object.add(mesh);
          }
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
      resources.root.updateMatrixWorld(true); fitSceneShadows(resources.root, resources.lights); return resources;
    } catch (error) { releaseSceneResources(resources); throw error; }
  }
  setSelection(ids: string[], editable: boolean): void {
    this.cancelTransform();
    this.selected = ids.filter(id => this.document?.scene.nodes[id]); ids = this.selected; this.editable = editable; this.controls.detach();
    for (const helper of this.selectionHelpers) { this.helpers.remove(helper); helper.dispose(); }
    this.selectionHelpers = [];
    if (this.picking || this.inspection?.settings.mode === 'section') { this.requestRender(); return; }
    for (const id of ids) {
      const object = this.resources?.objects.get(id); if (!object || !this.isObjectVisible(object)) continue;
      const box = new THREE.Box3().setFromObject(object); if (!box.isEmpty()) { const helper = new THREE.BoxHelper(object, '#24463a'); this.selectionHelpers.push(helper); this.helpers.add(helper); }
    }
    if (editable && !this.thumbnail && !this.presentation && !this.lost && ids.length && this.document && this.document === this.renderedDocument) {
      const roots = selectedRoots(this.document, ids), objects = roots.map(id => this.resources?.objects.get(id));
      const locked = roots.some(id => !!assemblyTransformError(this.document!, id) || descendantsOf(this.document!, id).some(child => isNodeLocked(this.document!, child)));
      if (!locked && objects.every(object => object && this.isObjectVisible(object))) {
        if (ids.length === 1) this.controls.attach(objects[0]!);
        else {
          const box = new THREE.Box3();
          for (const object of objects) {
            const bounds = new THREE.Box3().setFromObject(object!);
            if (bounds.isEmpty()) box.expandByPoint(object!.getWorldPosition(new THREE.Vector3())); else box.union(bounds);
          }
          box.getCenter(this.pivot.position); this.pivot.quaternion.identity(); this.pivot.scale.set(1, 1, 1); this.pivot.updateMatrixWorld(true);
          this.controls.attach(this.pivot);
        }
      }
    }
    this.requestRender();
  }
  private previewTransform = (): void => {
    this.previewPending = false;
    const gesture = this.gesture, object = this.controls.object;
    if (!gesture || !object) return;
    try {
      if (this.controls.mode === 'translate' && this.snappingActive) {
        this.resources?.root.updateMatrixWorld(true);
        const snapSize = { width: this.cachedWidth, height: this.cachedHeight };
        const result = snapTranslation(object.getWorldPosition(new THREE.Vector3()), gesture.worldStart, this.snapping, this.controls.axis ?? '', this.camera, snapSize, gesture.snapTargets,
          target => !!this.resources && snapTargetVisible(target, this.resources.root, this.camera, gesture.excluded));
        const delta = result.position.clone().sub(gesture.worldStart);
        gesture.operations = previewSelectionTransform(gesture.document, gesture.ids, new THREE.Matrix4().makeTranslation(delta).elements, { assembly: gesture.assembly });
        if (object === this.pivot) { this.pivot.position.copy(result.position); this.pivot.updateMatrix(); }
        this.showSnap(result);
      } else if (object === this.pivot) {
        this.pivot.updateMatrix();
        const delta = this.pivot.matrix.clone().multiply(gesture.pivotStart.clone().invert());
        gesture.operations = previewSelectionTransform(gesture.document, gesture.ids, delta.elements, { rigidDelta: this.controls.mode === 'rotate', assembly: gesture.assembly });
      } else {
        const transform: Transform = { position: object.position.toArray(), rotation: object.quaternion.toArray(), scale: object.scale.toArray() };
        validateSchema(transform, transformSchema); validateTransform(transform);
        gesture.operations = valuesEqual(transform, gesture.document.scene.nodes[gesture.ids[0]!]!.transform) ? [] : [{ type: 'setTransform', id: gesture.ids[0]!, transform }];
      }
      gesture.error = null;
      // Capture raw gizmo coordinates first, then replace the entire previous preview,
      // including when the new operations are empty after returning to the baseline.
      this.restoreTransform(gesture);
      for (const operation of gesture.operations) {
        const target = this.resources?.objects.get(operation.id);
        if (target) applyTransform(target, operation.type === 'translate' ? translatedTransform(gesture.document, operation.id, operation.delta, operation.space, gesture.assembly) : { ...gesture.document.scene.nodes[operation.id]!.transform, ...operation.transform });
      }
    } catch (error) { gesture.operations = []; gesture.error = error; this.restoreTransform(gesture); this.showSnap(null); }
  };
  private showSnap(result: SnapResult | null): void {
    const wasHidden = this.snapHint.hidden;
    this.snapHint.hidden = this.snapMark.hidden = !result?.kind;
    if (!result?.kind) return;
    const point = result.position.clone().project(this.camera), width = this.cachedWidth, height = this.cachedHeight;
    const x = (point.x + 1) * width / 2, y = (1 - point.y) * height / 2;
    this.snapMark.style.transform = `translate3d(${x}px, ${y}px, 0) translate(-50%, -50%)`;
    const text = result.kind === 'bounds' ? `边界角点 · ${this.document?.scene.nodes[result.target!.nodeId]?.name ?? '基本体'}` : `网格捕捉 · ${Number((this.snapping.step * 1000).toPrecision(8))} mm`;
    if (this.snapHintText !== text) {
      this.snapHint.textContent = text;
      this.snapHintText = text;
      this.snapHintWidth = this.snapHint.offsetWidth || Math.min(width - 24, text.length * 10 + 24);
    } else if (wasHidden && this.snapHintWidth === 0) {
      this.snapHintWidth = this.snapHint.offsetWidth || Math.min(width - 24, text.length * 10 + 24);
    }
    // Keep the caption above the comment button/status area, including compact viewports.
    const hintLeft = Math.max(12, Math.min(x + 14, width - this.snapHintWidth - 12));
    const hintTop = Math.max(8, Math.min(y + 14, height - 90));
    this.snapHint.style.transform = `translate3d(${hintLeft}px, ${hintTop}px, 0)`;
  }
  private restoreTransform(gesture: TransformGesture): void {
    // Rendered local poses already contain the assembly solution for this
    // immutable gesture baseline. Never solve the document again per object/frame.
    for (const [id, transform] of gesture.localStart) { const object = this.resources?.objects.get(id); if (object) applyTransform(object, transform); }
  }
  private finishTransform(): void {
    const gesture = this.gesture; if (!gesture) return;
    if (this.previewPending) this.previewTransform();
    this.gesture = null; this.previewPending = false; this.restoreTransform(gesture); this.showSnap(null);
    try {
      if (gesture.error) throw gesture.error;
      if (gesture.operations.length) this.callbacks.transform(gesture.operations, gesture.document);
    } catch (error) { this.callbacks.error(error); }
    this.setSelection(this.selected, this.editable);
  }
  /** Cancelling never enters the operation journal or leaves a preview in exports. */
  cancelTransform(): boolean {
    const gesture = this.gesture; if (!gesture) return false;
    this.gesture = null; this.previewPending = false; this.restoreTransform(gesture); this.showSnap(null);
    this.pivot.matrix.copy(gesture.pivotStart); this.pivot.matrix.decompose(this.pivot.position, this.pivot.quaternion, this.pivot.scale);
    this.controls.dragging = false; this.controls.axis = null; this.dragging = false; this.callbacks.gesture?.(false); this.orbit.enabled = true;
    this.requestRender(); return true;
  }
  private onCancelTransform = (): void => { this.tapId = null; this.cancelTransform(); };
  private get snappingActive(): boolean { return this.snapping.grid || this.snapping.bounds || this.snapping.axis !== 'all'; }
  private configureTransformControls(): void {
    const translate = this.controls.mode === 'translate';
    this.controls.setSpace(translate && this.snappingActive ? 'world' : this.space);
    this.controls.showX = !translate || this.snapping.axis === 'all' || this.snapping.axis === 'x';
    this.controls.showY = !translate || this.snapping.axis === 'all' || this.snapping.axis === 'y';
    this.controls.showZ = !translate || this.snapping.axis === 'all' || this.snapping.axis === 'z';
  }
  setSnapping(options: SnapSettings): void {
    const displayStep = gridDisplayStep(options.step);
    if (!['xz', 'xy', 'yz'].includes(options.plane) || !['all', 'x', 'y', 'z'].includes(options.axis) || typeof options.grid !== 'boolean' || typeof options.bounds !== 'boolean') throw new Error('捕捉设置无效');
    if ((Object.keys(DEFAULT_SNAP_SETTINGS) as (keyof SnapSettings)[]).every(key => this.snapping[key] === options[key])) return;
    this.cancelTransform(); this.snapping = { ...options }; this.configureTransformControls();
    this.helpers.remove(this.grid); this.grid.dispose(); this.grid = new THREE.GridHelper(displayStep * 40, 40, '#a6aea3', '#d3d8cf');
    const offset = Math.min(0.002, options.step / 20);
    this.grid.rotation.set(options.plane === 'xy' ? Math.PI / 2 : 0, 0, options.plane === 'yz' ? -Math.PI / 2 : 0);
    this.grid.position.set(options.plane === 'yz' ? -offset : 0, options.plane === 'xz' ? -offset : 0, options.plane === 'xy' ? -offset : 0);
    this.grid.visible = this.inspection?.settings.grid ?? true;
    this.helpers.add(this.grid); this.requestRender();
  }
  setTool(mode: 'translate' | 'rotate' | 'scale'): void { if (mode !== this.controls.mode) this.cancelTransform(); this.controls.setMode(mode); this.configureTransformControls(); this.requestRender(); }
  private getStudioEnvironment(): THREE.Texture {
    this.studioEnvironment ??= createStudioEnvironment(this.renderer);
    return this.studioEnvironment.texture;
  }
  private applyViewLighting(): void {
    this.scene.environment = this.lightingMode === 'studio' ? this.getStudioEnvironment() : null;
    this.scene.environmentIntensity = 0.45;
  }
  private restoreViewLighting(): void {
    // Render-target pixels are lost with the context; regenerate the studio
    // instead of reusing an empty environment texture after recovery.
    this.studioEnvironment?.dispose(); this.studioEnvironment = undefined; this.scene.environment = null;
    this.applyViewLighting();
  }
  /** Viewing light never changes authored lights, background, exposure or material values. */
  setLightingMode(mode: ViewLightingMode): void {
    if (mode !== 'studio' && mode !== 'authored') throw new Error('不支持的观看光照');
    if (this.disposed || this.lost) throw new Error('WebGL 当前不可用，无法切换观看光照');
    if (this.lightingMode === mode) return;
    const environment = mode === 'studio' ? this.getStudioEnvironment() : null;
    this.lightingMode = mode; this.scene.environment = environment;
    this.scene.environmentIntensity = 0.45; this.requestRender();
  }
  getLightingMode(): ViewLightingMode { return this.lightingMode; }
  /** Local presentation preference: source materials, lights and saved views stay authored. */
  setPresentation(enabled: boolean): void {
    if (this.presentation === enabled) return;
    if (this.disposed || this.lost) throw new Error('WebGL 当前不可用，无法切换展示模式');
    this.cancelTransform(); this.presentation = enabled;
    this.helpers.visible = !enabled && !this.thumbnail; this.controls.enabled = !enabled && !this.thumbnail;
    this.setSelection(this.selected, this.editable); this.requestRender();
  }
  isPresentation(): boolean { return this.presentation; }
  configureThumbnail(background: 'document' | 'transparent', dpr: number): void { this.transparent = background === 'transparent'; this.renderer.setPixelRatio(Math.max(0.5, Math.min(dpr, 2))); this.scene.background = this.transparent ? null : new THREE.Color(this.document?.scene.environment.background ?? '#f5f5f4'); this.resize(); }
  setSpace(space: 'local' | 'world'): void { if (space !== this.space) this.cancelTransform(); this.space = space; this.configureTransformControls(); }
  setCameraMode(mode: CameraMode): void {
    if (mode === this.cameraMode) return; this.cancelTransform();
    this.setSnapping({ ...this.snapping, plane: mode === 'front' ? 'xy' : mode === 'right' ? 'yz' : 'xz' });
    this.cameraState.setMode(mode); this.replaceOrbit(); this.requestRender(); this.callbacks.cameraChanged?.(mode);
  }
  setCamera(view: AnySavedView): void {
    this.cancelTransform();
    const mode = view.projection === 'perspective' ? 'perspective' : view.orientation;
    const changed = this.cameraMode !== mode; this.cameraState.setView(view);
    if (changed) { this.setSnapping({ ...this.snapping, plane: mode === 'front' ? 'xy' : mode === 'right' ? 'yz' : 'xz' }); this.replaceOrbit(); this.callbacks.cameraChanged?.(mode); } else this.updateOrbit();
    // OrbitControls can round the pose while synchronizing without user input.
    // Keep source metadata only while the observed camera remains exactly unchanged.
    this.restoredView = { source: structuredClone(view), observed: this.cameraState.savedView(view.name, view.projection === 'orthographic') };
    this.requestRender();
  }
  cameraView(name = '保存视角'): AnySavedView {
    const observed = this.cameraState.savedView(name, this.document?.version === 10);
    if (this.restoredView && valuesEqual(observed, { ...this.restoredView.observed, name })) return { ...structuredClone(this.restoredView.source), name };
    this.restoredView = undefined;
    return observed;
  }
  focus(ids: string[] = this.selected): boolean {
    this.cancelTransform();
    if (!this.resources) return false;
    const objects = ids.length ? ids.flatMap(id => { const value = this.resources?.objects.get(id); return value && this.isObjectVisible(value) ? [value] : []; }) : [this.resources.root];
    const box = visibleBounds(objects);
    if (box.isEmpty()) return false;
    this.cameraState.focus(box); this.updateOrbit(); this.requestRender(); return true;
  }
  anchorState(id: string, options?: { skipOcclusion?: boolean; local?: boolean }): AnchorState {
    if (this.document && !this.document.scene.nodes[id]) return { status: 'missing' };
    const object = this.resources?.objects.get(id);
    if (!object || !this.resources || this.disposed || this.lost) return { status: 'unavailable' };
    const rect: AnchorRect = options?.local
      ? { left: 0, top: 0, width: this.cachedWidth, height: this.cachedHeight }
      : (this.cachedRect ?? this.refreshCachedRect());
    return projectObjectAnchor(object, this.resources.root, this.camera, rect, { skipOcclusion: !!options?.skipOcclusion, cut: this.presentation ? null : this.inspection?.cut ?? null });
  }
  anchor(id: string): AnchorRect | null { const result = this.anchorState(id); return result.status === 'visible' ? result.rect : null; }
  async png(): Promise<Uint8Array> {
    this.cancelTransform();
    await this.loadedCurrent(); const generation = this.generation;
    const helpersVisible = this.helpers.visible; this.helpers.visible = false;
    try { this.renderer.render(this.scene, this.camera); const blob = await new Promise<Blob>((resolve, reject) => this.renderer.domElement.toBlob(blob => blob ? resolve(blob) : reject(new Error('PNG 编码失败')), 'image/png')); const bytes = new Uint8Array(await blob.arrayBuffer()); this.assertAvailable(); if (generation !== this.generation) throw new Error('导出期间场景已改变，请重试'); return bytes; }
    finally { this.helpers.visible = helpersVisible; this.requestRender(); }
  }
  async glb(report?: (value: MeshExportReport) => void): Promise<Uint8Array> {
    this.cancelTransform();
    // A newer build can supersede an asset load while export is waiting.
    // Freeze geometry and helper roles from the same completed document.
    await this.loadedCurrent();
    if (!this.resources || !this.renderedDocument || this.document !== this.renderedDocument) throw new Error('场景未完成加载，无法导出 GLB');
    const resources = this.resources, document = this.renderedDocument, generation = this.generation;
    // The clone shares material textures and imported geometry. Retain their
    // owners while the exporter awaits image encoding, even after close/switch.
    this.exportLeases.set(resources, (this.exportLeases.get(resources) ?? 0) + 1);
    try {
      const result = await exportGlb(document, resources.root);
      this.assertAvailable(); if (generation !== this.generation || this.document !== document) throw new Error('导出期间场景已改变，请重试');
      report?.(result.report); return result.bytes;
    } finally {
      const remaining = this.exportLeases.get(resources)! - 1;
      if (remaining) this.exportLeases.set(resources, remaining);
      else {this.exportLeases.delete(resources); if (this.retiredResources.delete(resources)) releaseSceneResources(resources);}
    }
  }
  async glbWithReport(): Promise<{ bytes: Uint8Array; report: MeshExportReport }> {
    let report: MeshExportReport | undefined;
    const bytes = await this.glb(value => { report = value; });
    if (!report) throw new Error('GLB 导出未生成几何检查报告');
    return { bytes, report };
  }
  private assertAvailable(): void {if (this.disposed || this.lost) throw new Error('WebGL 视口已关闭或上下文不可用');}
  private async loadedCurrent(): Promise<void> {
    for (;;) {const task = this.loaded; await task; this.assertAvailable(); if (task === this.loaded) return;}
  }
  private retireResources(resources: Resources): void {
    if (this.exportLeases.has(resources)) this.retiredResources.add(resources);
    else releaseSceneResources(resources);
  }
  async ready(): Promise<void> {
    await this.loadedCurrent();
    if (this.headlessGlb) { this.assertAvailable(); return; }
    await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
    this.assertAvailable(); await this.loadedCurrent(); this.renderViewport();
  }
  /** Capture before disposal; no GL queries or context restoration are performed. */
  exportState(): { disposed: boolean; contextLost: boolean; canvasConnected: boolean } {
    return { disposed: this.disposed, contextLost: this.lost, canvasConnected: this.headlessGlb ? false : this.renderer.domElement.isConnected };
  }
  diagnostics(): Record<string, unknown> { return { renderer: this.renderer.getContext().getParameter(this.renderer.getContext().RENDERER), width: this.cachedWidth, height: this.cachedHeight, dpr: this.renderer.getPixelRatio(), triangles: this.renderer.info.render.triangles, calls: this.renderer.info.render.calls, geometries: this.renderer.info.memory.geometries, textures: this.renderer.info.memory.textures, presentation: this.presentation, lightingMode: this.lightingMode }; }
  dispose(): void {
    if (this.disposed) return;
    this.cancelTransform();
    this.disposed = true; this.generation++; if (this.frame) cancelAnimationFrame(this.frame); this.resizeObserver.disconnect(); this.orbit.dispose(); this.controls.dispose();
    for (const helper of this.selectionHelpers) helper.dispose(); this.grid.dispose(); if (this.resources) {this.retireResources(this.resources); this.resources = undefined;}
    this.scene.environment = null; this.studioEnvironment?.dispose(); this.studioEnvironment = undefined;
    this.inspection?.dispose(); this.picking = null;
    if (!this.headlessGlb) {
      this.renderer.domElement.removeEventListener('pointerdown', this.onPointerDown); this.renderer.domElement.removeEventListener('pointermove', this.onPointerMove); this.renderer.domElement.removeEventListener('pointerup', this.onPointerUp); this.renderer.domElement.removeEventListener('webglcontextlost', this.onContextLost); this.renderer.domElement.removeEventListener('webglcontextrestored', this.onContextRestored);
      this.renderer.domElement.removeEventListener('pointercancel', this.onCancelTransform); window.removeEventListener('blur', this.onCancelTransform);
      window.removeEventListener('resize', this.invalidateCachedRect); window.removeEventListener('scroll', this.invalidateCachedRect, true);
      this.renderer.dispose();
      // Canvas repeatedly mounts editors; release contexts without waiting for GC.
      this.renderer.forceContextLoss(); this.renderer.domElement.remove(); this.snapHint.remove(); this.snapMark.remove();
    }
    this.drawListeners.clear();
  }
}
