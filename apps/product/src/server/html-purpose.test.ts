import { expect, it } from "vitest";
import { createProductServer } from "./app";
import { htmlDesignBriefFixture, isHtmlDesignRequest } from "../../../../packages/product-runtime/test/fixtures/html-design.js";
import { htmlInspectorFixture } from "../../../../packages/product-runtime/test/fixtures/html-inspector.js";

const connection = { protocol: "openai-responses", baseUrl: "http://127.0.0.1:9000/v1", model: "test", timeoutMs: 30_000 };
const body = { connection, intent: "Build an interactive reading prototype", prototypeId: "reviewed", artifactKind: "web", purpose: "prototype" };

it("wires local HTTP generation to the configured inspector and retains explicit purpose", async () => {
  const inspections: number[] = [];
  const requests: Record<string, unknown>[] = [];
  const fixtureInspector = htmlInspectorFixture(input => inspections.push(input.viewport.width));
  const htmlAppInspector = { inspect: async (input: Parameters<typeof fixtureInspector.inspect>[0]) => ({ ...await fixtureInspector.inspect(input), interactiveControls: 0 }) };
  const server = await createProductServer({ serveStatic: false, htmlAppInspector, modelFetch: async (_url, init) => {
    const request = JSON.parse(String(init?.body)); requests.push(request);
    const content = isHtmlDesignRequest(request) ? htmlDesignBriefFixture() : request.text.format.name === "canvas_html_visual_review" ? { approved: true, feedback: "The reading content is legible and complete.", probes: [] }
      : { name: "Reading", preset: "web", defaultViewport: { width: 1280, height: 800 }, entrypoint: "index.html", files: [{ path: "index.html", content: '<!doctype html><html><body><h1>Reading room</h1><p>Your saved stories</p></body></html>' }] };
    return Response.json({ output: [{ content: [{ type: "output_text", text: JSON.stringify(content) }] }] });
  } });
  try {
    const response = await server.inject({ method: "POST", url: "/api/local/prototype-generation", payload: body });
    expect(response.statusCode, response.body).toBe(200);
    expect(response.json().document.purpose).toBe("prototype");
    expect(inspections).toEqual([1280, 390]);
    expect(requests).toHaveLength(3);
    const invalid = await server.inject({ method: "POST", url: "/api/local/prototype-generation", payload: { ...body, purpose: "auto" } });
    expect(invalid.statusCode).toBe(400);
    expect(requests).toHaveLength(3);
  } finally { await server.close(); }
});

it("reports unavailable visual review honestly before calling a model on the local route", async () => {
  let called = false;
  const server = await createProductServer({ serveStatic: false, modelFetch: async () => { called = true; throw new Error("Unexpected model call"); } });
  try {
    const response = await server.inject({ method: "POST", url: "/api/local/prototype-generation", payload: body });
    expect(response.statusCode).toBe(502);
    expect(response.json().error.code).toBe("generation_visual_review_unavailable");
    expect(called).toBe(false);
  } finally { await server.close(); }
});
