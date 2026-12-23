import type { HtmlPrototypeDocument } from "@societas/prototype-artifacts";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { BlankView } from "./InfiniteCanvas";
import { createBlankPrototype, createPlaceholder, prototypeSize, type GenerationProgressUpdate } from "./model";
import { createLlmProductAdapter } from "./product-adapter";
import { createInitialWorkspaceState, workspaceReducer } from "./workspace-state";

function pageDocument(entrypoint = "home.html", title = "首页"): HtmlPrototypeDocument {
  return { schemaVersion: 1, kind: "html", prototypeId: "app", name: title, preset: "mobile", defaultViewport: { width: 390, height: 844 }, entrypoint,
    files: [{ path: entrypoint, content: `<!doctype html><html><head><title>${title}</title></head><body><h1>${title}</h1></body></html>` }],
    createdAt: "2026-09-14T00:00:00.000Z", updatedAt: "2026-09-14T00:00:00.000Z" };
}
const pagePlan = [
  { id: "home", title: "首页", entrypoint: "home.html", status: "complete" as const },
  { id: "settings", title: "设置", entrypoint: "settings.html", status: "active" as const },
];
const firstPage = { steps: [{ id: "build", label: "Build pages", status: "active" as const }], sources: [], pages: pagePlan, pagePreview: { pageId: "home", document: pageDocument() } };
const started = () => workspaceReducer(createInitialWorkspaceState(), { type: "enterWorkspace", placeholderId: "pending", anchor: { x: 0, y: 0 }, kind: "mobile" });

