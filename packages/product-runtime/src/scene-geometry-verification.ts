import { analyzeInterference, isNodeVisible, type SavedView, type SceneDocument, type Vec3 } from "@societas/scene-core";
import { GenerationFailure, generationErrorMetadata } from "./generation-failure.js";
import type { NativeGenerationResourceReader } from "./native-generation-review.js";
import { meters, requestedTolerance, type SceneModelingPlan } from "./scene-modeling-plan.js";
import { createProductMeasurement } from "./scene-product-support.js";

const axes: Vec3[] = [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
const dot = (left: Vec3, right: Vec3) => left[0] * right[0] + left[1] * right[1] + left[2] * right[2];
const mm = (distance: number) => `${Number((distance * 1_000).toFixed(5))} mm`;
type Measurement = ReturnType<typeof createProductMeasurement>;
type Extent = { min: number; max: number };
type Body = { id: string; members: string[]; world: Extent[]; box: boolean };
export interface SceneVerification { defects: string[]; label: string; sideView?: SavedView }

function orientedAxes(matrix: readonly number[]): Vec3[] | undefined {
  const basis = [0, 4, 8].map(offset => {
    const vector = matrix.slice(offset, offset + 3) as Vec3;
    const length = Math.hypot(...vector);
    return vector.map(value => value / length) as Vec3;
  });
  return basis.some((vector, index) => !vector.every(Number.isFinite) || basis.slice(index + 1).some(other => Math.abs(dot(vector, other)) > 1e-8)) ? undefined : basis;
}

async function extent(measurement: Measurement, members: string[], axis: Vec3): Promise<Extent> {
  const min = await measurement.support(members, axis);
  const max = -await measurement.support(members, axis.map(value => -value) as Vec3);
  return { min, max };
}

function combined(values: Extent[]): Extent {
  return { min: Math.min(...values.map(value => value.min)), max: Math.max(...values.map(value => value.max)) };
}

function supplementaryView(document: SceneDocument, bounds: Extent[]): SavedView {
  const target = bounds.map(({ min, max }) => (min + max) / 2) as Vec3;
  const radius = Math.hypot(...bounds.map(({ min, max }) => max - min)) / 2;
  const primary = document.scene.views.default;
  const direction = primary?.projection === "perspective" ? primary.position.map((value, index) => value - primary.target[index]!) as Vec3
    : primary?.orientation === "right" ? axes[0]! : axes[2]!;
  const side: Vec3 = Math.abs(direction[0]) < Math.abs(direction[2]) ? [1, 0, 0] : [0, 0, 1];
  const distance = Math.max(radius, 0.001) * 1.15 / Math.sin(18 * Math.PI / 180);
  return { name: "辅助轮廓检查", projection: "perspective", target, fovDegrees: 36,
    position: target.map((value, axis) => value + side[axis]! * distance) as Vec3 };
}

function boxPair(first: Body, second: Body) {
  const overlap = first.world.map((value, index) => Math.min(value.max, second.world[index]!.max) - Math.max(value.min, second.world[index]!.min));
  const distance = Math.hypot(...overlap.map(value => Math.min(0, value)));
  const roundoff = 32 * Number.EPSILON * Math.max(1, ...first.world.concat(second.world).flatMap(value => [Math.abs(value.min), Math.abs(value.max)]));
  return { status: Math.min(...overlap) > roundoff ? "penetrating" : distance > roundoff ? "separated" : "touching", distance };
}

async function checkRelations(document: SceneDocument, relations: SceneModelingPlan["relations"], byName: Map<string, Body[]>, defects: string[], signal?: AbortSignal) {
  const selected = new Set(relations.flatMap(item => [item.from, item.to]));
  const bodies = [...selected].flatMap(name => byName.get(name)!);
  if (!bodies.length) return;
  const analysis = bodies.every(body => body.box) ? undefined : await analyzeInterference(document, { nodeIds: bodies.map(body => body.id) }, { shouldStop: () => signal?.aborted ?? false });
  signal?.throwIfAborted();
  const pair = (first: Body, second: Body) => first.box && second.box ? boxPair(first, second)
    : analysis?.pairs.find(item => (item.aId === first.id && item.bId === second.id) || (item.aId === second.id && item.bId === first.id));
  for (const name of selected) {
    const group = byName.get(name)!;
    if (group.some((first, index) => group.slice(index + 1).some(second => pair(first, second)?.status === "penetrating"))) defects.push(`${name} 的重复部件相互穿透`);
  }
  for (const relation of relations) {
    const label = `${relation.from} → ${relation.to}`;
    for (const from of byName.get(relation.from)!) {
      const pairs = byName.get(relation.to)!.filter(to => to !== from).map(to => pair(from, to));
      if (!pairs.length || pairs.some(item => !item || item.status === "unknown" || item.distance === null)) {
        defects.push(`${label} 的间隙无法确认，请使用可测的独立封闭实体`); break;
      }
      if (pairs.some(item => item!.status === "penetrating")) { defects.push(`${label} 发生穿模`); break; }
      if (relation.kind === "touch" && !pairs.some(item => item!.status === "touching")) { defects.push(`${label} 未接触`); break; }
      if (relation.kind === "clearance" && pairs.some(item => item!.distance! + 1e-12 < relation.gapMm / 1_000)) {
        defects.push(`${label} 最小间隙不足 ${relation.gapMm} mm`); break;
      }
    }
  }
}

export async function verifySceneGeometry(document: SceneDocument, plan: SceneModelingPlan, options: {
  intent: string; clarification?: string; structureOnly: boolean; readResource: NativeGenerationResourceReader; signal?: AbortSignal; local: boolean;
}): Promise<SceneVerification> {
  options.signal?.throwIfAborted();
  const tolerance = requestedTolerance(options.intent, options.clarification);
  const { nodes, materials } = document.scene;
  const parts = plan.parts.filter(part => !options.structureOnly || part.phase === "structure");
  const byName = new Map(parts.map(part => [part.name, [] as Body[]]));
  const measurement = createProductMeasurement(document, async asset => {
    if (!asset.blob) throw new GenerationFailure("generation_native_resource_unavailable", { provider: "openai-compatible", stage: "artifact_validation", operation: "native_geometry_read", errorCategory: "missing_artifact" });
    try { return (await options.readResource(asset.blob)).bytes; }
    catch (error) {
      options.signal?.throwIfAborted();
      throw error instanceof GenerationFailure ? error : new GenerationFailure("generation_native_resource_unavailable", {
        provider: "openai-compatible",
        stage: "artifact_validation",
        operation: "native_geometry_read",
        ...generationErrorMetadata(error),
      });
    }
  });
  const defects: string[] = [];
  const failed = () => ({ defects: defects.slice(0, 16), label: `几何不符：${defects.join("；").slice(0, 800)}` });
  const visible = Object.entries(nodes).filter(([id]) => isNodeVisible(document, id));
  for (const [id, node] of visible) {
    if (node.kind === "group" || node.kind === "light" || node.kind === "asset-node") continue;
    if (node.kind === "primitive" && node.name === "产品展示地面" && node.geometry.type === "box" && materials[node.materialId]?.name === "中性哑光展示地面") continue;
    const name = options.local ? parts[0]!.name : node.name;
    const targets = byName.get(name);
    if (!targets) { defects.push(`未计划的实体 ${node.name}`); continue; }
    if (node.kind === "primitive" && node.geometry.type === "plane") { defects.push(`${node.name} 仅为平面`); continue; }
    const method = parts.find(part => part.name === name)!.method;
    const actual = node.kind === "parametric-box" ? "primitive" : node.kind === "asset-instance" ? "quality-object" : node.kind === "component-instance" ? "component" : node.kind;
    if (method !== actual) defects.push(`${node.name} 应用 ${method}，实际为 ${actual}`);
    if (options.local && (node.kind !== "primitive" || node.geometry.type !== "box")) defects.push("需要单一可编辑箱体");
    const members = node.kind === "asset-instance" ? visible.filter(([, child]) => child.kind === "asset-node" && child.instanceId === id).map(([childId]) => childId) : [id];
    if (!members.length) { defects.push(`${node.name} 没有可见网格`); continue; }
    const basis = orientedAxes(measurement.world(id));
    const box = (node.kind === "parametric-box" || (node.kind === "primitive" && node.geometry.type === "box"))
      && Boolean(basis?.every(axis => axis.filter(value => Math.abs(value) > 1e-12).length === 1));
    targets.push({ id, members, world: [], box });
  }
  for (const part of parts) {
    const actual = byName.get(part.name)!.length;
    if (actual !== part.count) defects.push(`${part.name} 应有 ${part.count} 个，实有 ${actual} 个`);
  }
  if (defects.length) return failed();
  const bodies = [...byName.values()].flat();
  for (const body of bodies) {
    options.signal?.throwIfAborted();
    for (const axis of axes) body.world.push(await extent(measurement, body.members, axis));
    if (body.world.some(({ min, max }) => max <= min)) defects.push(`${nodes[body.id]!.name} 没有实体体积`);
  }
  const world = axes.map((_, index) => combined(bodies.map(body => body.world[index]!)));
  const measurements: string[] = [];
  for (const dimension of plan.dimensions) {
    options.signal?.throwIfAborted();
    if (options.structureOnly && (!byName.has(dimension.part) || (dimension.frame && dimension.frame !== "local" && !byName.has(dimension.frame)))) continue;
    const index = "xyz".indexOf(dimension.axis);
    const target = meters(dimension.value, dimension.unit);
    const allowed = tolerance ?? Math.min(0.0005, target * 0.001);
    const selected = dimension.part ? byName.get(dimension.part)! : [undefined];
    for (const body of selected) {
      const frame = dimension.frame === "local" ? body : byName.get(dimension.frame)?.[0];
      let actual = (body?.world ?? world)[index]!;
      if (frame) {
        const direction = orientedAxes(measurement.world(frame.id))?.[index];
        if (!direction) { defects.push(`${dimension.part || "整体"} 的局部坐标含剪切，无法可靠测量`); break; }
        actual = await extent(measurement, body?.members ?? bodies.flatMap(item => item.members), direction);
      }
      const measured = actual.max - actual.min;
      const label = `${dimension.part || "整体"} ${dimension.axis.toUpperCase()}`;
      if (!Number.isFinite(measured) || Math.abs(measured - target) > allowed + 1e-12) {
        defects.push(`${label} 应为 ${mm(target)} ± ${mm(allowed)}，实测 ${mm(measured)}`); break;
      }
      if (!dimension.part || bodies.length === 1) measurements.push(`${dimension.axis.toUpperCase()} ${mm(measured)}`);
    }
  }
  if (defects.length) return failed();
  const relations = plan.relations.filter(item => byName.has(item.from) && byName.has(item.to));
  await checkRelations(document, relations, byName, defects, options.signal);
  if (defects.length) return failed();
  return { defects, label: `几何复测：${measurements.join("，").slice(0, 400)}；${bodies.length} 个部件，${relations.length} 项关系符合计划`,
    ...(options.structureOnly || options.local ? {} : { sideView: supplementaryView(document, world) }) };
}
