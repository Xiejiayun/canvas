export * from "./native-render.js";

export const BROWSER_ACTION_TYPES = [
  "screenshot",
  "click",
  "double_click",
  "drag",
  "type",
  "keypress",
  "move",
  "scroll",
  "wait",
] as const;

export type BrowserActionType = typeof BROWSER_ACTION_TYPES[number];
export type BrowserMouseButton = "left" | "right" | "wheel";

export type BrowserAction =
  | { type: "screenshot" }
  | { type: "click"; x: number; y: number; button: BrowserMouseButton }
  | { type: "double_click"; x: number; y: number; button: BrowserMouseButton }
  | { type: "drag"; path: Array<{ x: number; y: number }> }
  | { type: "type"; text: string }
  | { type: "keypress"; keys: string[] }
  | { type: "move"; x: number; y: number }
  | { type: "scroll"; x: number; y: number; scrollX: number; scrollY: number }
  | { type: "wait"; milliseconds: number };

export interface BrowserSessionPolicy {
  allowedDomains: string[];
  allowedActions: BrowserActionType[];
  readOnly: boolean;
  maxScreenshotBytes: number;
  maxTotalBytes: number;
  timeoutMs: number;
}

export interface BrowserSessionCreateRequest extends BrowserSessionPolicy {
  sessionId: string;
  startUrl: string;
}

export interface BrowserActionBatchRequest {
  actions: BrowserAction[];
}

export interface BrowserScreenshot {
  mediaType: "image/jpeg";
  base64: string;
  bytes: number;
  sha256: string;
}

export type BrowserAuditStatus = "executed" | "blocked" | "confirmation_required";

export interface BrowserAuditEvent {
  sequence: number;
  at: string;
  action: BrowserActionType | "navigation";
  status: BrowserAuditStatus;
  url: string;
  detail: string;
  durationMs: number;
}

export interface BrowserPendingAction {
  action: BrowserAction;
  reason: string;
  target: string;
}

export interface BrowserSessionSnapshot {
  sessionId: string;
  status: "ready" | "confirmation_required";
  url: string;
  title: string;
  screenshot: BrowserScreenshot;
  totalBytes: number;
  audit: BrowserAuditEvent[];
  visitedUrls: string[];
  pendingAction?: BrowserPendingAction;
}

export const UI_RENDER_FORMATS = ["png", "pdf"] as const;
export type UiRenderFormat = typeof UI_RENDER_FORMATS[number];

export interface UiRenderRequest {
  schemaVersion: 1;
  renderId: string;
  format: UiRenderFormat;
  htmlBase64: string;
  htmlBytes: number;
  htmlSha256: string;
  pageCount: number;
  viewportWidth: number;
  viewportHeight?: number;
  renderMode?: "html-app";
  maxOutputBytes: number;
}

export interface UiRenderResponse {
  schemaVersion: 1;
  renderId: string;
  format: UiRenderFormat;
  mediaType: "image/png" | "application/pdf";
  base64: string;
  bytes: number;
  sha256: string;
  htmlSha256: string;
  pageCount: number;
  widthPx: number;
  heightPx: number;
  rendererVersion: string;
}

