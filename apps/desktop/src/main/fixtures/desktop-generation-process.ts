import { appendFileSync } from "node:fs";
import { join } from "node:path";
import { LocalSessionStore } from "../local-session-store.js";
import { DesktopModelService } from "../desktop-model-service.js";
import { ModelSettingsStore } from "../model-settings.js";
import { DesktopGenerationController } from "../desktop-generation-controller.js";

const [directory, mode] = process.argv.slice(2);
if (!directory || !mode) throw new Error("Missing controlled process arguments");
const sessions = new LocalSessionStore(join(directory, "canvas.sqlite3"));
sessions.setActiveAccount("owner");
const settings = new ModelSettingsStore(join(directory, "settings"), { isAvailable: () => true, encrypt: text => Buffer.from(text), decrypt: bytes => bytes.toString("utf8") });
if (mode !== "reopen") settings.save({ protocol: "openai-responses", baseUrl: "https://fixture.invalid/v1", model: "controlled", timeoutMs: 5000 });
else settings.setAccountSource(true);
const service = new DesktopModelService(settings, async () => {
  appendFileSync(join(directory, "provider-calls.txt"), "called\n");
  if (mode === "interrupt") {
    process.send?.({ event: "provider-started" });
    await new Promise<void>(() => { setInterval(() => undefined, 1000); });
  }
  return Response.json({ output: [{ content: [{ type: "output_text", text: JSON.stringify({
    name: "Original result", diagramType: "architecture", nodeOrderKeys: ["client", "server", "storage"],
    nodes: [{ key: "client", type: "service", label: "Client", x: 40, y: 40, width: 180, height: 90 }, { key: "server", type: "service", label: "Server", x: 300, y: 40, width: 180, height: 90 }, { key: "storage", type: "service", label: "Storage", x: 560, y: 40, width: 180, height: 90 }],
    edgeOrderKeys: ["request", "save"], edges: [{ key: "request", sourceNodeKey: "client", targetNodeKey: "server", kind: "association", label: "Request" }, { key: "save", sourceNodeKey: "server", targetNodeKey: "storage", kind: "association", label: "Save" }],
  }) }] }] });
});
const controller = new DesktopGenerationController(sessions, service, () => "owner");
try {
  if (mode !== "reopen") await controller.prepare({ submissionId: "submission", generation: { sessionId: "session", prototypeId: "prototype", intent: "Create the original architecture", artifactKind: "diagram" } });
  const outcome = await controller.resume({ sessionId: "session", submissionId: "submission" });
  process.send?.({ event: "result", pid: process.pid, outcome });
} finally { sessions.close(); process.disconnect?.(); }
