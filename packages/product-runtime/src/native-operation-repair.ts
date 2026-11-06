export const MAX_REJECTED_OPERATIONS_LENGTH = 128_000;
export const NATIVE_OPERATION_REPAIR_INSTRUCTIONS = 'Operation replacement mode is required for this retained array. Encode an object in operationsJson, for example {"replaceRejectedOperations":[{"index":0,"operations":[{"type":"setEnvironment","patch":{"exposure":1}}]}]}. Supply the complete corrected domain operations for each replaced slot. Each index is zero-based in the ORIGINAL rejected array; list distinct indices in increasing order. Replace only operations needed to fix the reported defects, keeping their unaffected fields. The host retains all unlisted operations exactly. An empty operations array removes that one rejected operation; multiple replacements can split an over-budget object. Do not resend or reorganize the whole array. Preserve valid objects, aliases, part keys, facts and bindings. The reconstructed batch must contain 1–128 operations and still passes every authorization, resource and document check.';

export interface NativeOperationRepairSource { operationsJson: string; operations: unknown[] }
export function nativeOperationRepairSource(operationsJson: string): NativeOperationRepairSource | undefined {
  if (operationsJson.length > MAX_REJECTED_OPERATIONS_LENGTH) return undefined;
  let operations: unknown;
  try { operations = JSON.parse(operationsJson); } catch { return undefined; }
  return Array.isArray(operations) && operations.length > 0 && operations.length <= 128 ? { operationsJson, operations } : undefined;
}

/** Index-only replacement, never executable code, object paths or a document patch. */
export function replaceRejectedNativeOperations(source: NativeOperationRepairSource, raw: unknown): { operations: unknown[]; operationsJson: string } {
  const invalid = (): never => { throw new TypeError(NATIVE_OPERATION_REPAIR_INSTRUCTIONS); };
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw) || Object.keys(raw).join(',') !== 'replaceRejectedOperations') return invalid();
  const replacements = (raw as Record<string, unknown>)['replaceRejectedOperations'];
  if (!Array.isArray(replacements) || replacements.length < 1 || replacements.length > source.operations.length) return invalid();
  const operations: unknown[] = []; let cursor = 0;
  for (const replacement of replacements) {
    if (typeof replacement !== 'object' || replacement === null || Array.isArray(replacement) || Object.keys(replacement).sort().join(',') !== 'index,operations') return invalid();
    const { index, operations: entries } = replacement as { index: unknown; operations: unknown };
    if (typeof index !== 'number' || !Number.isSafeInteger(index) || index < cursor || index >= source.operations.length || !Array.isArray(entries) || entries.length > 128) return invalid();
    operations.push(...source.operations.slice(cursor, index), ...entries); cursor = index + 1;
    if (operations.length > 128) return invalid();
  }
  operations.push(...source.operations.slice(cursor));
  if (operations.length < 1 || operations.length > 128) return invalid();
  const operationsJson = JSON.stringify(operations);
  if (operationsJson.length > 1024 * 1024) return invalid();
  return { operations, operationsJson };
}
