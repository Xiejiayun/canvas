import { describe, expect, it, vi } from "vitest";
import { parseGenerationProgress, readGenerationResponse } from "./generation-progress";
import type { HtmlPrototypeDocument } from "@societas/prototype-artifacts";

const progress = { steps: [{ id: "search", label: "查找官方架构文档", status: "active" }], sources: [{ title: "GitHub Docs", url: "https://docs.github.com/" }] };
const searchWarning = { code: "generation_web_search_incomplete", message: "Web search did not complete. Online information could not be verified.", stepId: "search" };

describe("generation response stream", () => {
  it("delivers split UTF-8 progress before the final response", async () => {
    let controller!: ReadableStreamDefaultController<Uint8Array>;
    const response = new Response(new ReadableStream<Uint8Array>({ start(value) { controller = value; } }), { headers: { "content-type": "application/x-ndjson" } });
    const updates = vi.fn();
    const pending = readGenerationResponse(response, updates);
    const bytes = new TextEncoder().encode(`${JSON.stringify({ type: "progress", progress })}\n`);
    for (const byte of bytes) controller.enqueue(Uint8Array.of(byte));
    await vi.waitFor(() => expect(updates).toHaveBeenCalledWith(progress));
    controller.enqueue(new TextEncoder().encode(JSON.stringify({ type: "result", statusCode: 201, body: { document: "draft" } })));
    controller.close();
    expect(await pending).toEqual({ statusCode: 201, body: { document: "draft" } });
  });

  it("accepts legacy JSON and exposes terminal error status", async () => {
    expect(await readGenerationResponse(Response.json({ legacy: true }))).toEqual({ statusCode: 200, body: { legacy: true } });
    const response = new Response(`${JSON.stringify({ type: "result", statusCode: 502, body: { rejection: { message: "Search unavailable" } } })}\n`, { headers: { "content-type": "application/x-ndjson" } });
    expect((await readGenerationResponse(response)).statusCode).toBe(502);
  });

  it("keeps skipped steps and safe warnings in a stream that finishes successfully", async () => {
    const completed = { steps: [{ id: "search", label: "Search references", status: "skipped" }, { id: "build", label: "Build the draft", status: "complete" }], sources: [], warnings: [searchWarning] };
    const updates = vi.fn();
    const response = new Response([{ type: "progress", progress: completed }, { type: "result", statusCode: 201, body: { document: "draft", progress: completed } }].map((event) => JSON.stringify(event)).join("\n"), { headers: { "content-type": "application/x-ndjson" } });
    expect(await readGenerationResponse(response, updates)).toEqual({ statusCode: 201, body: { document: "draft", progress: completed } });
    expect(updates).toHaveBeenCalledWith(completed);
    expect(parseGenerationProgress({ ...completed, warnings: [{ ...searchWarning, message: "private provider content", diagnostic: { token: "private" } }] }).warnings).toEqual([searchWarning]);
    expect(parseGenerationProgress({ ...completed, warnings: [{ ...searchWarning, stepId: "previous-search" }] }).warnings?.[0]?.stepId).toBe("previous-search");
  });

  it.each([
    "warning",
    Array.from({ length: 33 }, () => searchWarning),
    [{ ...searchWarning, code: "unknown_failure" }],
    [{ ...searchWarning, message: "" }],
    [{ ...searchWarning, message: "x".repeat(1_001) }],
    [{ ...searchWarning, stepId: 1 }],
    [{ ...searchWarning, stepId: "" }],
    [{ ...searchWarning, stepId: "s".repeat(201) }],
  ])("rejects malformed warning metadata %j", (warnings) => {
    expect(() => parseGenerationProgress({ ...progress, warnings })).toThrow(/warning/i);
  });

  it.each([
    JSON.stringify({ type: "progress", progress }),
    JSON.stringify({ type: "unknown" }),
    `${JSON.stringify({ type: "result", statusCode: 200, body: {} })}\n${JSON.stringify({ type: "progress", progress })}`,
  ])("rejects incomplete or out-of-order streams", async (content) => {
    await expect(readGenerationResponse(new Response(content, { headers: { "content-type": "application/x-ndjson" } }))).rejects.toThrow(/Generation/);
  });

  it("rejects duplicate TODO ids and unsafe source links", () => {
    expect(() => parseGenerationProgress({ ...progress, steps: [progress.steps[0], progress.steps[0]] })).toThrow(/step/);
    expect(() => parseGenerationProgress({ ...progress, sources: [{ title: "Unsafe", url: "javascript:alert(1)" }] })).toThrow(/URL/);
  });
});


