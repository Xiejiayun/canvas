import type { PromptContextProjection } from "@societas/project-context";
import type { UiAction, UiExperience, UiNode, UiPresentation } from "@societas/prototype-artifacts";

const string = { type: "string", minLength: 1 } as const;
const nullableString = { type: ["string", "null"] } as const;
const nullableNumber = { type: ["number", "null"] } as const;
const closed = (properties: Record<string, unknown>) => ({ type: "object", additionalProperties: false, properties, required: Object.keys(properties) });
const optional = (schema: Record<string, unknown>) => ({ anyOf: [schema, { type: "null" }] });

export const UI_PRESENTATION_SCHEMA = optional(closed({
  background: nullableString, color: nullableString, borderColor: nullableString,
  radius: nullableNumber, fontSize: nullableNumber, fontFamily: nullableString,
  fontWeight: nullableNumber, lineHeight: nullableNumber,
  align: { type: ["string", "null"], enum: ["left", "center", "right", null] },
}));
export const UI_VISIBILITY_SCHEMA = optional(closed({ key: string, operator: { type: "string", enum: ["equals", "not-equals", "includes"] }, value: { type: "string" } }));
export const UI_ACTION_SCHEMA = { anyOf: [
  closed({ type: { const: "back", type: "string" } }),
  closed({ type: { const: "reset", type: "string" }, formId: nullableString }),
  closed({ type: { const: "set-state", type: "string" }, key: string, value: { type: "string" } }),
  closed({ type: { const: "submit", type: "string" }, formId: string, successPageKey: string }),
  { type: "null" },
] };
export const UI_EXPERIENCE_SCHEMA = closed({
  version: { type: "integer", const: 1 },
  platform: { type: "string", enum: ["web", "mobile-web", "ios", "android"] },
  layout: { type: "string", enum: ["fixed", "responsive"] },
  language: nullableString,
  designSystemRevisionId: nullableString,
  tokens: { type: "array", minItems: 1, maxItems: 128, items: closed({ name: string, value: { type: ["string", "number"] } }) },
  brief: closed({ originalPrompt: string, audience: string, primaryTask: string, artDirection: string, assumptions: { type: "array", maxItems: 31, items: string } }),
  flows: { type: "array", minItems: 1, maxItems: 32, items: closed({ name: string, entryPageKey: string, completionPageKey: string }) },
  initialState: { type: "array", maxItems: 128, items: closed({ key: string, value: { type: "string" } }) },
});

/** Shared by Responses, Chat Completions and the Copilot submission tool. */
export const UI_DESIGN_RECIPE = `For each UI, include experience.version 1 with responsive layout unless the user explicitly requests a fixed artboard. First derive a brief: preserve the original prompt, state the audience and primary task, choose an art direction suited to that task, and list inferred assumptions as assumptions. Honor an explicit visual direction; otherwise record your chosen direction as inferred. Use platform web for Web, mobile-web for browser mobile unless iOS or Android is explicitly requested. All platforms here remain browser simulations, never native applications.
Use WCAG 2.2 and native HTML interaction conventions: visible field labels (placeholders are hints), ordinary text contrast >= 4.5:1, large text >= 3:1, necessary control boundaries >= 3:1, readable focus, keyboard paths and reduced motion. For iOS targets follow Apple HIG navigation conventions; for Android targets follow Material 3 and adaptive window conventions within the supported browser controls. Mobile browser targets are at least 44 CSS px; this is a project comfort rule, not a claim about native pt/dp or blanket AA compliance.
Define semantic tokens and use token:<name> presentation references consistently. Tokens are an embedded resolved snapshot, not a new resource store. Only use a designSystemRevisionId explicitly supplied as a resolved project resource. With no supplied resource, set it null and record that tokens were generated locally. Never invent resource or asset IDs. Tokens and state are arrays of unique named entries in the response; Canvas converts them into maps.
Construct every page needed to complete the primary task and declare required flows with entryPageKey and completionPageKey. Connect flows with navigateToPageKey or submit.successPageKey; each button must perform navigation, back, reset, set-state or submit. Do not use dead call-to-action buttons or arbitrary JavaScript. All actions simulate locally; do not imply that real bookings, messages, payments or server writes occur.
Give inputs visible labels, appropriate inputType, stable fieldName and formId, required/helpText, and select options where useful. A form may span pages. Submit validates the named form then reaches its success page; the runtime supplies invalid, pending, failure/retry and retained field values. Include relevant empty/loading/error states for asynchronous list tasks and recovery controls. Declare initialState for custom state keys; inputs also expose state through fieldName. visibleWhen includes means its value is searchable content containing the case-insensitive query in state[key], with an empty query matching everything.
Use horizontal or vertical containers for responsive flow, not free-layout containers. Preserve useful authored coordinates for editing, but content must reflow at 320 CSS px and tolerate 200% text. Do not confuse shrinking a fixed artboard with reflow. Keep the information hierarchy and task flow coherent at phone and desktop widths. Rendered overflow, actual focus and target geometry, visual quality, native platform behavior and full accessibility require separate evidence; do not claim they passed from JSON.`;

