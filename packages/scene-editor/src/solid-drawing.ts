import * as THREE from 'three';
import type { MeshGeometry, ProfilePoint, Quaternion, Vec3 } from '@societas/scene-core';
import { gridDisplayStep } from './snapping.js';

export interface Workplane { origin: Vec3; rotation: Quaternion }
export type WorkplaneAxis = 'xz' | 'xy' | 'yz';

export function surfacePlane(point: THREE.Vector3, normal: THREE.Vector3): Workplane {
  const up = normal.clone().normalize();
  if (!up.lengthSq()) throw new Error('此面没有有效法线，请换一个位置');
  const right = (Math.abs(up.y) > 0.999 ? new THREE.Vector3(1, 0, 0).projectOnPlane(up) : new THREE.Vector3(0, 1, 0).cross(up)).normalize();
  const basis = new THREE.Matrix4().makeBasis(right, up, right.clone().cross(up));
  return { origin: point.toArray(), rotation: new THREE.Quaternion().setFromRotationMatrix(basis).normalize().toArray() };
}

export function axisPlane(axis: WorkplaneAxis): Workplane {
  const normal = new THREE.Vector3();
  normal[axis === 'xz' ? 'y' : axis === 'xy' ? 'z' : 'x'] = 1;
  return surfacePlane(new THREE.Vector3(), normal);
}

export function planePoint(ray: THREE.Ray, frame: Workplane, step: number | null): ProfilePoint | null {
  const rotation = new THREE.Quaternion(...frame.rotation), origin = new THREE.Vector3(...frame.origin);
  const normal = new THREE.Vector3(0, 1, 0).applyQuaternion(rotation);
  if (Math.abs(ray.direction.dot(normal)) < 1e-7) return null;
  const world = ray.intersectPlane(new THREE.Plane().setFromNormalAndCoplanarPoint(normal, origin), new THREE.Vector3());
  if (!world) return null;
  const local = world.sub(origin).applyQuaternion(rotation.invert());
  const snap = (value: number) => step === null ? value : Math.round(value / step) * step;
  return [snap(local.x), snap(-local.z)];
}

export function worldPoint(frame: Workplane, [horizontal, vertical]: ProfilePoint, normalOffset = 0): Vec3 {
  return new THREE.Vector3(horizontal, normalOffset, -vertical).applyQuaternion(new THREE.Quaternion(...frame.rotation)).add(new THREE.Vector3(...frame.origin)).toArray();
}

export function footprint(first: ProfilePoint, last: ProfilePoint, radial: boolean) {
  const width = Math.abs(last[0] - first[0]), depth = Math.abs(last[1] - first[1]);
  const center: ProfilePoint = radial ? first : [(first[0] + last[0]) / 2, (first[1] + last[1]) / 2];
  return { center, width, depth, radius: Math.hypot(width, depth) };
}

export function workplaneGrid(frame: Workplane, step: number) {
  const grid = new THREE.GridHelper(gridDisplayStep(step) * 40, 40, '#84a596', '#c1d4ca');
  grid.position.fromArray(frame.origin); grid.quaternion.fromArray(frame.rotation);
  grid.translateY(-Math.min(0.002, step / 20));
  return grid;
}

export function drawingTrace(frame: Workplane, start: ProfilePoint, mode: 'rectangle' | 'radius' | 'polygon', closeTo?: ProfilePoint) {
  const segments = 64;
  const positions = new THREE.Float32BufferAttribute(new Float32Array((segments + 2) * 3), 3).setUsage(THREE.DynamicDrawUsage);
  const geometry = new THREE.BufferGeometry().setAttribute('position', positions);
  const material = new THREE.LineBasicMaterial({ color: '#117b64', transparent: true, opacity: 0.84, depthTest: false });
  const line = new THREE.Line(geometry, material);
  line.position.fromArray(frame.origin); line.quaternion.fromArray(frame.rotation);
  line.frustumCulled = false; line.visible = false; line.renderOrder = 3;
  const update = (next: ProfilePoint | null) => {
    line.visible = !!next;
    if (!next) return;
    let count = 0;
    const add = (horizontal: number, vertical: number) => positions.setXYZ(count++, horizontal, 0, -vertical);
    add(...start);
    if (mode === 'rectangle') {
      add(next[0], start[1]); add(...next); add(start[0], next[1]); add(...start);
    } else if (mode === 'radius') {
      const horizontal = next[0] - start[0], vertical = next[1] - start[1];
      for (let index = 0; index <= segments; index++) {
        const angle = index * 2 * Math.PI / segments, cosine = Math.cos(angle), sine = Math.sin(angle);
        add(start[0] + horizontal * cosine - vertical * sine, start[1] + horizontal * sine + vertical * cosine);
      }
    } else { add(...next); if (closeTo) add(...closeTo); }
    geometry.setDrawRange(0, count); positions.needsUpdate = true;
  };
  return { line, update, dispose() { geometry.dispose(); material.dispose(); } };
}

export function solidPreview(mesh: MeshGeometry, color: string) {
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(mesh.positions, 3));
  geometry.setIndex(mesh.indices);
  const surface = new THREE.MeshStandardMaterial({ color, transparent: true, opacity: 0.72, flatShading: true, side: THREE.DoubleSide, depthWrite: false });
  const body = new THREE.Mesh(geometry, surface);
  const edges = new THREE.EdgesGeometry(geometry, 20), stroke = new THREE.LineBasicMaterial({ color: '#135948', transparent: true, opacity: 0.88 });
  body.add(new THREE.LineSegments(edges, stroke));
  return { body, dispose() { geometry.dispose(); surface.dispose(); edges.dispose(); stroke.dispose(); } };
}

export function drawingGuide(frame: Workplane, points: ProfilePoint[], closed: boolean) {
  const group = new THREE.Group();
  group.position.fromArray(frame.origin); group.quaternion.fromArray(frame.rotation);
  const vertices = points.map(([horizontal, vertical]) => new THREE.Vector3(horizontal, 0, -vertical));
  const geometry = new THREE.BufferGeometry().setFromPoints(vertices);
  const markers = new THREE.PointsMaterial({ color: '#117b64', size: 8, sizeAttenuation: false, depthTest: false, transparent: true });
  const stroke = new THREE.LineBasicMaterial({ color: '#117b64', depthTest: false, transparent: true });
  const anchors = new THREE.Points(geometry, markers); anchors.renderOrder = 4; group.add(anchors);
  if (points.length > 1) {
    const line = closed ? new THREE.LineLoop(geometry, stroke) : new THREE.Line(geometry, stroke);
    line.renderOrder = 3; group.add(line);
  }
  return { group, dispose() { geometry.dispose(); markers.dispose(); stroke.dispose(); } };
}