it("delivers an interaction before completion and rejects malformed or unsupported requests", async () => {
  const interaction = { id: "question-1", expiresAt: "2099-01-01T00:00:00.000Z", kind: "question", question: "Which platform?", choices: ["Web", "Mobile"], allowFreeform: false };
  const events = [{ type: "interaction", interaction }, { type: "result", statusCode: 200, body: { accepted: true } }];
  const updates = vi.fn();
  const response = () => new Response(events.map((event) => JSON.stringify(event)).join("\n"), { headers: { "content-type": "application/x-ndjson" } });
  expect(await readGenerationResponse(response(), undefined, updates)).toEqual({ statusCode: 200, body: { accepted: true } });
  expect(updates).toHaveBeenCalledWith(interaction);
  await expect(readGenerationResponse(response())).rejects.toThrow(/cannot answer/);
  const malformed = new Response(JSON.stringify({ type: "interaction", interaction: { ...interaction, expiresAt: "bad" } }), { headers: { "content-type": "application/x-ndjson" } });
  await expect(readGenerationResponse(malformed, undefined, updates)).rejects.toThrow(/expiry/);
});

it("preserves bounded tool activity and rejects duplicate tool identities", () => {
  const tools = [{ id: "fetch-1", name: "web_fetch", label: "Read the selected source", status: "complete" as const }];
  expect(parseGenerationProgress({ ...progress, tools }).tools).toEqual(tools);
  expect(() => parseGenerationProgress({ ...progress, tools: [tools[0], tools[0]] })).toThrow(/tool/);
});

it("accepts activity metadata without forwarding model content and rejects malformed counters", () => {
  const activity = { state: "responding", updatedAt: "2026-09-15T00:00:00.000Z", outputCharacters: 1_200 };
  expect(parseGenerationProgress({ ...progress, activity: { ...activity, content: "private text" } }).activity).toEqual(activity);
  for (const invalid of [{ state: "unknown" }, { updatedAt: "invalid" }, { outputCharacters: -1 }, { outputCharacters: 1.5 }, { outputCharacters: Number.MAX_SAFE_INTEGER + 1 }]) {
    expect(() => parseGenerationProgress({ ...progress, activity: { ...activity, ...invalid } })).toThrow(/activity/);
  }
});

function previewDocument(index = 0, padding = ""): HtmlPrototypeDocument {
  const entrypoint = `page-${index}.html`;
  return { schemaVersion: 1, kind: "html", prototypeId: "app", name: `Page ${index}`, preset: "mobile", defaultViewport: { width: 390, height: 844 }, entrypoint,
    files: [{ path: entrypoint, content: `<!doctype html><html><head><title>Page</title></head><body><h1>Page ${index}</h1><!--${padding}--></body></html>` }],
    createdAt: "2026-09-14T00:00:00.000Z", updatedAt: "2026-09-14T00:00:00.000Z" };
}

