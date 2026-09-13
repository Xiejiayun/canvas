import { describe, expect, it, vi } from "vitest";
import { parseGenerationProgress, readGenerationResponse } from "./generation-progress";

const progress = { steps: [{ id: "search", label: "查找官方架构文档", status: "active" }], sources: [{ title: "GitHub Docs", url: "https://docs.github.com/" }] };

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
