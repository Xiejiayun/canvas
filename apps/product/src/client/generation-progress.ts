import type { PrototypeGenerationProgress } from "@societas/product-runtime/prototype-generation-provider";
import { isGenerationFailureCode } from "@societas/product-runtime/generation-failure";
import { generationWarningMessage } from "@societas/product-runtime/generation-warning";
import { validatePrototypeArtifactDocumentLight } from "@societas/prototype-artifacts/light";

export type { PrototypeGenerationProgress };
export type { GenerationInteraction, GenerationInteractionResponse } from "@societas/product-runtime/generation-interaction";
import { parseGenerationInteraction, type GenerationInteraction } from "@societas/product-runtime/generation-interaction";

export interface GenerationResponse {
  ok: boolean;
  status: number;
  headers?: { get(name: string): string | null };
  body?: ReadableStream<Uint8Array> | null;
  json(): Promise<unknown>;
}

function record(value: unknown): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw new Error("Generation response is malformed.");
  return value as Record<string, unknown>;
}

export function parseGenerationProgress(value: unknown): PrototypeGenerationProgress {
  const input = record(value);
  if (!Array.isArray(input["steps"]) || input["steps"].length > 32 || !Array.isArray(input["sources"]) || input["sources"].length > 100) {
    throw new Error("Generation progress is malformed.");
  }
  const ids = new Set<string>();
  const steps = input["steps"].map<PrototypeGenerationProgress["steps"][number]>((item) => {
    const step = record(item);
    const id = step["id"];
    const label = step["label"];
    const status = step["status"];
    if (typeof id !== "string" || !id || id.length > 200 || ids.has(id) || typeof label !== "string" || !label || label.length > 1_000
      || (status !== "pending" && status !== "active" && status !== "complete" && status !== "skipped" && status !== "failed")) throw new Error("Generation step is malformed.");
    ids.add(id);
    return { id, label, status };
  });
  const sources = input["sources"].map((item) => {
    const source = record(item);
    const title = source["title"];
    const url = source["url"];
    if (typeof title !== "string" || !title || title.length > 1_000 || typeof url !== "string" || url.length > 8_192) throw new Error("Generation source is malformed.");
    const parsed = new URL(url);
    if (!["http:", "https:"].includes(parsed.protocol) || parsed.username || parsed.password) throw new Error("Generation source URL is invalid.");
    return { title, url };
  });
  let warnings: PrototypeGenerationProgress["warnings"];
  if (input["warnings"] !== undefined) {
    if (!Array.isArray(input["warnings"]) || input["warnings"].length > 32) throw new Error("Generation warnings are malformed.");
    warnings = input["warnings"].map((raw) => {
      const warning = record(raw);
      const code = warning["code"], message = warning["message"], stepId = warning["stepId"];
      if (!isGenerationFailureCode(code) || typeof message !== "string" || !message.trim() || message.length > 1_000
        || (stepId !== undefined && (typeof stepId !== "string" || !stepId.trim() || stepId.length > 200))) throw new Error("Generation warning is malformed.");
      return { code, message: generationWarningMessage(code), ...(stepId === undefined ? {} : { stepId }) };
    });
  }
  let tools: PrototypeGenerationProgress["tools"];
  if (input["tools"] !== undefined) {
    if (!Array.isArray(input["tools"]) || input["tools"].length > 128) throw new Error("Generation tools are malformed.");
    const toolIds = new Set<string>();
    tools = input["tools"].map((raw) => {
      const tool = record(raw);
      const id = tool["id"], name = tool["name"], label = tool["label"], status = tool["status"];
      if (typeof id !== "string" || !id || id.length > 200 || toolIds.has(id) || typeof name !== "string" || !name || name.length > 200 || typeof label !== "string" || !label || label.length > 1_000 || (status !== "active" && status !== "complete" && status !== "failed")) throw new Error("Generation tool is malformed.");
      toolIds.add(id);
      return { id, name, label, status };
    });
  }
  let activity: PrototypeGenerationProgress["activity"];
  if (input["activity"] !== undefined) {
    const value = record(input["activity"]);
    const state = value["state"], updatedAt = value["updatedAt"], outputCharacters = value["outputCharacters"];
    if ((state !== "thinking" && state !== "responding" && state !== "tool")
      || typeof updatedAt !== "string" || updatedAt.length > 40 || !Number.isFinite(Date.parse(updatedAt))
      || typeof outputCharacters !== "number" || !Number.isSafeInteger(outputCharacters) || outputCharacters < 0) throw new Error("Generation activity is malformed.");
    activity = { state, updatedAt, outputCharacters };
  }
  let pages: PrototypeGenerationProgress["pages"];
  if (input["pages"] !== undefined) {
    if (!Array.isArray(input["pages"]) || input["pages"].length > 12) throw new Error("Generation pages are malformed.");
    const pageIds = new Set<string>(), titles = new Set<string>(), entrypoints = new Set<string>();
    pages = input["pages"].map((raw) => {
      const page = record(raw);
      const id = page["id"], title = page["title"], entrypoint = page["entrypoint"], status = page["status"], scope = page["scope"];
      if (typeof id !== "string" || !id.trim() || id.length > 200 || pageIds.has(id)
        || typeof title !== "string" || !title.trim() || title.length > 1_000 || titles.has(title)
        || typeof entrypoint !== "string" || entrypoint.length > 240 || !/\.html?$/iu.test(entrypoint) || /[\\?:]/u.test(entrypoint)
        // A canonical source filename may contain # or DEL; the sandbox encodes
        // it as a path. Keep the existing stricter page-plan URL contract.
        || (scope === "entrypoint" ? [...entrypoint].some(character => character.charCodeAt(0) < 32) : /#|\p{Cc}/u.test(entrypoint))
        || entrypoint.split("/").some((part) => part === "" || part === "." || part === "..") || entrypoints.has(entrypoint)
        || (status !== "pending" && status !== "active" && status !== "complete")
        || (scope !== undefined && scope !== "entrypoint")) throw new Error("Generation page is malformed.");
      pageIds.add(id); titles.add(title); entrypoints.add(entrypoint);
      return { id, title, entrypoint, status, ...(scope === undefined ? {} : { scope }) };
    });
    if (pages.some(page => page.scope === "entrypoint") && pages.length !== 1) throw new Error("An App entrypoint preview cannot claim a complete page plan.");
  }
  let pagePreview: PrototypeGenerationProgress["pagePreview"];
  if (input["pagePreview"] !== undefined) {
    const preview = record(input["pagePreview"]);
    const pageId = preview["pageId"], document = preview["document"];
    const page = pages?.find((candidate) => candidate.id === pageId);
    if (typeof pageId !== "string" || page?.status !== "complete") throw new Error("Generation page preview must reference a completed page.");
    validatePrototypeArtifactDocumentLight(document);
    if (document.kind !== "html" || document.entrypoint !== page.entrypoint) throw new Error("Generation page preview does not match its page.");
    pagePreview = { pageId, document };
  }
  return { steps, sources, ...(warnings === undefined ? {} : { warnings }), ...(tools === undefined ? {} : { tools }), ...(activity === undefined ? {} : { activity }), ...(pages === undefined ? {} : { pages }), ...(pagePreview === undefined ? {} : { pagePreview }) };
}

/** Accept old JSON responses and the opt-in progress stream with one terminal result. */
export async function readGenerationResponse(response: GenerationResponse, onProgress?: (progress: PrototypeGenerationProgress) => void, onInteraction?: (interaction: GenerationInteraction) => void): Promise<{ statusCode: number; body: unknown }> {
  if (!response.headers?.get("content-type")?.includes("application/x-ndjson")) {
    return { statusCode: response.status, body: await response.json() };
  }
  if (response.body === undefined || response.body === null) throw new Error("Generation progress stream is missing.");
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let pending = "";
  let bytes = 0;
  const maximumLineBytes = 16 * 1_024 * 1_024;
  let lineBytes = 0;
  let result: { statusCode: number; body: unknown } | undefined;
  let ended = false;
  const line = (text: string) => {
    if (!text.trim()) return;
    if (result !== undefined) throw new Error("Generation stream continued after its result.");
    const event = record(JSON.parse(text) as unknown);
    if (event["type"] === "progress") { const progress = parseGenerationProgress(event["progress"]); onProgress?.(progress); }
    else if (event["type"] === "interaction") {
      if (onInteraction === undefined) throw new Error("This client cannot answer generation questions or permission requests.");
      onInteraction(parseGenerationInteraction(event["interaction"]));
    }
    else if (event["type"] === "result" && Number.isSafeInteger(event["statusCode"]) && (event["statusCode"] as number) >= 200 && (event["statusCode"] as number) <= 599 && "body" in event) {
      result = { statusCode: event["statusCode"] as number, body: event["body"] };
    } else throw new Error("Generation stream event is malformed.");
  };
  try {
    while (true) {
      const chunk = await reader.read();
      if (chunk.done) { pending += decoder.decode(); ended = true; break; }
      bytes += chunk.value.byteLength;
      if (bytes > 128 * 1_024 * 1_024) throw new Error("Generation progress stream is too large.");
      let start = 0;
      while (start < chunk.value.length) {
        const newline = chunk.value.indexOf(10, start);
        const end = newline === -1 ? chunk.value.length : newline;
        lineBytes += end - start;
        if (lineBytes > maximumLineBytes) throw new Error("Generation progress event is too large.");
        if (newline === -1) break;
        lineBytes = 0;
        start = newline + 1;
      }
      pending += decoder.decode(chunk.value, { stream: true });
      let end: number;
      while ((end = pending.indexOf("\n")) >= 0) { line(pending.slice(0, end)); pending = pending.slice(end + 1); }
    }
    line(pending);
    if (result === undefined) throw new Error("Generation progress stream ended before a result.");
    return result;
  } finally {
    if (!ended) await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}