export const HTML_APP_INSPECTION_KEYS = ["Enter", "Escape", "Tab", "Space", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"] as const;
export type HtmlAppInspectionExpectation =
  | { selector: string; state: "visible" | "hidden" }
  | { selector: string; state: "text" | "value"; value: string };
export type HtmlAppInspectionProbe = (
  | { type: "click"; selector: string }
  | { type: "fill"; selector: string; value: string }
  | { type: "select"; selector: string; value: string }
  | { type: "press"; selector: string; key: typeof HTML_APP_INSPECTION_KEYS[number] }
) & { expect?: HtmlAppInspectionExpectation };

export interface HtmlAppInspectionFinding {
  severity: "error" | "warning";
  code: string;
  message: string;
  selector?: string;
}

export interface HtmlAppInspectionScreenshot {
  label: "initial" | "after-probes" | `after-probe-${1 | 2 | 3 | 4 | 5 | 6 | 7}`;
  mediaType: "image/png";
  base64: string;
  bytes: number;
  sha256: string;
  width: number;
  height: number;
}

export interface HtmlAppInspectionRequest {
  schemaVersion: 1;
  inspectionId: string;
  htmlBase64: string;
  htmlBytes: number;
  htmlContentHash: string;
  viewport: { width: number; height: number };
  probes: HtmlAppInspectionProbe[];
  maxOutputBytes: number;
}

export interface HtmlAppInspection {
  schemaVersion: 1;
  inspectionId: string;
  htmlContentHash: string;
  viewport: { width: number; height: number };
  screenshots: HtmlAppInspectionScreenshot[];
  interactiveControls: number;
  findings: HtmlAppInspectionFinding[];
  probes: Array<{ type: HtmlAppInspectionProbe["type"]; selector: string; expect?: HtmlAppInspectionExpectation; status: "passed" | "failed"; failureCode?: "invalid_expectation"; message?: string }>;
  rendererVersion: string;
}

export interface DiagramRenderRequest {
  schemaVersion: 1;
  renderId: string;
  svgBase64: string;
  svgBytes: number;
  svgSha256: string;
  widthPx: number;
  heightPx: number;
  maxOutputBytes: number;
}

export interface DiagramRenderResponse {
  schemaVersion: 1;
  renderId: string;
  mediaType: "image/png";
  base64: string;
  bytes: number;
  sha256: string;
  svgSha256: string;
  widthPx: number;
  heightPx: number;
  rendererVersion: string;
}

export class BrowserProtocolError extends Error {
  constructor(readonly path: string, message: string) {
    super(`${path} ${message}`);
    this.name = "BrowserProtocolError";
  }
}

type JsonRecord = Record<string, unknown>;

function fail(path: string, message: string): never {
  throw new BrowserProtocolError(path, message);
}

function record(value: unknown, path: string): JsonRecord {
  if (typeof value !== "object" || value === null || Array.isArray(value)) fail(path, "must be an object");
  const prototype = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) fail(path, "must be a plain object");
  return value as JsonRecord;
}

function closed(value: JsonRecord, fields: readonly string[], path: string): void {
  const allowed = new Set(fields);
  const unexpected = Reflect.ownKeys(value).find((key) => typeof key !== "string" || !allowed.has(key));
  if (unexpected !== undefined) fail(`${path}.${String(unexpected)}`, "is not allowed");
}

function text(value: JsonRecord, field: string, path: string, maximum: number): string {
  const item = value[field];
  if (typeof item !== "string" || item.length === 0 || item.length > maximum) {
    fail(`${path}.${field}`, `must be a non-empty string of at most ${maximum} characters`);
  }
  return item;
}

function integer(value: JsonRecord, field: string, path: string, minimum: number, maximum: number): number {
  const item = value[field];
  if (!Number.isSafeInteger(item) || (item as number) < minimum || (item as number) > maximum) {
    fail(`${path}.${field}`, `must be a safe integer from ${minimum} through ${maximum}`);
  }
  return item as number;
}

function finite(value: JsonRecord, field: string, path: string): number {
  const item = value[field];
  if (typeof item !== "number" || !Number.isFinite(item) || Math.abs(item) > 100_000) {
    fail(`${path}.${field}`, "must be a bounded finite number");
  }
  return item;
}

function stringArray(value: JsonRecord, field: string, path: string, maximum: number): string[] {
  const raw = value[field];
  if (!Array.isArray(raw) || raw.length > maximum) fail(`${path}.${field}`, `must be an array of at most ${maximum} strings`);
  const result = raw.map((item, index) => {
    if (typeof item !== "string" || item.length === 0 || item.length > 253) {
      fail(`${path}.${field}[${index}]`, "must be a non-empty bounded string");
    }
    return item;
  });
  if (new Set(result).size !== result.length) fail(`${path}.${field}`, "must contain unique values");
  return result;
}

const DOMAIN = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/u;

export function normalizeBrowserDomain(value: string): string {
  const normalized = value.trim().toLowerCase().replace(/\.$/u, "");
  if (!DOMAIN.test(normalized)) fail("$.domain", "must be a lowercase public hostname");
  return normalized;
}