type JsonRecord = Record<string, unknown>;
function record(value: unknown, label: string): JsonRecord {
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw new Error(`Generated artifact: ${label} must be an object`);
  return value as JsonRecord;
}
function exact(value: JsonRecord, allowed: string[], label: string): void {
  const unexpected = Object.keys(value).find((key) => !allowed.includes(key));
  if (unexpected !== undefined) throw new Error(`Generated artifact: ${label}.${unexpected} is not allowed`);
}
function text(value: unknown, label: string, empty = false): string {
  if (typeof value !== "string" || (!empty && value.trim().length === 0) || value.length > 16_000) throw new Error(`Generated artifact: ${label} must be a bounded string`);
  return value;
}
function list(value: unknown, label: string, max: number): unknown[] {
  if (!Array.isArray(value) || value.length > max) throw new Error(`Generated artifact: ${label} must be an array of at most ${max} entries`);
  return value;
}
function compact(value: JsonRecord): JsonRecord { return Object.fromEntries(Object.entries(value).filter(([, item]) => item !== null)); }
function pageReference(pages: Map<string, string>, key: unknown, label: string): string {
  const id = pages.get(text(key, label));
  if (id === undefined) throw new Error(`Generated artifact: ${label} references unknown page key ${String(key)}`);
  return id;
}

export function generatedUiNodeSemantics(value: JsonRecord, label: string): Pick<UiNode, "presentation" | "visibleWhen"> {
  const result: Pick<UiNode, "presentation" | "visibleWhen"> = {};
  if (value["presentation"] !== undefined && value["presentation"] !== null) {
    const presentation = record(value["presentation"], `${label}.presentation`);
    exact(presentation, ["background", "color", "borderColor", "radius", "fontSize", "fontFamily", "fontWeight", "lineHeight", "align"], `${label}.presentation`);
    result.presentation = compact(presentation) as UiPresentation;
  }
  if (value["visibleWhen"] !== undefined && value["visibleWhen"] !== null) {
    const visibility = record(value["visibleWhen"], `${label}.visibleWhen`);
    exact(visibility, ["key", "operator", "value"], `${label}.visibleWhen`);
    result.visibleWhen = visibility as unknown as NonNullable<UiNode["visibleWhen"]>;
  }
  return result;
}

export function generatedUiAction(value: unknown, pageIds: Map<string, string>, formIds: Map<string, string>, label: string): UiAction | undefined {
  if (value === undefined || value === null) return undefined;
  const action = record(value, label);
  const type = action["type"];
  if (type === "submit") {
    exact(action, ["type", "formId", "successPageKey"], label);
    return { type, formId: formReference(formIds, action["formId"], `${label}.formId`), successPageId: pageReference(pageIds, action["successPageKey"], `${label}.successPageKey`) };
  }
  if (type === "back") { exact(action, ["type"], label); return { type }; }
  if (type === "reset") {
    exact(action, ["type", "formId"], label);
    return { type, ...(action["formId"] === undefined || action["formId"] === null ? {} : { formId: formReference(formIds, action["formId"], `${label}.formId`) }) };
  }
  if (type === "set-state") {
    exact(action, ["type", "key", "value"], label);
    return { type, key: text(action["key"], `${label}.key`), value: text(action["value"], `${label}.value`, true) };
  }
  throw new Error(`Generated artifact: ${label}.type is unsupported`);
}

function formReference(forms: Map<string, string>, key: unknown, label: string): string {
  const id = forms.get(text(key, label));
  if (id === undefined) throw new Error(`Generated artifact: ${label} references an unknown form; declare an input with this formId`);
  return id;
}

