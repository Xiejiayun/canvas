import { expect, it } from "vitest";
import { createProductServer } from "./app";
import { htmlDesignBriefFixture, isHtmlDesignRequest } from "../../../../packages/product-runtime/test/fixtures/html-design.js";
import { htmlInspectorFixture } from "../../../../packages/product-runtime/test/fixtures/html-inspector.js";
import { htmlAppResponse } from "../../../../packages/product-runtime/test/fixtures/html-app.js";

const connection = { protocol: "openai-responses", baseUrl: "http://127.0.0.1:9000/v1", model: "test", timeoutMs: 30_000 };
const body = { connection, intent: "Build an interactive reading prototype", prototypeId: "reviewed", artifactKind: "web", purpose: "prototype" };

it("wires local HTTP generation to the configured inspector and retains explicit purpose", async () => {
  const inspections: number[] = [];
  const inspectedProbes: unknown[] = [];
  const requests: Record<string, unknown>[] = [];
  const htmlAppInspector = htmlInspectorFixture(input => { inspections.push(input.viewport.width); if (input.probes !== undefined) inspectedProbes.push(input.probes); });
  let reviews = 0;
  const server = await createProductServer({ serveStatic: false, htmlAppInspector, modelFetch: async (_url, init) => {
    const request = JSON.parse(String(init?.body)); requests.push(request);
    const content = isHtmlDesignRequest(request) ? htmlDesignBriefFixture({ primaryTask: "Open and read a saved story.", criticalStates: ["Saved story list", "The selected story is visible after opening it"] })
      : request.text.format.name === "canvas_html_visual_review" ? { approved: true, feedback: "The selected story opens and its reading content is legible.", probes: ++reviews === 1
        ? [{ entrypoint: "index.html", width: 390, type: "click", selector: "#open-story", value: null, key: null, expect: { selector: "#story", state: "visible", value: null } }] : [] }
      : { name: "Reading", preset: "web", defaultViewport: { width: 1280, height: 800 }, entrypoint: "index.html", files: [{ path: "index.html", content: '<!doctype html><html lang="en"><head><title>Reading room</title></head><body><h1>Reading room</h1><button id="open-story">Read saved story</button><article id="story" hidden><h2>Your saved story</h2><p>A story ready to read.</p></article><script>document.getElementById("open-story").addEventListener("click",()=>{document.getElementById("story").hidden=false;});</script></body></html>' }] };
    return Response.json({ output: [{ content: [{ type: "output_text", text: JSON.stringify(content) }] }] });
  } });
  try {
    const response = await server.inject({ method: "POST", url: "/api/local/prototype-generation", payload: body });
    expect(response.statusCode, response.body).toBe(200);
    expect(response.json().document.purpose).toBe("prototype");
    expect(inspections).toEqual([1280, 390, 390]);
    expect(inspectedProbes).toEqual([[{ type: "click", selector: "#open-story", expect: { selector: "#story", state: "visible" } }]]);
    expect(reviews).toBe(2);
    expect(requests).toHaveLength(4);
    const invalid = await server.inject({ method: "POST", url: "/api/local/prototype-generation", payload: { ...body, purpose: "auto" } });
    expect(invalid.statusCode).toBe(400);
    expect(requests).toHaveLength(4);
  } finally { await server.close(); }
}, 30_000);

it("creates a valid draft with its selected purpose and a review warning when the local inspector is unavailable", async () => {
  let calls = 0;
  const server = await createProductServer({ serveStatic: false, modelFetch: async (_url, init) => {
    calls++;
    const content = isHtmlDesignRequest(JSON.parse(String(init?.body))) ? htmlDesignBriefFixture() : htmlAppResponse();
    return Response.json({ output: [{ content: [{ type: "output_text", text: JSON.stringify(content) }] }] });
  } });
  try {
    const response = await server.inject({ method: "POST", url: "/api/local/prototype-generation", payload: body });
    expect(response.statusCode, response.body).toBe(200);
    expect(response.json().document.purpose).toBe("prototype");
    expect(response.json().progress.warnings).toEqual([expect.objectContaining({ code: "generation_visual_review_unavailable" })]);
    expect(response.json().progress.steps.find((step: { id: string }) => step.id === "review").status).toBe("skipped");
    expect(calls).toBe(2);
  } finally { await server.close(); }
}, 30_000);