export function browserHostnameAllowed(hostname: string, allowedDomains: readonly string[]): boolean {
  const normalized = hostname.toLowerCase().replace(/\.$/u, "");
  return allowedDomains.some((domain) => normalized === domain || normalized.endsWith(`.${domain}`));
}

export function parseBrowserAction(value: unknown, path = "$.action"): BrowserAction {
  const action = record(value, path);
  const type = text(action, "type", path, 40);
  if (!BROWSER_ACTION_TYPES.includes(type as BrowserActionType)) fail(`${path}.type`, "is unsupported");
  if (type === "screenshot") {
    closed(action, ["type"], path);
    return { type };
  }
  if (type === "click" || type === "double_click") {
    closed(action, ["type", "x", "y", "button"], path);
    const button = text(action, "button", path, 10);
    if (button !== "left" && button !== "right" && button !== "wheel") fail(`${path}.button`, "is unsupported");
    return { type, x: finite(action, "x", path), y: finite(action, "y", path), button };
  }
  if (type === "drag") {
    closed(action, ["type", "path"], path);
    if (!Array.isArray(action["path"]) || action["path"].length < 2 || action["path"].length > 100) {
      fail(`${path}.path`, "must contain 2 through 100 points");
    }
    return {
      type,
      path: action["path"].map((point, index) => {
        const item = record(point, `${path}.path[${index}]`);
        closed(item, ["x", "y"], `${path}.path[${index}]`);
        return { x: finite(item, "x", `${path}.path[${index}]`), y: finite(item, "y", `${path}.path[${index}]`) };
      }),
    };
  }
  if (type === "type") {
    closed(action, ["type", "text"], path);
    return { type, text: text(action, "text", path, 4_000) };
  }
  if (type === "keypress") {
    closed(action, ["type", "keys"], path);
    const keys = stringArray(action, "keys", path, 8);
    if (keys.some((key) => key.length > 40)) fail(`${path}.keys`, "contains an invalid key");
    return { type, keys };
  }
  if (type === "move") {
    closed(action, ["type", "x", "y"], path);
    return { type, x: finite(action, "x", path), y: finite(action, "y", path) };
  }
  if (type === "scroll") {
    closed(action, ["type", "x", "y", "scrollX", "scrollY"], path);
    return {
      type,
      x: finite(action, "x", path),
      y: finite(action, "y", path),
      scrollX: finite(action, "scrollX", path),
      scrollY: finite(action, "scrollY", path),
    };
  }
  closed(action, ["type", "milliseconds"], path);
  return { type: "wait", milliseconds: integer(action, "milliseconds", path, 0, 10_000) };
}

function parsePolicy(value: JsonRecord, path: string): BrowserSessionPolicy {
  const allowedDomains = stringArray(value, "allowedDomains", path, 100).map(normalizeBrowserDomain);
  if (allowedDomains.length === 0) fail(`${path}.allowedDomains`, "must contain at least one domain");
  const rawActions = stringArray(value, "allowedActions", path, BROWSER_ACTION_TYPES.length);
  if (rawActions.some((action) => !BROWSER_ACTION_TYPES.includes(action as BrowserActionType))) {
    fail(`${path}.allowedActions`, "contains an unsupported action");
  }
  if (new Set(rawActions).size !== rawActions.length) fail(`${path}.allowedActions`, "must contain unique values");
  if (typeof value["readOnly"] !== "boolean") fail(`${path}.readOnly`, "must be a boolean");
  return {
    allowedDomains,
    allowedActions: rawActions as BrowserActionType[],
    readOnly: value["readOnly"],
    maxScreenshotBytes: integer(value, "maxScreenshotBytes", path, 50_000, 5_000_000),
    maxTotalBytes: integer(value, "maxTotalBytes", path, 100_000, 50_000_000),
    timeoutMs: integer(value, "timeoutMs", path, 5_000, 300_000),
  };
}

