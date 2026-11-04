import { analyzeInterference, isNodeVisible, type InterferenceControl, type InterferencePair, type SpaceDocument } from '@societas/scene-core';

export interface ClearanceCandidates { nodeIds: string[]; constructionIds: string[]; hiddenIds: string[] }
export interface ClearanceResult extends ClearanceCandidates {
  zoneId: string; status: 'clear' | 'intrusion' | 'unknown'; pairs: InterferencePair[]; checkedCount: number; reason?: string;
}

/** Hidden referenced sources are construction geometry; hidden ordinary objects remain physical candidates. */
export function clearanceCandidates(document: SpaceDocument): ClearanceCandidates {
  const sources = new Set<string>(), zones = new Set(document.scene.clearanceZones);
  for (const node of Object.values(document.scene.nodes)) if (node.kind === 'boolean') for (const id of node.operands) sources.add(id);
  for (const definition of Object.values(document.scene.components)) for (const id of definition.nodeIds) sources.add(id);
  const result: ClearanceCandidates = { nodeIds: [], constructionIds: [], hiddenIds: [] };
  for (const [id, node] of Object.entries(document.scene.nodes)) {
    if (zones.has(id) || node.kind === 'group' || node.kind === 'light' || node.kind === 'asset-node') continue;
    const hidden = !isNodeVisible(document, id);
    if (hidden && sources.has(id)) { result.constructionIds.push(id); continue; }
    result.nodeIds.push(id);
    if (hidden) result.hiddenIds.push(id);
  }
  return result;
}

export async function analyzeClearanceZone(document: SpaceDocument, zoneId: string, control: InterferenceControl = {}): Promise<ClearanceResult> {
  if (!document.scene.clearanceZones.includes(zoneId)) throw new Error('请选择现有走道保护体');
  const candidates = clearanceCandidates(document);
  const base = { ...candidates, zoneId, pairs: [] as InterferencePair[], checkedCount: 0 };
  if (candidates.nodeIds.length > 15) return { ...base, status: 'unknown', reason: `共 ${candidates.nodeIds.length} 个物理候选，加上保护体超过 16 个实体上限；本次未执行检查，请拆分场景后重试。` };
  if (!candidates.nodeIds.length) return { ...base, status: 'clear', reason: '场景中没有其他物理实体。' };
  const report = await analyzeInterference(document, { nodeIds: [zoneId, ...candidates.nodeIds], clearance: 0 }, control);
  const pairs = report.pairs.filter(pair => pair.aId === zoneId || pair.bId === zoneId);
  const checkedCount = pairs.filter(pair => pair.status !== 'unknown').length;
  const status = pairs.some(pair => pair.status === 'penetrating') ? 'intrusion' : checkedCount === candidates.nodeIds.length ? 'clear' : 'unknown';
  return { ...base, pairs, checkedCount, status, ...(checkedCount < candidates.nodeIds.length ? { reason: '部分候选尚未判定，不能据此认定整个保护区域没有侵入。' } : {}) };
}
