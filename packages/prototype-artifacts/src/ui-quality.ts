import type { UiNode, UiPage, UiPrototypeDocument } from "./contracts.js";

export interface UiQualityFinding {
  code: string;
  severity: "error" | "warning" | "info";
  pageId?: string;
  nodeId?: string;
  message: string;
}
export interface UiQualityReport {
  automatedStatus: "passed" | "failed" | "needs-review";
  renderStatus: "not-evaluated";
  findings: UiQualityFinding[];
  capabilities: {
    environment: "browser-simulation";
    layout: "fixed" | "responsive";
    interactions: string[];
    realNetworkActions: false;
    nativePlatformValidation: false;
  };
  limitations: string[];
}

type Rgb = [number, number, number];
const NAMED_COLORS: Record<string, string> = { black: "#000000", white: "#ffffff", red: "#ff0000", green: "#008000", blue: "#0000ff", gray: "#808080", grey: "#808080", navy: "#000080" };
function rgb(color: string | undefined): Rgb | undefined {
  if (color === undefined) return undefined;
  const value = (NAMED_COLORS[color.toLowerCase()] ?? color).trim();
  if (/^#[0-9a-f]{3}$/iu.test(value)) return value.slice(1).split("").map((n) => parseInt(n + n, 16)) as Rgb;
  if (/^#[0-9a-f]{6}$/iu.test(value)) return [1, 3, 5].map((n) => parseInt(value.slice(n, n + 2), 16)) as Rgb;
  const channels = /^rgb\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*\)$/iu.exec(value);
  if (channels !== null && channels.slice(1).every((channel) => Number(channel) <= 255)) return channels.slice(1).map(Number) as Rgb;
  // Alpha compositing, gradients and unrecognized CSS colors require the browser.
  return undefined;
}
function luminance(color: Rgb): number {
  const channel = color.map((value) => { const s = value / 255; return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4; });
  return channel[0]! * 0.2126 + channel[1]! * 0.7152 + channel[2]! * 0.0722;
}
function ratio(foreground: string | undefined, background: string | undefined): number | undefined {
  const a = rgb(foreground); const b = rgb(background);
  if (a === undefined || b === undefined) return undefined;
  const left = luminance(a); const right = luminance(b);
  return (Math.max(left, right) + 0.05) / (Math.min(left, right) + 0.05);
}
function resolve(document: UiPrototypeDocument, value: string | undefined): string | undefined {
  if (value?.startsWith("token:") !== true) return value;
  const token = document.experience?.tokens[value.slice(6)];
  return typeof token === "string" && !token.startsWith("token:") ? token : undefined;
}
function inherited(document: UiPrototypeDocument, page: UiPage, node: UiNode, property: "background" | "color", seen = new Set<string>()): string | undefined {
  if (seen.has(node.id)) return undefined;
  seen.add(node.id);
  const authored = node.presentation?.[property] ?? (property === "background" && node.type === "container" ? node.fill : property === "color" && node.type === "text" ? node.color : undefined);
  if (authored !== undefined && authored !== "transparent") return resolve(document, authored);
  if (authored === "transparent") {
    if (property === "color") return undefined;
    const parent = node.parentId === undefined ? undefined : page.nodes[node.parentId];
    return parent === undefined ? "#ffffff" : inherited(document, page, parent, property, seen);
  }
  if (node.type === "button") return property === "background" ? "#4338ca" : "#ffffff";
  if (node.type === "input") return property === "background" ? "#ffffff" : "#172033";
  if (node.type === "image") return property === "background" ? "#e2e8f0" : "#334155";
  const parent = node.parentId === undefined ? undefined : page.nodes[node.parentId];
  return parent === undefined ? property === "background" ? "#ffffff" : "#172033" : inherited(document, page, parent, property, seen);
}

/** Deterministic checks on declared semantics, never evidence of a successful browser run. */
export function evaluateUiPrototype(document: UiPrototypeDocument): UiQualityReport {
  const findings: UiQualityFinding[] = [];
  const add = (code: string, severity: UiQualityFinding["severity"], message: string, pageId?: string, nodeId?: string) => findings.push({ code, severity, message, ...(pageId === undefined ? {} : { pageId }), ...(nodeId === undefined ? {} : { nodeId }) });
  const experience = document.experience;
  const layout = experience?.layout ?? "fixed";
  const interactions = new Set<string>();
  const graph = new Map<string, Set<string>>();
  const states = new Map<string, Set<string>>();
  for (const [key, value] of Object.entries(experience?.initialState ?? {})) states.set(key, new Set([value]));
  // Over-approximate values a user can reach. It can prove impossibility, not a successful interaction.
  for (const page of Object.values(document.pages)) for (const node of Object.values(page.nodes)) {
    if (node.type === "input") states.set(node.fieldName ?? node.id, new Set(["*"]));
    if (node.type === "button" && node.action?.type === "set-state") {
      const values = states.get(node.action.key) ?? new Set<string>(); values.add(node.action.value); states.set(node.action.key, values);
    }
  }
  const potentiallyVisible = (page: UiPage, node: UiNode, seen = new Set<string>()): boolean => {
    if (seen.has(node.id)) return false;
    seen.add(node.id);
    if (node.visibleWhen !== undefined) {
      const condition = node.visibleWhen;
      const values = states.get(condition.key) ?? new Set([""]);
      if (!values.has("*") && ![...values].some((value) => condition.operator === "equals" ? value === condition.value : condition.operator === "not-equals" ? value !== condition.value : condition.value.toLowerCase().includes(value.toLowerCase()))) return false;
    }
    return node.parentId === undefined || (page.nodes[node.parentId] !== undefined && potentiallyVisible(page, page.nodes[node.parentId]!, seen));
  };
  if (experience === undefined) add("experience-unavailable", "warning", "This legacy fixed artboard has no declared design brief or required task flows.");
  else if (experience.flows.length === 0) add("flow-missing", "error", "Declare at least one required task flow with entry and completion pages.");
  if (layout === "fixed") add("reflow-unverified", "warning", "Fixed coordinates do not establish reflow at 320 CSS px; review an actual rendering.");
  for (const pageId of document.pageOrder) {
    const page = document.pages[pageId];
    if (page === undefined) { add("page-missing", "error", "Page order references a missing page.", pageId); continue; }
    const destinations = new Set<string>(); graph.set(pageId, destinations);
    for (const node of Object.values(page.nodes)) {
      if (layout === "responsive" && node.type === "container" && node.layout === "free") add("layout-unsupported", "error", "Responsive containers must use horizontal or vertical flow.", pageId, node.id);
      const tokenizableProperties = new Set(["color", "background", "borderColor", "fontFamily", "radius", "fontSize", "fontWeight", "lineHeight", "fill", "textColor"]);
      const styleValues = { ...node.presentation, ...(node.type === "container" ? { fill: node.fill } : {}), ...(node.type === "text" ? { textColor: node.color } : {}) };
      for (const [property, value] of Object.entries(styleValues)) {
        if (!tokenizableProperties.has(property)) continue;
        if (typeof value === "string" && value.startsWith("token:")) {
          if (resolve(document, value) === undefined) add("token-unresolved", "error", `Cannot resolve ${property} reference ${value} to a supported string token.`, pageId, node.id);
        } else if (experience !== undefined && (typeof value === "string" || typeof value === "number") && Object.values(experience.tokens).includes(value)) {
          add("token-drift", "warning", `${property} repeats a token value literally; use its token reference so future edits stay consistent.`, pageId, node.id);
        }
      }
      if (node.type === "input" && (node.label === undefined || node.label.trim() === "")) add("accessible-label", "error", "Input needs a visible associated label; placeholder text is insufficient.", pageId, node.id);
      if (node.type === "button") {
        if (node.label.trim() === "") add("accessible-label", "error", "Button needs an accessible name.", pageId, node.id);
        if (node.navigateToPageId === undefined && node.action === undefined) add("action-target", "error", "Button has no declared action or navigation destination.", pageId, node.id);
        if (node.navigateToPageId !== undefined) {
          interactions.add("navigate");
          if (document.pages[node.navigateToPageId] === undefined || node.navigateToPageId === pageId) add("action-target", "error", "Navigation must reach another existing page.", pageId, node.id);
          else if (potentiallyVisible(page, node)) destinations.add(node.navigateToPageId);
        }
        if (node.action !== undefined) {
          interactions.add(node.action.type);
          if (node.action.type === "submit") {
            if (document.pages[node.action.successPageId] === undefined) add("action-target", "error", "Submit success destination is missing.", pageId, node.id);
            else if (potentiallyVisible(page, node)) destinations.add(node.action.successPageId);
            const formId = node.action.formId;
            if (!Object.values(document.pages).some((candidate) => Object.values(candidate.nodes).some((field) => field.type === "input" && field.formId === formId))) add("action-target", "error", "Submit form has no controls.", pageId, node.id);
          }
        }
      }
      if (node.type === "button" || node.type === "input") {
        const mobile = document.preset === "mobile" || (experience !== undefined && experience.platform !== "web");
        const minimum = mobile ? 44 : 24;
        if (node.width < minimum || node.height < minimum) add("target-size", mobile ? "error" : "warning", `Authored target is ${node.width}×${node.height} CSS px; ${mobile ? "project mobile browser target" : "WCAG target size before spacing exceptions"} is ${minimum}×${minimum}. Verify actual rendered geometry separately.`, pageId, node.id);
      }
      if (node.type !== "container") {
        const foreground = inherited(document, page, node, "color"); const background = inherited(document, page, node, "background");
        const contrast = ratio(foreground, background);
        const fontSize = node.presentation?.fontSize ?? (node.type === "text" ? node.fontSize : 16);
        const weight = node.presentation?.fontWeight ?? (node.type === "button" ? 600 : 400);
        const minimum = fontSize >= 24 || (fontSize >= 18.6667 && weight >= 700) ? 3 : 4.5;
        if (contrast === undefined) add("contrast-unknown", "warning", "Declared text contrast cannot be calculated reliably; inspect composited colors in the browser.", pageId, node.id);
        else if (contrast < minimum) add("contrast-text", "error", `Declared text contrast ${contrast.toFixed(2)}:1 is below ${minimum}:1.`, pageId, node.id);
        if (node.type === "input") {
          const border = resolve(document, node.presentation?.borderColor ?? "#64748b");
          const outside = node.parentId === undefined ? "#ffffff" : page.nodes[node.parentId] === undefined ? undefined : inherited(document, page, page.nodes[node.parentId]!, "background");
          const boundaryContrast = ratio(border, outside);
          if (boundaryContrast === undefined) add("contrast-unknown", "warning", "Input boundary contrast requires browser verification.", pageId, node.id);
          else if (boundaryContrast < 3) add("contrast-control", "error", `Necessary input boundary contrast ${boundaryContrast.toFixed(2)}:1 is below 3:1.`, pageId, node.id);
        }
        if (node.type === "button") {
          const outside = node.parentId === undefined ? "#ffffff" : page.nodes[node.parentId] === undefined ? undefined : inherited(document, page, page.nodes[node.parentId]!, "background");
          const backgroundContrast = ratio(background, outside);
          const borderContrast = ratio(resolve(document, node.presentation?.borderColor), outside);
          if (backgroundContrast === undefined && borderContrast === undefined) add("contrast-unknown", "warning", "Button boundary contrast requires browser verification.", pageId, node.id);
          else if (Math.max(backgroundContrast ?? 0, borderContrast ?? 0) < 3) add("contrast-control", "error", "Button background or boundary must distinguish the control from its surroundings at 3:1.", pageId, node.id);
        }
      }
    }
  }
  const reachable = (start: string, destination: string): boolean => {
    const visited = new Set<string>(); const queue = [start];
    while (queue.length > 0) { const current = queue.shift()!; if (current === destination && document.pages[current] !== undefined) return true; if (visited.has(current)) continue; visited.add(current); queue.push(...graph.get(current) ?? []); }
    return false;
  };
  for (const flow of experience?.flows ?? []) {
    const start = document.pageOrder[0];
    if (start === undefined || !reachable(start, flow.entryPageId) || !reachable(flow.entryPageId, flow.completionPageId)) add("flow-unreachable", "error", `Required flow “${flow.name}” cannot reach its entry and completion through declared navigation or submission.`, flow.entryPageId);
  }
  return {
    automatedStatus: findings.some((finding) => finding.severity === "error") ? "failed" : findings.some((finding) => finding.severity === "warning") ? "needs-review" : "passed",
    renderStatus: "not-evaluated", findings,
    capabilities: { environment: "browser-simulation", layout, interactions: [...interactions].sort(), realNetworkActions: false, nativePlatformValidation: false },
    limitations: ["Graph reachability is a necessary check, not proof a user completed the flow.", "Actual reflow, zoom, focus order, keyboard interaction, visibility, target geometry and composited contrast need rendered evidence.", "Human visual review and usability research are not automated here. These partial checks do not establish WCAG AA conformance.", "iOS pt and Android dp targets require native validation; all actions here simulate locally in CSS pixels."],
  };
}