export function parseBrowserSessionCreateRequest(value: unknown): BrowserSessionCreateRequest {
  const input = record(value, "$");
  closed(input, [
    "sessionId", "startUrl", "allowedDomains", "allowedActions", "readOnly",
    "maxScreenshotBytes", "maxTotalBytes", "timeoutMs",
  ], "$");
  const startUrl = text(input, "startUrl", "$", 2_048);
  let parsed: URL;
  try {
    parsed = new URL(startUrl);
  } catch {
    fail("$.startUrl", "must be an absolute URL");
  }
  if (
    parsed.protocol !== "https:"
    || parsed.username !== ""
    || parsed.password !== ""
    || parsed.hash !== ""
  ) fail("$.startUrl", "must be a credential-free HTTPS URL without a fragment");
  const policy = parsePolicy(input, "$" );
  if (!browserHostnameAllowed(parsed.hostname, policy.allowedDomains)) {
    fail("$.startUrl", "must belong to allowedDomains");
  }
  return { sessionId: text(input, "sessionId", "$", 200), startUrl: parsed.toString(), ...policy };
}

export function parseBrowserActionBatchRequest(value: unknown): BrowserActionBatchRequest {
  const input = record(value, "$");
  closed(input, ["actions"], "$");
  if (!Array.isArray(input["actions"]) || input["actions"].length < 1 || input["actions"].length > 20) {
    fail("$.actions", "must contain 1 through 20 actions");
  }
  return { actions: input["actions"].map((action, index) => parseBrowserAction(action, `$.actions[${index}]`)) };
}

function httpsUrl(value: unknown, path: string): string {
  if (typeof value !== "string" || value.length === 0 || value.length > 2_048) fail(path, "must be a bounded URL");
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    fail(path, "must be an absolute URL");
  }
  if (parsed.protocol !== "https:" || parsed.username !== "" || parsed.password !== "") {
    fail(path, "must be a credential-free HTTPS URL");
  }
  return value;
}

function base64Bytes(value: unknown, path: string): { value: string; bytes: number } {
  if (typeof value !== "string" || value.length === 0 || value.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/u.test(value)) {
    fail(path, "must be canonical base64");
  }
  const padding = value.endsWith("==") ? 2 : value.endsWith("=") ? 1 : 0;
  return { value, bytes: (value.length / 4) * 3 - padding };
}

function digest(value: JsonRecord, field: string, path: string): string {
  const item = text(value, field, path, 80);
  if (!/^sha256:[a-f0-9]{64}$/u.test(item)) fail(`${path}.${field}`, "must be a canonical SHA-256 digest");
  return item;
}

export const MAX_RENDER_HTML_BYTES = 16 * 1024 * 1024;

export function parseUiRenderRequest(value: unknown): UiRenderRequest {
  const input = record(value, "$");
  closed(input, [
    "schemaVersion", "renderId", "format", "htmlBase64", "htmlBytes", "htmlSha256",
    "pageCount", "viewportWidth", "viewportHeight", "renderMode", "maxOutputBytes",
  ], "$");
  if (input["schemaVersion"] !== 1) fail("$.schemaVersion", "must be 1");
  const format = text(input, "format", "$", 12);
  if (!UI_RENDER_FORMATS.includes(format as UiRenderFormat)) fail("$.format", "is unsupported");
  const encoded = base64Bytes(input["htmlBase64"], "$.htmlBase64");
  const htmlBytes = integer(input, "htmlBytes", "$", 1, MAX_RENDER_HTML_BYTES);
  if (encoded.bytes !== htmlBytes) fail("$.htmlBytes", "must match the decoded HTML size");
  if (input["renderMode"] !== undefined && input["renderMode"] !== "html-app") fail("$.renderMode", "is unsupported");
  const pageCount = integer(input, "pageCount", "$", 1, 12);
  return {
    schemaVersion: 1,
    renderId: text(input, "renderId", "$", 200),
    format: format as UiRenderFormat,
    htmlBase64: encoded.value,
    htmlBytes,
    htmlSha256: digest(input, "htmlSha256", "$"),
    pageCount,
    viewportWidth: integer(input, "viewportWidth", "$", input["renderMode"] === "html-app" ? 240 : 320, 4_096),
    ...(input["viewportHeight"] === undefined ? {} : { viewportHeight: integer(input, "viewportHeight", "$", 240, 4_096) }),
    ...(input["renderMode"] === "html-app" ? { renderMode: "html-app" as const } : {}),
    maxOutputBytes: integer(input, "maxOutputBytes", "$", 100_000, 25_000_000),
  };
}

