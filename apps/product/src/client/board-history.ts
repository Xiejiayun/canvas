import { nextClientId } from "./client-id";
import { ProductApiError } from "./product-adapter";
import { NATIVE_ARTIFACT_HEADERS } from "./native-artifact-capabilities";

export interface BoardHistoryEntry {
  originalTransactionId: string;
  expectedTransactionId: string;
  nextAction: "undo" | "redo";
  lastActionSequence: number;
  acceptedAt: string;
  operationTypes: string[];
  available: boolean;
  unavailableReason?: string;
}
export interface BoardHistoryPage { boardId: string; boardRevision: number; entries: BoardHistoryEntry[]; nextBeforeSequence: number | null; nextUndo?: BoardHistoryEntry | null; nextRedo?: BoardHistoryEntry | null }
export interface BoardHistoryApi {
  list(beforeSequence?: number): Promise<BoardHistoryPage>;
  mutate(entry: BoardHistoryEntry): Promise<string>;
  completeMutation(mutationId: string): void;
}
function record(value: unknown): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw new Error("Canvas history returned invalid data.");
  return value as Record<string, unknown>;
}
function identity(value: unknown): string { if (typeof value !== "string" || value.trim() === "") throw new Error("Canvas history returned an invalid identity."); return value; }
function sequence(value: unknown): number { if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) throw new Error("Canvas history returned an invalid sequence."); return value; }
function entry(value: unknown): BoardHistoryEntry {
  const item = record(value);
  if ((item["nextAction"] !== "undo" && item["nextAction"] !== "redo") || typeof item["available"] !== "boolean" || !Array.isArray(item["operationTypes"])) throw new Error("Canvas history returned an invalid action.");
  return { originalTransactionId: identity(item["originalTransactionId"]), expectedTransactionId: identity(item["expectedTransactionId"]), nextAction: item["nextAction"], lastActionSequence: sequence(item["lastActionSequence"]), acceptedAt: identity(item["acceptedAt"]), operationTypes: item["operationTypes"].map(identity), available: item["available"], ...(item["unavailableReason"] === undefined ? {} : { unavailableReason: identity(item["unavailableReason"]) }) };
}

export function createBoardHistoryApi(projectId: string, boardId: string, fetcher: typeof fetch = fetch): BoardHistoryApi {
  const base = `/api/projects/${encodeURIComponent(projectId)}/board-history`;
  const attempts = new Map<string, { mutationId: string; completed: boolean }>();
  const request = async (path: string, init?: RequestInit) => {
    const response = await fetcher(path, { ...init, headers: { ...NATIVE_ARTIFACT_HEADERS, ...Object.fromEntries(new Headers(init?.headers).entries()) } }), body = record(await response.json());
    if (!response.ok) {
      const error = record(body["rejection"] ?? body["error"] ?? {});
      throw new ProductApiError(typeof error["message"] === "string" ? error["message"] : `Canvas history failed (${response.status}).`, response.status, typeof error["code"] === "string" ? error["code"] : "history_request_failed");
    }
    return body;
  };
  return {
    async list(beforeSequence) {
      const body = await request(`${base}?boardId=${encodeURIComponent(boardId)}${beforeSequence === undefined ? "" : `&beforeSequence=${beforeSequence}`}`);
      if (body["boardId"] !== boardId || !Array.isArray(body["entries"])) throw new Error("Canvas history belongs to another canvas.");
      return { boardId, boardRevision: sequence(body["boardRevision"]), entries: body["entries"].map(entry), nextBeforeSequence: body["nextBeforeSequence"] === null ? null : sequence(body["nextBeforeSequence"]), ...(body["nextUndo"] === undefined ? {} : { nextUndo: body["nextUndo"] === null ? null : entry(body["nextUndo"]) }), ...(body["nextRedo"] === undefined ? {} : { nextRedo: body["nextRedo"] === null ? null : entry(body["nextRedo"]) }) };
    },
    async mutate(selected) {
      if (!selected.available) throw new Error(selected.unavailableReason ?? "This change cannot be reversed in the current canvas.");
      const key = JSON.stringify([selected.originalTransactionId, selected.expectedTransactionId, selected.nextAction]);
      let attempt = attempts.get(key);
      if (attempt === undefined) { attempt = { mutationId: nextClientId(`board-${selected.nextAction}`), completed: false }; attempts.set(key, attempt); }
      if (attempt.completed) return attempt.mutationId;
      const body = await request(`${base}/${selected.nextAction}?boardId=${encodeURIComponent(boardId)}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ mutationId: attempt.mutationId, originalTransactionId: selected.originalTransactionId, expectedTransactionId: selected.expectedTransactionId }) });
      if (body["boardId"] !== boardId || body["originalTransactionId"] !== selected.originalTransactionId || body["action"] !== selected.nextAction || typeof body["replayed"] !== "boolean") throw new Error("Canvas history returned another change's result.");
      identity(record(body["transaction"])["transactionId"]);
      attempt.completed = true;
      return attempt.mutationId;
    },
    completeMutation(mutationId) { for (const [key, attempt] of attempts) if (attempt.mutationId === mutationId) attempts.delete(key); },
  };
}

const operationNames: Record<string, string> = { createElement: "Place", deleteElements: "Remove", updateElementFields: "Update placement", transformElements: "Move or resize", reparentElements: "Move into frame", reorderChildren: "Reorder", replaceArtifactRevision: "Change revision", setBoardContext: "Update project context", addElement: "Place", removeElement: "Remove", updateElement: "Update placement", restoreElements: "Restore placements", setArtifactRevision: "Change revision", add_element: "Place", remove_element: "Remove", update_element: "Update placement" };
export function boardHistoryLabel(entry: BoardHistoryEntry): string { return [...new Set(entry.operationTypes.map((type) => operationNames[type] ?? type.replace(/([a-z])([A-Z])/g, "$1 $2").replaceAll("_", " ")))].join(" · "); }
export function boardHistoryUnavailableMessage(entry: BoardHistoryEntry | undefined | null): string | undefined {
  if (entry === undefined || entry === null || entry.available) return undefined;
  if (entry.unavailableReason === "history_target_unavailable" || entry.unavailableReason === "history_base_unavailable") return "The saved state needed to reverse this change is unavailable.";
  return "This change conflicts with the current canvas. Refresh history to check again.";
}
