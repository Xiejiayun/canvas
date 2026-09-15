export type HtmlAppFrameState = { status: "loading" | "ready" } | { status: "error"; message: string };

/** Opaque frames have origin "null"; bind their messages to the exact window and render channel. */
export function htmlAppFrameState(event: Pick<MessageEvent, "source" | "data">, frameWindow: Window | null, channel: string): HtmlAppFrameState | undefined {
  if (frameWindow === null || event.source !== frameWindow || !event.data || typeof event.data !== "object") return;
  const message = event.data as Record<string, unknown>;
  if (message["type"] !== "canvas-html-frame-state" || message["channel"] !== channel) return;
  if (message["status"] === "ready" || message["status"] === "loading") return { status: message["status"] };
  if (message["status"] === "error" && typeof message["message"] === "string" && message["message"].trim()) return { status: "error", message: message["message"].slice(0, 1000) };
}
