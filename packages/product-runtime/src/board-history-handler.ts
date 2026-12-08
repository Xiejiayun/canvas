import { ArtifactCompatibilityError } from "@societas/editable-artifact-contracts";
import { BoardHistoryError, PlacementMutationError, parseBoardHistoryMutation, type BoardHistoryAction, type BoardHistoryMutation, type BoardHistoryMutationResult, type BoardHistoryPage, type PlacementMutationContext } from "@societas/persistence-postgres";
import { canvasBoardScope } from "./canvas-handler.js";

export interface BoardHistoryPort {
  list?(context: PlacementMutationContext, beforeSequence?: number): Promise<BoardHistoryPage>;
  mutate(action: BoardHistoryAction, mutation: BoardHistoryMutation, context: PlacementMutationContext): Promise<BoardHistoryMutationResult>;
}
const rejection = (statusCode: number, code: string, message: string) => ({ statusCode, body: { rejection: { code, message } } });
export function isBoardHistoryRequest(raw: unknown): boolean {
  return typeof raw === "object" && raw !== null && "path" in raw && typeof raw.path === "string" && /^\/api\/projects\/[^/]+\/board-history(?:\/(?:undo|redo))?(?:\?|$)/u.test(raw.path);
}
/** Only explicit transaction identities enter this boundary; operations come from accepted history. */
export function createBoardHistoryHandler(port: BoardHistoryPort, context: Omit<PlacementMutationContext, "artifactCapabilities">) {
  return async (raw: unknown) => {
    if (!isBoardHistoryRequest(raw)) return rejection(404, "route_not_found", "Board history route was not found.");
    const request = raw as Record<string, unknown>;
    let url: URL;
    try { url = new URL(request["path"] as string, "http://canvas.invalid"); }
    catch { return rejection(400, "invalid_request", "Invalid Board history URL."); }
    const match = /^\/api\/projects\/([^/]+)\/board-history(?:\/([^/]+))?$/u.exec(url.pathname);
    if (match === null) return rejection(404, "route_not_found", "Board history route was not found.");
    let projectId: string;
    try { projectId = decodeURIComponent(match[1]!); }
    catch { return rejection(400, "invalid_request", "Invalid Board history URL."); }
    if (projectId !== context.projectId) return rejection(404, "resource_not_found", "Project was not found.");
    const listing = match[2] === undefined;
    const action = match[2] ?? "";
    if (!listing && action !== "undo" && action !== "redo") return rejection(404, "route_not_found", "Board history route was not found.");
    if (request["method"] !== (listing ? "GET" : "POST")) return rejection(405, "method_not_allowed", "History uses GET for listing and POST for mutations.");
    const scope = canvasBoardScope(raw, context.boardId);
    if (scope === undefined || !scope.explicit || scope.boardId !== context.boardId || [...url.searchParams.keys()].some(key => key !== "boardId" && !(listing && key === "beforeSequence"))) return rejection(400, "explicit_board_required", "Board history requires one explicit boardId query parameter.");
    try {
      const trusted = { ...context, ...(Object.hasOwn(request, "artifactCapabilities") ? { artifactCapabilities: request["artifactCapabilities"] } : {}) };
      if (listing) {
        if (request["body"] !== undefined) return rejection(400, "invalid_request", "History listing cannot contain a body.");
        const cursors = url.searchParams.getAll("beforeSequence");
        if (cursors.length > 1 || (cursors.length === 1 && (!/^[1-9]\d*$/u.test(cursors[0]!) || !Number.isSafeInteger(Number(cursors[0]))))) return rejection(400, "invalid_history_cursor", "Invalid history cursor.");
        if (port.list === undefined) return rejection(503, "history_unavailable", "History listing is unavailable.");
        return { statusCode: 200, body: await port.list(trusted, cursors.length ? Number(cursors[0]) : undefined), headers: { "cache-control": "no-store" } };
      }
      const mutation = parseBoardHistoryMutation(request["body"]);
      return { statusCode: 200, body: await port.mutate(action as BoardHistoryAction, mutation, trusted), headers: { "cache-control": "no-store" } };
    } catch (error) {
      if (error instanceof BoardHistoryError || error instanceof PlacementMutationError || error instanceof ArtifactCompatibilityError) return rejection(error.statusCode, error.code, error.message);
      throw error;
    }
  };
}