function inspectionViewport(value: unknown, path: string): { width: number; height: number } {
  const viewport = record(value, path);
  closed(viewport, ["width", "height"], path);
  return { width: integer(viewport, "width", path, 240, 2_048), height: integer(viewport, "height", path, 240, 2_048) };
}

export function parseHtmlAppInspectionExpectation(value: unknown, path = "$.expect"): HtmlAppInspectionExpectation {
  const expectation = record(value, path), selector = text(expectation, "selector", path, 300), state = text(expectation, "state", path, 12);
  if (state === "visible" || state === "hidden") {
    closed(expectation, ["selector", "state"], path);
    return { selector, state };
  }
  if (state === "text" || state === "value") {
    closed(expectation, ["selector", "state", "value"], path);
    if (typeof expectation["value"] !== "string" || expectation["value"].length > 1_000) fail(`${path}.value`, "must be a string of at most 1000 characters");
    return { selector, state, value: expectation["value"] };
  }
  return fail(`${path}.state`, "must be visible, hidden, text or value");
}

export const MAX_INSPECT_HTML_BYTES = 16 * 1024 * 1024;

export function parseHtmlAppInspectionRequest(value: unknown): HtmlAppInspectionRequest {
  const input = record(value, "$");
  closed(input, ["schemaVersion", "inspectionId", "htmlBase64", "htmlBytes", "htmlContentHash", "viewport", "probes", "maxOutputBytes"], "$");
  if (input["schemaVersion"] !== 1) fail("$.schemaVersion", "must be 1");
  const encoded = base64Bytes(input["htmlBase64"], "$.htmlBase64");
  const htmlBytes = integer(input, "htmlBytes", "$", 1, MAX_INSPECT_HTML_BYTES);
  if (encoded.bytes !== htmlBytes) fail("$.htmlBytes", "must match the decoded HTML size");
  if (!Array.isArray(input["probes"]) || input["probes"].length > 8) fail("$.probes", "must contain at most eight controlled actions");
  const probes = input["probes"].map((raw, index): HtmlAppInspectionProbe => {
    const path = `$.probes[${index}]`, probe = record(raw, path);
    const type = text(probe, "type", path, 12), selector = text(probe, "selector", path, 300);
    const expectation = probe["expect"] === undefined ? {} : { expect: parseHtmlAppInspectionExpectation(probe["expect"], `${path}.expect`) };
    if (type === "click") { closed(probe, ["type", "selector", "expect"], path); return { type, selector, ...expectation }; }
    if (type === "fill" || type === "select") {
      closed(probe, ["type", "selector", "value", "expect"], path);
      if (typeof probe["value"] !== "string" || probe["value"].length > 1_000) fail(`${path}.value`, "must be a string of at most 1000 characters");
      return { type, selector, value: probe["value"], ...expectation };
    }
    if (type === "press") {
      closed(probe, ["type", "selector", "key", "expect"], path);
      const key = text(probe, "key", path, 20);
      if (!HTML_APP_INSPECTION_KEYS.includes(key as typeof HTML_APP_INSPECTION_KEYS[number])) fail(`${path}.key`, "is unsupported");
      return { type, selector, key: key as typeof HTML_APP_INSPECTION_KEYS[number], ...expectation };
    }
    return fail(`${path}.type`, "must be click, fill, select or press");
  });
  return { schemaVersion: 1, inspectionId: text(input, "inspectionId", "$", 200), htmlBase64: encoded.value, htmlBytes,
    htmlContentHash: digest(input, "htmlContentHash", "$"), viewport: inspectionViewport(input["viewport"], "$.viewport"), probes,
    maxOutputBytes: integer(input, "maxOutputBytes", "$", 100_000, 10_000_000) };
}