export function generatedUiInput(value: JsonRecord, formIds: Map<string, string>, label: string): JsonRecord {
  return { ...Object.fromEntries(["label", "inputType", "fieldName", "required", "helpText", "options"]
    .filter((key) => value[key] !== undefined && value[key] !== null).map((key) => [key, value[key]])),
    ...(value["formId"] === undefined || value["formId"] === null ? {} : { formId: formReference(formIds, value["formId"], `${label}.formId`) }),
  };
}

export function generatedUiExperience(value: unknown, input: { intent: string; promptContext?: PromptContextProjection }, pageIds: Map<string, string>): UiExperience {
  const source = record(value, "ui.experience");
  exact(source, ["version", "platform", "layout", "language", "designSystemRevisionId", "tokens", "brief", "flows", "initialState"], "ui.experience");
  const brief = record(source["brief"], "ui.experience.brief");
  exact(brief, ["originalPrompt", "audience", "primaryTask", "artDirection", "assumptions"], "ui.experience.brief");
  const tokens: Record<string, string | number> = {};
  for (const item of list(source["tokens"], "ui.experience.tokens", 128)) {
    const token = record(item, "ui.experience.tokens[]");
    exact(token, ["name", "value"], "ui.experience.tokens[]");
    const name = text(token["name"], "ui.experience.tokens[].name");
    if (Object.hasOwn(tokens, name)) throw new Error(`Generated artifact: duplicate token ${name}`);
    if (typeof token["value"] !== "string" && typeof token["value"] !== "number") throw new Error(`Generated artifact: token ${name} must be a string or number`);
    Object.defineProperty(tokens, name, { value: token["value"], enumerable: true, writable: true, configurable: true });
  }
  const resolved = input.promptContext?.resolvedDesignSystem;
  const revision = source["designSystemRevisionId"];
  if (revision !== undefined && revision !== null && revision !== resolved?.revisionId) throw new Error("Generated artifact: designSystemRevisionId must identify the supplied resolved project resource");
  if (resolved !== undefined) {
    for (const [name, value] of Object.entries(resolved.tokens)) {
      if (Object.hasOwn(tokens, name) && tokens[name] !== value) throw new Error(`Generated artifact: token ${name} drifts from the pinned design system`);
      Object.defineProperty(tokens, name, { value, enumerable: true, writable: true, configurable: true });
    }
  }
  const assumptions = list(brief["assumptions"], "ui.experience.brief.assumptions", 32).map((item) => text(item, "ui.experience.brief.assumptions[]"));
  const provenance = resolved === undefined
    ? "Design tokens were generated locally; no resolved project design system was supplied."
    : `Design tokens include ${Object.keys(resolved.tokens).length} compatible values from resolved project design system ${resolved.revisionId}${resolved.omittedTokenNames.length === 0 ? "." : "; unsupported resource values were omitted."}`;
  if (!assumptions.includes(provenance)) {
    if (assumptions.length === 32) throw new Error("Generated artifact: leave room in assumptions for token provenance (at most 31 authored assumptions)");
    assumptions.push(provenance);
  }
  const initialState: Record<string, string> = {};
  for (const item of list(source["initialState"] ?? [], "ui.experience.initialState", 128)) {
    const entry = record(item, "ui.experience.initialState[]");
    exact(entry, ["key", "value"], "ui.experience.initialState[]");
    const key = text(entry["key"], "ui.experience.initialState[].key");
    if (Object.hasOwn(initialState, key)) throw new Error(`Generated artifact: duplicate state key ${key}`);
    Object.defineProperty(initialState, key, { value: text(entry["value"], "ui.experience.initialState[].value", true), enumerable: true, writable: true, configurable: true });
  }
  const result = {
    ...compact(source), tokens,
    ...(resolved === undefined ? {} : { designSystemRevisionId: resolved.revisionId }),
    brief: { ...brief, originalPrompt: input.intent, assumptions },
    flows: list(source["flows"], "ui.experience.flows", 32).map((item) => {
      const flow = record(item, "ui.experience.flows[]");
      exact(flow, ["name", "entryPageKey", "completionPageKey"], "ui.experience.flows[]");
      return { name: text(flow["name"], "ui.experience.flows[].name"), entryPageId: pageReference(pageIds, flow["entryPageKey"], "ui.experience.flows[].entryPageKey"), completionPageId: pageReference(pageIds, flow["completionPageKey"], "ui.experience.flows[].completionPageKey") };
    }), initialState,
  };
  return result as unknown as UiExperience;
}
