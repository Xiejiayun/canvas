import type { CanvasJsonObject, CanvasJsonValue } from "@societas/canvas-sdk";

export interface McpToolDefinition {
  name: string;
  title: string;
  description: string;
  inputSchema: Record<string, unknown>;
  _meta?: { ui: { resourceUri?: string; visibility?: ("app" | "model")[] }; "ui/resourceUri"?: string };
  annotations: {
    readOnlyHint: boolean;
    destructiveHint: boolean;
    idempotentHint: boolean;
    openWorldHint: boolean;
  };
}

export interface McpToolResult {
  content: [{ type: "text"; text: string }, ...Array<{ type: "image"; mimeType: string; data: string }>];
  structuredContent?: CanvasJsonObject;
  _meta?: Record<string, unknown>;
  isError?: true;
}

export class McpInvalidParamsError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "McpInvalidParamsError";
  }
}

export const segmentSchema = { type: "string", minLength: 1, maxLength: 240 } as const;
export const idempotencySchema = { type: "string", minLength: 1, maxLength: 240 } as const;
export const readAnnotations = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false } as const;
export const createAnnotations = { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false } as const;
export const mutateAnnotations = { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false } as const;

export function objectSchema(properties: Record<string, unknown>, required: string[] = []): Record<string, unknown> {
  return { type: "object", properties, ...(required.length === 0 ? {} : { required }), additionalProperties: false };
}

const dimension = { type: "integer", minimum: 64, maximum: 2048 };
export const renderOptions = objectSchema({
  pageId: segmentSchema, pageIds: { type: "array", items: segmentSchema, minItems: 1, maxItems: 20, uniqueItems: true },
  scale: { enum: [1, 2] }, quality: { type: "number", minimum: 0.1, maximum: 1 }, viewId: segmentSchema, width: dimension, height: dimension,
});

export function plainObject(value: unknown, label: string, allowed: readonly string[]): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw new McpInvalidParamsError(`${label} must be an object.`);
  const prototype = Object.getPrototypeOf(value) as unknown;
  if (prototype !== Object.prototype && prototype !== null) throw new McpInvalidParamsError(`${label} must be a plain object.`);
  const input = value as Record<string, unknown>;
  if (Reflect.ownKeys(input).some((key) => typeof key !== "string" || !allowed.includes(key))) {
    throw new McpInvalidParamsError(`${label} contains an unsupported field.`);
  }
  return input;
}

export function text(value: unknown, label: string, maximum = 240): string {
  if (typeof value !== "string" || value.length === 0 || value.length > maximum) {
    throw new McpInvalidParamsError(`${label} must be a bounded non-empty string.`);
  }
  return value;
}

export function segment(value: unknown, label: string): string {
  const result = text(value, label);
  if (!result.trim() || result === "." || result === ".." || /[/\\]/u.test(result) || [...result].some(char => char.charCodeAt(0) < 32)) {
    throw new McpInvalidParamsError(`${label} must be one path segment.`);
  }
  return result;
}

export function integer(value: unknown, label: string, minimum: number, maximum = Number.MAX_SAFE_INTEGER): number {
  if (!Number.isSafeInteger(value) || (value as number) < minimum || (value as number) > maximum) {
    throw new McpInvalidParamsError(`${label} must be an integer from ${minimum} through ${maximum}.`);
  }
  return value as number;
}

export function optionalInteger(value: unknown, label: string, minimum: number, maximum = Number.MAX_SAFE_INTEGER): number | undefined {
  return value === undefined ? undefined : integer(value, label, minimum, maximum);
}

export function stringArray(value: unknown, label: string, maximum: number, segmentValues = true): string[] {
  if (!Array.isArray(value) || value.length > maximum) throw new McpInvalidParamsError(`${label} must be an array with at most ${maximum} entries.`);
  return value.map((item, index) => segmentValues ? segment(item, `${label}[${index}]`) : text(item, `${label}[${index}]`, 160));
}

export function jsonValue(value: unknown, label: string, depth = 0, budget = { remaining: 10_000 }): CanvasJsonValue {
  budget.remaining -= 1;
  if (budget.remaining < 0 || depth > 32) throw new McpInvalidParamsError(`${label} exceeds the JSON complexity limit.`);
  if (value === null || typeof value === "boolean" || typeof value === "string") return value;
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new McpInvalidParamsError(`${label} contains a non-finite number.`);
    return value;
  }
  if (Array.isArray(value)) return value.map((item, index) => jsonValue(item, `${label}[${index}]`, depth + 1, budget));
  if (typeof value !== "object") throw new McpInvalidParamsError(`${label} must contain only JSON values.`);
  const input = value as Record<string, unknown>;
  const prototype = Object.getPrototypeOf(input) as unknown;
  if ((prototype !== Object.prototype && prototype !== null) || Reflect.ownKeys(input).some((key) => typeof key !== "string" || key.length > 240)) {
    throw new McpInvalidParamsError(`${label} must contain only bounded plain JSON objects.`);
  }
  return Object.fromEntries(Object.entries(input).map(([key, item]) => [key, jsonValue(item, `${label}.${key}`, depth + 1, budget)]));
}

export function jsonObject(value: unknown, label: string, maximumNodes = 10_000): CanvasJsonObject {
  const result = jsonValue(value, label, 0, { remaining: maximumNodes });
  if (typeof result !== "object" || result === null || Array.isArray(result)) throw new McpInvalidParamsError(`${label} must be a JSON object.`);
  return result;
}

export function result(value: CanvasJsonObject): McpToolResult {
  const text = JSON.stringify(value);
  return { content: [{ type: "text", text }], ...(Buffer.byteLength(text) <= 256 * 1024 ? { structuredContent: value } : {}) };
}

export function binaryResult(value: { bytes: Uint8Array; mediaType: string; filename?: string; contentHash?: string }, maximum: number, extra: CanvasJsonObject = {}): McpToolResult {
  if (value.bytes.byteLength > maximum) throw new McpInvalidParamsError("Output exceeds MCP_MAX_EXPORT_BYTES.");
  return result({
    ...extra, kind: "binary", mediaType: value.mediaType, sizeBytes: value.bytes.byteLength,
    base64: Buffer.from(value.bytes).toString("base64"),
    ...(value.filename === undefined ? {} : { filename: value.filename }),
    ...(value.contentHash === undefined ? {} : { contentHash: value.contentHash }),
  });
}
