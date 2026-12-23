import type { Page } from "playwright";

type ScriptKind = "workspace" | "other";
type Observation = { script: ScriptKind; status: number } | { script: ScriptKind; failure: string } | { workspaceError: string };
export type CanvasSessionLoads = Array<Observation & { at: string }>;

export function createCanvasSessionDiagnostics(origin: string) {
  const events: CanvasSessionLoads = [];
  const scripts = new Map<string, ScriptKind>();
  let mainFrame: string | undefined;
  let mainContext: number | undefined;
  const record = (details: Observation) => events.push({ at: new Date().toISOString(), ...details });

  function onPageEvent(method: string, params: unknown) {
    if (method === "Page.frameNavigated") {
      const { frame } = params as { frame: { id: string; parentId?: string } };
      if (!frame.parentId) {
        mainFrame = frame.id;
        mainContext = undefined;
      }
    } else if (method === "Runtime.executionContextCreated") {
      const { context } = params as { context: { id: number; origin: string; auxData?: { frameId: string; isDefault: boolean } } };
      if (mainFrame && context.origin === origin && context.auxData?.isDefault && context.auxData.frameId === mainFrame) mainContext = context.id;
    } else if (method === "Runtime.consoleAPICalled") {
      const { type, executionContextId, args } = params as { type: string; executionContextId: number; args: Array<{ value?: unknown; className?: string }> };
      if (type !== "error" || executionContextId !== mainContext || args[0]?.value !== "Canvas could not load 工作台.") return;
      const name = args[1]?.className ?? "";
      record({ workspaceError: ["TypeError", "SyntaxError", "ReferenceError", "RangeError", "Error", "DOMException"].includes(name) ? name : "unknown" });
    } else if (method === "Network.requestWillBeSent") {
      const { requestId, type, frameId, request } = params as { requestId: string; type?: string; frameId?: string; request: { url: string } };
      scripts.delete(requestId);
      if (type !== "Script" || !mainFrame || frameId !== mainFrame) return;
      const url = URL.parse(request.url);
      if (url?.origin === origin) scripts.set(requestId, url.pathname === "/src/client/WorkspaceShell.tsx" ? "workspace" : "other");
    } else if (method === "Network.responseReceived") {
      const { requestId, response } = params as { requestId: string; response: { status: number } };
      const script = scripts.get(requestId);
      if (!script) return;
      if (script === "workspace" || response.status >= 400) record({ script, status: response.status });
      if (response.status >= 400) scripts.delete(requestId);
    } else if (method === "Network.loadingFailed" || method === "Network.loadingFinished") {
      const { requestId, errorText } = params as { requestId: string; errorText?: string };
      const script = scripts.get(requestId);
      scripts.delete(requestId);
      if (script && method === "Network.loadingFailed") record({ script, failure: errorText?.match(/^net::ERR_[A-Z0-9_]+$/u)?.[0] ?? "unknown" });
    }
  }

  return { events, onPageEvent };
}

export async function observeCanvasSessionLoads(page: Page, origin: string): Promise<CanvasSessionLoads> {
  const { events, onPageEvent } = createCanvasSessionDiagnostics(origin);
  const session = await page.context().newCDPSession(page);
  session.on("event", ({ method, params }) => onPageEvent(method, params));
  await Promise.all([session.send("Page.enable"), session.send("Runtime.enable"), session.send("Network.enable")]);
  return events;
}