export function parseHtmlAppInspection(value: unknown): HtmlAppInspection {
  const input = record(value, "$");
  closed(input, ["schemaVersion", "inspectionId", "htmlContentHash", "viewport", "screenshots", "interactiveControls", "findings", "probes", "rendererVersion"], "$");
  if (input["schemaVersion"] !== 1) fail("$.schemaVersion", "must be 1");
  const viewport = inspectionViewport(input["viewport"], "$.viewport");
  if (!Array.isArray(input["screenshots"]) || input["screenshots"].length < 1 || input["screenshots"].length > 9) fail("$.screenshots", "must contain the initial viewport and every interaction state, up to nine screenshots");
  const screenshotCount = input["screenshots"].length;
  const screenshots = input["screenshots"].map((raw, index): HtmlAppInspectionScreenshot => {
    const path = `$.screenshots[${index}]`, screenshot = record(raw, path);
    closed(screenshot, ["label", "mediaType", "base64", "bytes", "sha256", "width", "height"], path);
    const label: HtmlAppInspectionScreenshot["label"] = index === 0 ? "initial" : index === screenshotCount - 1 ? "after-probes" : `after-probe-${index}` as HtmlAppInspectionScreenshot["label"];
    if (screenshot["label"] !== label || screenshot["mediaType"] !== "image/png") fail(path, "must be an ordered PNG screenshot");
    const encoded = base64Bytes(screenshot["base64"], `${path}.base64`), bytes = integer(screenshot, "bytes", path, 24, 10_000_000);
    const width = integer(screenshot, "width", path, 240, 2_048), height = integer(screenshot, "height", path, 240, 2_048);
    if (encoded.bytes !== bytes || width > viewport.width || height > viewport.height || Math.abs(width / viewport.width - height / viewport.height) > 1 / Math.min(viewport.width, viewport.height)) fail(path, "bytes and dimensions must match a proportional screenshot of the viewport");
    return { label, mediaType: "image/png", base64: encoded.value, bytes, sha256: digest(screenshot, "sha256", path), width, height };
  });
  if (!Array.isArray(input["findings"]) || input["findings"].length > 100) fail("$.findings", "must contain at most 100 findings");
  const findings = input["findings"].map((raw, index): HtmlAppInspectionFinding => {
    const path = `$.findings[${index}]`, finding = record(raw, path);
    closed(finding, ["severity", "code", "message", "selector"], path);
    const severity = text(finding, "severity", path, 10);
    if (severity !== "error" && severity !== "warning") fail(`${path}.severity`, "must be error or warning");
    return { severity, code: text(finding, "code", path, 80), message: text(finding, "message", path, 1_000),
      ...(finding["selector"] === undefined ? {} : { selector: text(finding, "selector", path, 300) }) };
  });
  if (!Array.isArray(input["probes"]) || input["probes"].length > 8) fail("$.probes", "must contain at most eight outcomes");
  const probes = input["probes"].map((raw, index): HtmlAppInspection["probes"][number] => {
    const path = `$.probes[${index}]`, probe = record(raw, path);
    closed(probe, ["type", "selector", "expect", "status", "failureCode", "message"], path);
    const type = text(probe, "type", path, 12), status = text(probe, "status", path, 12);
    if (type !== "click" && type !== "fill" && type !== "select" && type !== "press") fail(`${path}.type`, "is unsupported");
    if (status !== "passed" && status !== "failed") fail(`${path}.status`, "is unsupported");
    if (probe["failureCode"] !== undefined && (probe["failureCode"] !== "invalid_expectation" || status !== "failed" || probe["expect"] === undefined)) fail(`${path}.failureCode`, "requires a failed outcome assertion with invalid_expectation");
    return { type, selector: text(probe, "selector", path, 300), status,
      ...(probe["expect"] === undefined ? {} : { expect: parseHtmlAppInspectionExpectation(probe["expect"], `${path}.expect`) }),
      ...(probe["failureCode"] === undefined ? {} : { failureCode: "invalid_expectation" as const }),
      ...(probe["message"] === undefined ? {} : { message: text(probe, "message", path, 1_000) }) };
  });
  if (screenshots.length !== probes.length + 1) fail("$.screenshots", "must include the initial viewport and a screenshot after every probe");
  return { schemaVersion: 1, inspectionId: text(input, "inspectionId", "$", 200), htmlContentHash: digest(input, "htmlContentHash", "$"), viewport,
    screenshots, interactiveControls: integer(input, "interactiveControls", "$", 0, 100_000), findings, probes, rendererVersion: text(input, "rendererVersion", "$", 120) };
}