describe("progressive page generation", () => {
  it("retains received previews and pending steps when a durable local submission has an uncertain receipt", () => {
    const initial = workspaceReducer(createInitialWorkspaceState(), { type: "generationStarted", placeholderId: "retained", anchor: { x: 0, y: 0 }, label: "App", retainedSubmission: true });
    const progressed = workspaceReducer(initial, { type: "generationProgressed", placeholderId: "retained", phase: firstPage });
    const unconfirmed = workspaceReducer(progressed, { type: "generationFailed", placeholderId: "retained", message: "Response lost" });
    const prototype = unconfirmed.prototypes[0]!;
    expect(prototype.generationSteps?.[0]?.status).toBe("active");
    const markup = renderToStaticMarkup(<BlankView prototype={prototype} />);
    expect(markup).toContain("Submission unconfirmed"); expect(markup).not.toContain("Generation stopped"); expect(markup.match(/<iframe /gu)).toHaveLength(1);
  });

  it("distinguishes one ready page from the unfinished step", () => {
    const phase = { ...firstPage, pages: [pagePlan[0]!] };
    const progressed = workspaceReducer(started(), { type: "generationProgressed", placeholderId: "pending", phase });
    const markup = renderToStaticMarkup(<BlankView prototype={progressed.prototypes[0]!} />);
    expect(markup).toContain("1 of 1 page ready");
    expect(markup).toContain("0 of 1 step complete");
    expect(markup).toContain('aria-label="Pages ready"');
  });

  it("shows an entrypoint draft without implying every App page or review is complete", () => {
    const update = { ...firstPage, pages: [{ ...pagePlan[0]!, scope: "entrypoint" as const }], steps: [{ id: "review", label: "Reviewing the App", status: "active" as const }] };
    const progressed = workspaceReducer(started(), { type: "generationProgressed", placeholderId: "pending", phase: update });
    const prototype = progressed.prototypes[0]!;
    const markup = renderToStaticMarkup(<BlankView prototype={prototype} />);
    expect(markup).toContain("App draft preview · Not yet approved");
    expect(markup).toContain("Draft entry view");
    expect(markup).not.toContain("1 of 1 pages ready");
    expect(markup).not.toContain("1 of 1 page ready");
    expect(markup).not.toContain('aria-label="Pages ready"');
    expect(markup).toContain('inert=""');
    expect(prototype.status).toBe("generating");
    prototype.status = "interrupted";
    const stopped = renderToStaticMarkup(<BlankView prototype={prototype} />);
    expect(stopped).toContain("Not yet approved");
    expect(stopped).toContain("Generation stopped");
    expect(stopped.match(/<iframe /gu)).toHaveLength(1);
  });

  it("renders restored interrupted previews without a generating spinner", () => {
    const progressed = workspaceReducer(started(), { type: "generationProgressed", placeholderId: "pending", phase: firstPage });
    const prototype = progressed.prototypes[0]!;
    prototype.status = "interrupted";
    prototype.generationRecovery = { intent: "Build pages", status: "interrupted", canResume: true, createdAt: "2026-09-15T00:00:00.000Z" };
    const markup = renderToStaticMarkup(<BlankView prototype={prototype} />);
    expect(markup.match(/<iframe /gu)).toHaveLength(1);
    expect(markup).toContain("Generation stopped");
    expect(markup).toContain("1 of 2 pages ready");
    expect(markup).not.toContain("canvas-generation-spinner");
    expect(prototypeSize(prototype)).toEqual({ width: 836, height: 972 });
  });

  it("shows the first real page while the response remains open, adds the next page, and replaces previews with one final artifact", async () => {
    let controller!: ReadableStreamDefaultController<Uint8Array>;
    let state = started();
    const adapter = createLlmProductAdapter({ fetch: async () => new Response(new ReadableStream<Uint8Array>({ start(value) { controller = value; } }), { headers: { "content-type": "application/x-ndjson" } }) });
    const onProgress = (phase: GenerationProgressUpdate) => { state = workspaceReducer(state, { type: "generationProgressed", placeholderId: "pending", phase }); };
    const resolved = vi.fn();
    const pending = adapter.generate({ prompt: "Build two pages", scope: "canvas", artifactKind: "mobile", placeholderId: "pending", anchor: { x: 0, y: 0 }, selectedNodeIds: [], onProgress }).then(({ prototype }) => {
      state = workspaceReducer(state, { type: "generationResolved", placeholderId: "pending", prototype, prompt: { id: "prompt", role: "user", text: "Build two pages", createdAt: "now" }, response: { id: "reply", role: "assistant", text: "Done", createdAt: "now" } });
      resolved();
    });
    const send = (value: unknown) => controller.enqueue(new TextEncoder().encode(`${JSON.stringify(value)}\n`));
    send({ type: "progress", progress: firstPage });
    await vi.waitFor(() => expect(state.prototypes[0]?.generationPages?.[0]?.document).toBeDefined());
    const firstMarkup = renderToStaticMarkup(<BlankView prototype={state.prototypes[0]!} />);
    expect(firstMarkup.match(/<iframe /gu)).toHaveLength(1);
    expect(firstMarkup).toContain('data-generation-page="settings" data-page-status="active"');
    expect(firstMarkup).toContain('sandbox="allow-scripts allow-forms"');
    expect(firstMarkup).toContain('inert=""');
    expect(firstMarkup).not.toContain("allow-same-origin");
    expect(state.busyGenerationIds).toEqual(["pending"]);
    expect(resolved).not.toHaveBeenCalled();
    const firstDocument = state.prototypes[0]?.generationPages?.[0]?.document;
    const allPages = pagePlan.map((page) => ({ ...page, status: "complete" as const }));
    send({ type: "progress", progress: { ...firstPage, pages: allPages, pagePreview: { pageId: "settings", document: pageDocument("settings.html", "设置") } } });
    await vi.waitFor(() => expect(state.prototypes[0]?.generationPages?.[1]?.document).toBeDefined());
    expect(state.prototypes[0]?.generationPages?.[0]?.document).toBe(firstDocument);
    expect(renderToStaticMarkup(<BlankView prototype={state.prototypes[0]!} />).match(/<iframe /gu)).toHaveLength(2);
    expect(resolved).not.toHaveBeenCalled();
    const document = { ...pageDocument(), files: [...pageDocument().files, ...pageDocument("settings.html", "设置").files] };
    send({ type: "result", statusCode: 200, body: { document, progress: { steps: [{ id: "build", label: "Build pages", status: "complete" }], sources: [], pages: allPages } } });
    controller.close();
    await pending;
    expect(state.prototypes).toHaveLength(1);
    expect(state.prototypes[0]).toMatchObject({ id: "app", status: "draft", html: { files: document.files } });
    expect(state.prototypes[0]?.generationPages).toBeUndefined();
    expect(state.past.every((entry) => entry.prototypes.every((prototype) => prototype.generationPages === undefined))).toBe(true);
    expect(state.busyGenerationIds).toEqual([]);
  });

  it("preserves page references on ordinary progress and updates only its own generation without save or history entries", () => {
    let state = workspaceReducer(started(), { type: "generationStarted", placeholderId: "other", anchor: { x: 1200, y: 0 }, label: "Other" });
    const other = state.prototypes[1];
    const initialHistory = state.history;
    state = workspaceReducer(state, { type: "generationProgressed", placeholderId: "pending", phase: firstPage });
    const pages = state.prototypes[0]?.generationPages;
    for (const phase of ["rendering" as const, { steps: firstPage.steps, sources: [], tools: [{ id: "tool", name: "check", label: "Checking pages", status: "active" as const }] }, { steps: firstPage.steps, sources: [], pages: structuredClone(pagePlan) }]) {
      state = workspaceReducer(state, { type: "generationProgressed", placeholderId: "pending", phase });
      expect(state.prototypes[0]?.generationPages).toBe(pages);
    }
    expect(state.prototypes[1]).toBe(other);
    expect(state.pendingSavePrototypeIds).toEqual([]);
    expect(state.history).toBe(initialHistory);
    expect(state.past).toEqual([]);
    expect(state.prototypes[0]).toMatchObject({ id: "pending", status: "generating" });
    expect(prototypeSize(state.prototypes[0]!)).toEqual({ width: 836, height: 1044 });
  });

  it.each(["generationFailed", "workspaceFailed"] as const)("keeps completed previews visible after %s and ignores later events", (type) => {
    const progressed = workspaceReducer(started(), { type: "generationProgressed", placeholderId: "pending", phase: firstPage });
    const failed = workspaceReducer(progressed, { type, placeholderId: "pending", message: "Connection interrupted" });
    const markup = renderToStaticMarkup(<BlankView prototype={failed.prototypes[0]!} />);
    expect(markup.match(/<iframe /gu)).toHaveLength(1);
    expect(markup).toContain("Generation stopped");
    expect(markup).toContain("Connection interrupted");
    expect(markup).toContain("Not completed");
    expect(markup).not.toContain("canvas-generation-spinner");
    expect(prototypeSize(failed.prototypes[0]!)).toEqual({ width: 836, height: 972 });
    const late = workspaceReducer(failed, { type: "generationProgressed", placeholderId: "pending", phase: firstPage });
    expect(late.prototypes[0]).toBe(failed.prototypes[0]);
  });

  it("keeps the original loading surface before pages arrive and clears temporary pages even from terminal snapshots", () => {
    expect(renderToStaticMarkup(<BlankView prototype={createPlaceholder("pending", { x: 0, y: 0 }, "Mobile prototype")} />)).toContain("canvas-generation-placeholder");
    const progressed = workspaceReducer(started(), { type: "generationProgressed", placeholderId: "pending", phase: firstPage });
    const finalPrototype = { ...createBlankPrototype("app", "App", { x: 0, y: 0 }), generationPages: progressed.prototypes[0]?.generationPages };
    const completed = workspaceReducer(progressed, { type: "workspaceLoaded", placeholderId: "pending", snapshot: { projectId: "project", projectName: "App", intent: "Build app", prototypes: [finalPrototype], conversations: [] } });
    expect(completed.prototypes[0]?.generationPages).toBeUndefined();
    const late = workspaceReducer(completed, { type: "generationProgressed", placeholderId: "pending", phase: firstPage });
    expect(late.prototypes[0]).toBe(completed.prototypes[0]);
  });

  it("shows real activity between page deliveries without advancing completion, and stops after failure", () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date("2026-09-15T00:00:00.000Z"));
      let state = started();
      const activity = { state: "responding" as const, updatedAt: new Date().toISOString(), outputCharacters: 1_200 };
      const progress = { steps: firstPage.steps, sources: [], pages: pagePlan.map((page, index) => ({ ...page, status: index === 0 ? "active" as const : "pending" as const })), activity };
      state = workspaceReducer(state, { type: "generationProgressed", placeholderId: "pending", phase: progress });
      const markup = () => renderToStaticMarkup(<BlankView prototype={state.prototypes[0]!} />);
      expect(markup()).toContain("0 of 2 pages ready");
      expect(markup()).toContain('value="0" max="2"');
      expect(markup()).toContain("Build pages");
      expect(markup()).toContain("Waiting for the previous page");
      expect(markup()).toContain("Receiving output");
      expect(markup()).toContain("1,200 characters received");
      vi.setSystemTime(new Date("2026-09-15T00:00:31.000Z"));
      expect(markup()).toContain("31s elapsed");
      expect(markup()).toContain("No new activity for 31s");
      expect(markup()).toContain('value="0" max="2"');
      state = workspaceReducer(state, { type: "generationProgressed", placeholderId: "pending", phase: { ...progress, activity: { ...activity, outputCharacters: 2_600 } } });
      expect(markup()).not.toContain("No new activity");
      expect(markup()).toContain("2,600 characters received");
      state = workspaceReducer(state, { type: "generationFailed", placeholderId: "pending", message: "Connection interrupted" });
      expect(markup()).not.toContain("generation-activity");
      expect(markup()).not.toContain("canvas-generation-spinner");
    } finally { vi.useRealTimers(); }
  });

  it.each(["generating", "failed"] as const)("keeps %s previews out of undo snapshots and preserves the latest progress on undo and redo", (status) => {
    const progressed = workspaceReducer(started(), { type: "generationProgressed", placeholderId: "pending", phase: firstPage });
    const pages = progressed.prototypes[0]?.generationPages;
    const moved = workspaceReducer(progressed, { type: "movePrototype", prototypeId: "pending", x: 90, y: 45 });
    expect(moved.prototypes[0]?.generationPages).toEqual(pages);
    expect(moved.past.at(-1)?.prototypes[0]?.generationPages).toBeUndefined();
    const updated = status === "failed" ? workspaceReducer(moved, { type: "generationFailed", placeholderId: "pending", message: "Connection interrupted after the move" })
      : workspaceReducer(moved, { type: "generationProgressed", placeholderId: "pending", phase: { steps: [{ id: "check", label: "Checking the next page", status: "active" }], sources: [] } });
    const undone = workspaceReducer(updated, { type: "undo" });
    expect(undone.prototypes[0]?.generationPages).toBe(updated.prototypes[0]?.generationPages);
    expect(undone.prototypes[0]).toMatchObject({ status, generationLabel: updated.prototypes[0]?.generationLabel, generationSteps: updated.prototypes[0]?.generationSteps });
    expect(undone.future[0]?.prototypes[0]?.generationPages).toBeUndefined();
    const redone = workspaceReducer(undone, { type: "redo" });
    expect(redone.prototypes[0]?.generationPages).toBe(undone.prototypes[0]?.generationPages);
    expect(redone.prototypes[0]).toMatchObject({ status, generationLabel: updated.prototypes[0]?.generationLabel, generationSteps: updated.prototypes[0]?.generationSteps });
    expect(redone.past.at(-1)?.prototypes[0]?.generationPages).toBeUndefined();
  });
});
