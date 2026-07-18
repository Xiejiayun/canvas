import { describe, expect, it } from "vitest";

import { createHttpProductAdapter } from "./product-adapter";

const revision = {
  revisionId: "revision-1",
  revisionNumber: 1,
  status: "draft",
  document: {
    kind: "ui",
    prototypeId: "artifact-1",
    name: "Mobile wellness",
    preset: "mobile",
    defaultViewport: { width: 390, height: 844 },
    pageOrder: ["page-1"],
    pages: {
      "page-1": {
        id: "page-1",
        name: "Home",
        width: 390,
        height: 844,
        nodes: {
          heading: { id: "heading", type: "text", x: 24, y: 24, width: 320, height: 50, text: "Welcome", fontSize: 30 },
          root: { id: "root", type: "container", x: 0, y: 0, width: 390, height: 844, layout: "vertical", childIds: ["heading"], fill: "#f8fafc" },
        },
      },
    },
  },
};

function response(body: unknown, status = 200) {
  return { ok: status >= 200 && status < 300, status, json: async () => structuredClone(body) };
}

describe("HTTP product adapter", () => {
  it("maps the entry preset to a durable generation and decodes its Draft", async () => {
    const calls: Array<{ input: string; init?: RequestInit }> = [];
    const adapter = createHttpProductAdapter({
      fetch: async (input, init) => {
        calls.push({ input, init });
        return response({ drafts: [{ generationId: "generation-1", revision, placement: { transform: { x: 12, y: 34 }, width: 390, height: 844 } }] }, 201);
      },
      now: () => "2026-07-17T08:00:00.000Z",
    });

    const snapshot = await adapter.createWorkspace({ intent: "Mobile wellness", preset: "mobile", placeholderId: "create-1", anchor: { x: 12, y: 34 } });
    const sent = JSON.parse(String(calls[0]?.init?.body));

    expect(sent).toEqual({ idempotencyKey: "create-1", intent: "Mobile wellness", kind: "mobile", scope: "project", anchor: { x: 12, y: 34 } });
    expect(snapshot.prototypes[0]).toMatchObject({ id: "artifact-1", artifactRevisionId: "revision-1", generationId: "generation-1", kind: "mobile", status: "draft", x: 12, y: 34 });
    expect(snapshot.prototypes[0]?.kind === "mobile" ? snapshot.prototypes[0].pages[0]?.nodes[0]?.kind : undefined).toBe("container");
  });

  it("loads durable workspace placements and uses revision ids for Keep and discard", async () => {
    const calls: string[] = [];
    const adapter = createHttpProductAdapter({ fetch: async (input) => {
      calls.push(input);
      if (input.endsWith("/workspace")) return response({ prototypes: [{ transform: { x: 5, y: 6 }, width: 390, height: 844, revision }] });
      return response({ draft: { ...revision, status: "kept" } });
    } });

    const snapshot = await adapter.loadWorkspace();
    const prototype = snapshot.prototypes[0];
    if (prototype === undefined) throw new Error("Expected recovered prototype");
    await adapter.keep(prototype);
    await adapter.discard(prototype);

    expect(calls).toEqual([
      "/api/projects/project-demo/workspace",
      "/api/projects/project-demo/drafts/revision-1/keep",
      "/api/projects/project-demo/drafts/revision-1/discard",
    ]);
  });

  it("uses the requested kind for canvas generation instead of inheriting the selected prototype", async () => {
    const calls: Array<{ input: string; init?: RequestInit }> = [];
    const adapter = createHttpProductAdapter({ fetch: async (input, init) => {
      calls.push({ input, init });
      return response({ drafts: [{ generationId: "generation-2", revision, placement: { transform: { x: 20, y: 30 }, width: 390, height: 844 } }] }, 201);
    } });
    const selected = (await adapter.createWorkspace({ intent: "Mobile wellness", preset: "mobile", placeholderId: "create-2", anchor: { x: 0, y: 0 } })).prototypes[0];
    if (selected === undefined) throw new Error("Expected selected prototype");

    await adapter.generate({
      prompt: "Create a platform architecture diagram",
      scope: "canvas",
      placeholderId: "generation-2",
      anchor: { x: 20, y: 30 },
      currentPrototype: selected,
      selectedNodeIds: [],
    });

    const sent = JSON.parse(String(calls[1]?.init?.body));
    expect(sent).toMatchObject({ kind: "architecture", scope: "project" });
  });
});