export function parseUiRenderResponse(value: unknown): UiRenderResponse {
  const output = record(value, "$");
  closed(output, [
    "schemaVersion", "renderId", "format", "mediaType", "base64", "bytes", "sha256",
    "htmlSha256", "pageCount", "widthPx", "heightPx", "rendererVersion",
  ], "$");
  if (output["schemaVersion"] !== 1) fail("$.schemaVersion", "must be 1");
  const format = text(output, "format", "$", 12);
  if (!UI_RENDER_FORMATS.includes(format as UiRenderFormat)) fail("$.format", "is unsupported");
  const mediaType = text(output, "mediaType", "$", 40);
  if (mediaType !== (format === "png" ? "image/png" : "application/pdf")) {
    fail("$.mediaType", "does not match the render format");
  }
  const encoded = base64Bytes(output["base64"], "$.base64");
  const bytes = integer(output, "bytes", "$", 1, 25_000_000);
  if (encoded.bytes !== bytes) fail("$.bytes", "must match the decoded output size");
  return {
    schemaVersion: 1,
    renderId: text(output, "renderId", "$", 200),
    format: format as UiRenderFormat,
    mediaType: mediaType as UiRenderResponse["mediaType"],
    base64: encoded.value,
    bytes,
    sha256: digest(output, "sha256", "$"),
    htmlSha256: digest(output, "htmlSha256", "$"),
    pageCount: integer(output, "pageCount", "$", 1, 12),
    widthPx: integer(output, "widthPx", "$", 1, 16_384),
    heightPx: integer(output, "heightPx", "$", 1, 65_535),
    rendererVersion: text(output, "rendererVersion", "$", 120),
  };
}

export function parseDiagramRenderRequest(value: unknown): DiagramRenderRequest {
  const input = record(value, "$");
  closed(input, ["schemaVersion", "renderId", "svgBase64", "svgBytes", "svgSha256", "widthPx", "heightPx", "maxOutputBytes"], "$");
  if (input["schemaVersion"] !== 1) fail("$.schemaVersion", "must be 1");
  const encoded = base64Bytes(input["svgBase64"], "$.svgBase64");
  const svgBytes = integer(input, "svgBytes", "$", 1, 5_000_000);
  if (encoded.bytes !== svgBytes) fail("$.svgBytes", "must match the decoded SVG size");
  return {
    schemaVersion: 1,
    renderId: text(input, "renderId", "$", 200),
    svgBase64: encoded.value,
    svgBytes,
    svgSha256: digest(input, "svgSha256", "$"),
    widthPx: integer(input, "widthPx", "$", 1, 4_096),
    heightPx: integer(input, "heightPx", "$", 1, 4_096),
    maxOutputBytes: integer(input, "maxOutputBytes", "$", 100_000, 25_000_000),
  };
}

export function parseDiagramRenderResponse(value: unknown): DiagramRenderResponse {
  const output = record(value, "$");
  closed(output, ["schemaVersion", "renderId", "mediaType", "base64", "bytes", "sha256", "svgSha256", "widthPx", "heightPx", "rendererVersion"], "$");
  if (output["schemaVersion"] !== 1) fail("$.schemaVersion", "must be 1");
  if (output["mediaType"] !== "image/png") fail("$.mediaType", "must be image/png");
  const encoded = base64Bytes(output["base64"], "$.base64");
  const bytes = integer(output, "bytes", "$", 1, 25_000_000);
  if (encoded.bytes !== bytes) fail("$.bytes", "must match the decoded output size");
  return {
    schemaVersion: 1,
    renderId: text(output, "renderId", "$", 200),
    mediaType: "image/png",
    base64: encoded.value,
    bytes,
    sha256: digest(output, "sha256", "$"),
    svgSha256: digest(output, "svgSha256", "$"),
    widthPx: integer(output, "widthPx", "$", 1, 4_096),
    heightPx: integer(output, "heightPx", "$", 1, 4_096),
    rendererVersion: text(output, "rendererVersion", "$", 120),
  };
}

