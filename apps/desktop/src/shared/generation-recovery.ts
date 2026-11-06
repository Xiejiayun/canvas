export interface DesktopGenerationScope { sessionId: string; projectId: string; actorId: string }
export interface DesktopGenerationPresentation {
  surface: "home" | "canvas";
  request: Record<string, unknown>;
}
export interface DesktopGenerationRequest {
  id: string;
  scope: DesktopGenerationScope;
  /** Main-process validated input and non-secret model binding. */
  input: Record<string, unknown>;
}
export type DesktopGenerationState = "prepared" | "started" | "completed";
export interface DesktopGenerationRecord extends DesktopGenerationRequest {
  schemaVersion: 1;
  createdAt: string;
  updatedAt: string;
  state: DesktopGenerationState;
  result?: Record<string, unknown>;
  /** Result was committed to the original local Canvas, not necessarily accepted by its user. */
  delivery?: { committedAt: string; localRevision: number };
}
export type DesktopRecoveryOutcome =
  | { status: "completed"; result: Record<string, unknown>; replayed: boolean }
  | { status: "unconfirmed"; message: string };