describe("generation page protocol", () => {
  const page = { id: "page-0", title: "Page 0", entrypoint: "page-0.html", status: "complete" };
  it("preserves a validated page preview with matching completed metadata", () => {
    const update = { ...progress, pages: [page], pagePreview: { pageId: page.id, document: previewDocument() } };
    expect(parseGenerationProgress(update)).toEqual(update);
  });

  it("preserves the distinction between an App entrypoint preview and a complete page plan", () => {
    const update = { ...progress, pages: [{ ...page, scope: "entrypoint" }], pagePreview: { pageId: page.id, document: previewDocument() } };
    expect(parseGenerationProgress(update)).toEqual(update);
  });

  it.each(["release#1.html", "release\u007f.html"])("accepts canonical entrypoint filenames without interpreting URL fragments: %s", (entrypoint) => {
    const document = previewDocument();
    document.entrypoint = entrypoint;
    document.files[0]!.path = entrypoint;
    const update = { ...progress, pages: [{ ...page, entrypoint, scope: "entrypoint" }], pagePreview: { pageId: page.id, document } };
    expect(parseGenerationProgress(update)).toEqual(update);
    expect(() => parseGenerationProgress({ ...update, pages: [{ ...page, entrypoint }] })).toThrow();
  });

  it.each([
    { pages: Array.from({ length: 13 }, (_, index) => ({ ...page, id: `page-${index}`, title: `Page ${index}`, entrypoint: `page-${index}.html` })) },
    ...["id", "title", "entrypoint"].map((field) => ({ pages: [page, { id: "other", title: "Other", entrypoint: "other.html", status: "pending", [field]: page[field as keyof typeof page] }] })),
    { pages: [{ ...page, entrypoint: "../page.html" }] },
    { pages: [{ ...page, scope: "approved" }] },
    { pages: [{ ...page, scope: "entrypoint" }, { ...page, id: "second", title: "Second", entrypoint: "second.html" }] },
    { pages: [{ ...page, status: "active" }], pagePreview: { pageId: page.id, document: previewDocument() } },
    { pages: [page], pagePreview: { pageId: "unknown", document: previewDocument() } },
    { pages: [page], pagePreview: { pageId: page.id, document: previewDocument(1) } },
    { pages: [page], pagePreview: { pageId: page.id, document: { ...previewDocument(), files: [] } } },
  ])("rejects malformed or unbound page data", (input) => {
    expect(() => parseGenerationProgress({ ...progress, ...input })).toThrow();
  });

  it("accepts twelve bounded page snapshots whose combined stream exceeds 16 MiB", async () => {
    const pages = Array.from({ length: 12 }, (_, index) => ({ ...page, id: `page-${index}`, title: `Page ${index}`, entrypoint: `page-${index}.html` }));
    const padding = " ".repeat(1_500_000);
    const encoder = new TextEncoder();
    let index = 0;
    let totalBytes = 0;
    const updates = vi.fn();
    const response = new Response(new ReadableStream<Uint8Array>({ pull(controller) {
      const event = index < 12 ? { type: "progress", progress: { ...progress, pages, pagePreview: { pageId: `page-${index}`, document: previewDocument(index, padding) } } }
        : { type: "result", statusCode: 200, body: { accepted: true } };
      const bytes = encoder.encode(`${JSON.stringify(event)}\n`);
      totalBytes += bytes.byteLength;
      controller.enqueue(bytes);
      if (index++ === 12) controller.close();
    } }), { headers: { "content-type": "application/x-ndjson" } });
    await expect(readGenerationResponse(response, updates)).resolves.toEqual({ statusCode: 200, body: { accepted: true } });
    expect(updates).toHaveBeenCalledTimes(12);
    expect(totalBytes).toBeGreaterThan(16 * 1_024 * 1_024);
  });

  it.each(["", "\n"])("rejects an oversized individual event with delimiter %j", async (ending) => {
    const response = new Response(" ".repeat(16 * 1_024 * 1_024 + 1) + ending, { headers: { "content-type": "application/x-ndjson" } });
    await expect(readGenerationResponse(response)).rejects.toThrow("Generation progress event is too large.");
  });

  it("applies the event limit across network chunks", async () => {
    const chunk = new TextEncoder().encode(" ".repeat(9 * 1_024 * 1_024));
    const response = new Response(new ReadableStream<Uint8Array>({ start(controller) { controller.enqueue(chunk); controller.enqueue(chunk); controller.close(); } }), { headers: { "content-type": "application/x-ndjson" } });
    await expect(readGenerationResponse(response)).rejects.toThrow("Generation progress event is too large.");
  });
});