export function parseBrowserSessionSnapshot(value: unknown): BrowserSessionSnapshot {
  const root = record(value, "$");
  closed(root, ["sessionId", "status", "url", "title", "screenshot", "totalBytes", "audit", "visitedUrls", "pendingAction"], "$");
  const status = text(root, "status", "$", 40);
  if (status !== "ready" && status !== "confirmation_required") fail("$.status", "is unsupported");
  const screenshotValue = record(root["screenshot"], "$.screenshot");
  closed(screenshotValue, ["mediaType", "base64", "bytes", "sha256"], "$.screenshot");
  if (screenshotValue["mediaType"] !== "image/jpeg") fail("$.screenshot.mediaType", "must be image/jpeg");
  const encoded = base64Bytes(screenshotValue["base64"], "$.screenshot.base64");
  const screenshotBytes = integer(screenshotValue, "bytes", "$.screenshot", 1, 5_000_000);
  if (encoded.bytes !== screenshotBytes) fail("$.screenshot.bytes", "must match the decoded screenshot size");
  const sha256 = text(screenshotValue, "sha256", "$.screenshot", 80);
  if (!/^sha256:[a-f0-9]{64}$/u.test(sha256)) fail("$.screenshot.sha256", "must be a canonical SHA-256 digest");
  const rawAudit = root["audit"];
  if (!Array.isArray(rawAudit) || rawAudit.length > 500) fail("$.audit", "must be an array of at most 500 events");
  const audit = rawAudit.map((raw, index): BrowserAuditEvent => {
    const path = `$.audit[${index}]`;
    const event = record(raw, path);
    closed(event, ["sequence", "at", "action", "status", "url", "detail", "durationMs"], path);
    const sequence = integer(event, "sequence", path, 1, 500);
    if (sequence !== index + 1) fail(`${path}.sequence`, "must be contiguous");
    const at = text(event, "at", path, 40);
    if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/u.test(at) || Number.isNaN(Date.parse(at))) {
      fail(`${path}.at`, "must be an ISO UTC timestamp");
    }
    const action = text(event, "action", path, 40);
    if (action !== "navigation" && !BROWSER_ACTION_TYPES.includes(action as BrowserActionType)) fail(`${path}.action`, "is unsupported");
    const eventStatus = text(event, "status", path, 40);
    if (eventStatus !== "executed" && eventStatus !== "blocked" && eventStatus !== "confirmation_required") {
      fail(`${path}.status`, "is unsupported");
    }
    const detail = text(event, "detail", path, 240);
    return {
      sequence,
      at,
      action: action as BrowserAuditEvent["action"],
      status: eventStatus,
      url: httpsUrl(event["url"], `${path}.url`),
      detail,
      durationMs: integer(event, "durationMs", path, 0, 300_000),
    };
  });
  const rawVisited = root["visitedUrls"];
  if (!Array.isArray(rawVisited) || rawVisited.length > 100) fail("$.visitedUrls", "must be an array of at most 100 URLs");
  const visitedUrls = rawVisited.map((url, index) => httpsUrl(url, `$.visitedUrls[${index}]`));
  if (new Set(visitedUrls).size !== visitedUrls.length) fail("$.visitedUrls", "must contain unique URLs");
  let pending: BrowserPendingAction | undefined;
  if (root["pendingAction"] !== undefined) {
    const pendingValue = record(root["pendingAction"], "$.pendingAction");
    closed(pendingValue, ["action", "reason", "target"], "$.pendingAction");
    pending = {
      action: parseBrowserAction(pendingValue["action"], "$.pendingAction.action"),
      reason: text(pendingValue, "reason", "$.pendingAction", 500),
      target: text(pendingValue, "target", "$.pendingAction", 500),
    };
  }
  if ((status === "confirmation_required") !== (pending !== undefined)) {
    fail("$.pendingAction", "must be present exactly when confirmation is required");
  }
  const totalBytes = integer(root, "totalBytes", "$", screenshotBytes, 50_000_000);
  return {
    sessionId: text(root, "sessionId", "$", 200),
    status,
    url: httpsUrl(root["url"], "$.url"),
    title: typeof root["title"] === "string" && root["title"].length <= 300 ? root["title"] : fail("$.title", "must be a string of at most 300 characters"),
    screenshot: { mediaType: "image/jpeg", base64: encoded.value, bytes: screenshotBytes, sha256 },
    totalBytes,
    audit,
    visitedUrls,
    ...(pending === undefined ? {} : { pendingAction: pending }),
  };
}
