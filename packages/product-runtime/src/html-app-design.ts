import type { HtmlAppPurpose, HtmlPrototypeDocument } from "@societas/prototype-artifacts";

/** Design decisions stay separate from the canonical App files and from technical validity. */
export interface HtmlAppDesignBrief {
  purpose: HtmlAppPurpose;
  audience: string;
  primaryTask: string;
  informationHierarchy: string[];
  visualDirection: string;
  responsiveStrategy: string;
  criticalStates: string[];
}

const text = (description: string, maximum = 800) => ({ type: "string", minLength: 3, maxLength: maximum, description });
const items = (description: string) => ({ type: "array", minItems: 1, maxItems: 6, items: text(description, 320) });

export const HTML_APP_DESIGN_SCHEMA = {
  type: "object", additionalProperties: false,
  required: ["purpose", "audience", "primaryTask", "informationHierarchy", "visualDirection", "responsiveStrategy", "criticalStates"],
  properties: {
    purpose: { type: "string", enum: ["design", "prototype"], description: "Honor the purpose selected by the application. New Apps default to prototype, including requests to design an App or explore a visual style. Design is used only when explicitly selected. Preserve an existing App's purpose on edits unless explicitly switched. Visual style never removes a prototype's interaction requirements." },
    audience: text("Who uses this product, their situation and relevant expectations.", 300),
    primaryTask: text("The main user job and the observable successful outcome.", 400),
    informationHierarchy: items("A domain-specific content or action priority, in reading order; do not invent sections to fill space."),
    visualDirection: text("A specific freely chosen visual language: composition, density, type, color/materials, imagery and icon treatment appropriate to this task. State where icons help recognition, their consistent style and label/state treatment, or why this content calls for restraint. Honor explicit user style and references. There is no prescribed theme or font pairing.", 1400),
    responsiveStrategy: text("How composition, navigation and control placement adapt to small and large viewports; preserve the primary task."),
    criticalStates: items("For design, concrete page states/content that must be visually represented. For prototype, concrete transitions to test, including return/reopen, validation and derived-view consistency where relevant."),
  },
} as const;

export const HTML_APP_DESIGN_PLANNING_PROMPT = `Act as a product designer before implementation. Return only the short design brief matching the requested schema; do not write App source in this step.
Honor the purpose selected by the application. An explicit user selection is authoritative. Otherwise preserve an existing App's purpose; legacy HTML edits are prototypes. New Apps default to prototype, including requests such as "design an App", "设计一款 App", UI design or visual exploration. Use design only when explicitly selected; do not downgrade a prototype because its request emphasizes appearance. Visual style does not determine purpose: either purpose can use any appropriate visual language.
Read the user's purpose, audience, content and explicit style constraints. Select a coherent visual language that suits them. Make actual decisions about hierarchy, composition, density, typography, color/surfaces, imagery and interaction. Labels such as premium, modern or clean are not enough by themselves. State the chosen decisions concisely; do not provide hidden deliberation or an essay.
Include a concise icon treatment in visualDirection. Identify where recognizable visual cues improve navigation, repeated actions, scanning of domain content or status feedback; do not leave a control-heavy App as undifferentiated text by default. Choose meaningful symbols and a coherent size/stroke family, explain how labels and selected/disabled states remain clear, and keep prose-led or editorial areas restrained. No icon quota or requirement to decorate every heading, card or button applies.
Do not default every product to an ivory background, green accent, serif headings, rounded cards, a sidebar or a large hero. There is no house theme. A dense professional tool, a bold cultural page, an understated native-feeling utility, a playful consumer product and a cinematic experience can demand very different approaches. These are examples of variation, not a menu or an exhaustive set of allowed styles. The available fonts/icons are optional resources, not a design prescription.
When a style is supplied, honor it. When a reference image is supplied, interpret its useful visual principles in the context of the user's product; do not paste the reference screenshot as the product or assume all future Apps should follow it. Without a reference, make a deliberate independent direction instead of asking the user to do the design work.
For design, plan complete page content, actual copy and composition before source; visually specified states need complete designs, but static controls are valid and simulated transactions are not required. For prototype, identify concrete critical states for the actual journey: successful action, invalid input, reopening an edited item, switching views, undoing a change, and keeping totals/details consistent as applicable.
For edits, preserve the existing design and working behavior unless the user asks to change them. Narrow text/content edits should stay narrow. Do not invent unrequested features or unsupported backend promises.`;

export const HTML_FORM_REVIEW_GUIDANCE = `For prototype forms, test the primary submit or action button with pointer click directly after filling a field; keyboard press (such as Enter) alone does not cover pointer submission. When validation is a critical state, use a short invalid-input pointer-submit sequence within the existing action budget and verify the resulting error/recovery state. Do not pre-focus the submit button with press or click it twice to establish the first submission. Explicitly check for blur-induced layout shifts: a blur-triggered validation message or layout change must not shift the submit/action button out from under the pointer and swallow the first click. Where focus recovery matters, an expect selector can combine :focus with the newly invalid field state (for example #email[aria-invalid="true"]:focus); the expectation must still change from false to true. Inspect visible input values, placeholders, labels, and control text for contrast legibility (>= 4.5:1 for normal text and placeholders against their backgrounds) and flag any low_input_contrast or faint placeholder/control contrast below 4.5:1.`;

export const HTML_APP_REVIEW_GUIDANCE = `Review the result on separate dimensions and report concrete defects rather than a blanket "looks polished":
1. Product fit and hierarchy: can the intended user identify the main task and important content? Does the composition fit the domain and information density? At a phone's initial viewport, assess how much actual task content is visible. A large intro that pushes the useful list, schedule or controls below the fold is a product-fit defect when it impedes the requested task; judge the task and intended experience, not a universal size quota. A form may scroll when its purpose and continuation are clear and every control remains reachable; do not require the entire form above the fold unless the brief does. Keep this criterion consistent across repair rounds.
2. Design expression: does the rendered result actually express the selected visual direction and explicit references? Look for accidental generic templates, unrelated decoration and inappropriate reuse of imagery. A style may be bold, restrained, dense, expressive, light or dark; do not score it against a preferred house theme.
3. Craft: check type hierarchy, alignment, spacing rhythm, color roles, image cropping and legibility. Verify that body copy, secondary text, input values, and placeholders meet at least 4.5:1 contrast against their backgrounds (3:1 for large headings/UI boundaries) and flag faint placeholders or low-contrast controls. Review icon use in the actual screenshots: are navigation and frequent actions easy to distinguish; do symbols match their actions, destinations and statuses; is the same meaning represented consistently? Check optical size, stroke weight, baseline alignment, spacing next to labels and contrast on light/dark/selected/disabled surfaces. Look for missing or solid-square masks, emoji substitutes, unrelated symbols and decorative clutter. Confirm icon-only controls have meaningful accessible names and usable hit areas; ambiguous actions and important statuses retain visible text, and state must not rely on color alone. In prototypes, inspect icon changes after toggling state as well as the initial view; in design drafts, review the specified states. Judge clarity and fit, never icon count. Check all distinct views and intermediate states, not only the first and final screen. Fixed or sticky headers, bottom action bars, and floating controls—especially on mobile (390px) viewports—must not obscure scrollable content or interactive controls (including bottom-most inputs, switches, or pickers after scrolling into view); ensure adequate bottom clearance and scroll-margin so every control remains visible and clickable.
4. Purpose and content completeness: for design, compare every page with its content brief, actual copy, required information and composition, including specified visual states. Static presentational controls are valid; do not invent workflow requirements. For prototype, test the brief's critical states. Reopen forms after confirmation; change a selection and verify summary/details; create or undo an item and verify every affected count/list/view. Multi-page HTML navigation and GET form targets run inside an isolated srcdoc frame where window.location is about:srcdoc, so pages reading URL state must use (window.canvasAppLocation ?? window.location) ({ pathname, href, search, hash }) rather than window.location.search directly. Check empty/invalid states and reject unsupported promises of reminders, updates, editing or sync. Check keyboard and focus management: closed or off-screen mobile drawers must not remain Tab/Shift+Tab focusable, open drawers/dialogs must contain focus, and closing/confirming a dialog or switching views must move focus to a sensible control rather than leaving it lost on body.
${HTML_FORM_REVIEW_GUIDANCE}
5. Technical validity: inspect runtime errors, local assets, responsive overflow, accessible names and source identity. These checks are necessary but do not establish design quality by themselves.
Prioritize the weakest meaningful dimension, make focused changes to the shared source rules, and re-inspect affected states. Preserve the successful design choices and functionality. Do not erase the selected style merely to satisfy a generic aesthetic preference or stack repeated CSS overrides instead of fixing the responsible rules.`;

export function parseHtmlAppDesignBrief(value: unknown): HtmlAppDesignBrief {
  if (value === null || typeof value !== "object" || Array.isArray(value)) throw new TypeError("Provide a structured App design brief.");
  const raw = value as Record<string, unknown>;
  if (raw["purpose"] !== "design" && raw["purpose"] !== "prototype") throw new TypeError("Design brief purpose must be design or prototype.");
  const fields = Object.keys(HTML_APP_DESIGN_SCHEMA.properties);
  if (Object.keys(raw).some(key => !fields.includes(key))) throw new TypeError("Design brief contains unsupported fields.");
  const read = (key: string, maximum: number) => {
    const item = raw[key];
    if (typeof item !== "string" || item.trim().length < 3 || item.length > maximum) throw new TypeError(`Design brief ${key} must contain 3–${maximum} characters of concrete decisions.`);
    return item.trim();
  };
  const list = (key: string) => {
    const items = raw[key];
    if (!Array.isArray(items) || items.length < 1 || items.length > 6 || items.some(item => typeof item !== "string" || item.trim().length < 3 || item.length > 320)) throw new TypeError(`Design brief ${key} must contain one to six concise items.`);
    return items.map(item => (item as string).trim());
  };
  return { purpose: raw["purpose"], audience: read("audience", 300), primaryTask: read("primaryTask", 400), informationHierarchy: list("informationHierarchy"),
    visualDirection: read("visualDirection", 1400), responsiveStrategy: read("responsiveStrategy", 800), criticalStates: list("criticalStates") };
}

export function formatHtmlAppDesignBrief(brief: HtmlAppDesignBrief): string {
  return `Chosen App design brief (design decisions, not a source-file artifact):\n${JSON.stringify(brief, null, 2)}\nImplement and review against this brief and the original user request. Preserve its intended visual identity while repairing actual defects.`;
}

export interface HtmlAppPageContentBrief {
  goal: string;
  requiredContent: string[];
  composition: string;
}

export interface HtmlAppPlannedPage {
  id: string;
  title: string;
  entrypoint: string;
  contentBrief: HtmlAppPageContentBrief;
}

export const HTML_APP_PAGE_PLAN_SCHEMA = {
  type: "object", additionalProperties: false, required: ["pages"],
  properties: { pages: {
    type: "array", minItems: 1, maxItems: 12,
    items: {
      type: "object", additionalProperties: false, required: ["id", "title", "entrypoint", "contentBrief"],
      properties: {
        id: { type: "string", minLength: 1, maxLength: 200 },
        title: { type: "string", minLength: 1, maxLength: 200 },
        entrypoint: { type: "string", minLength: 1, maxLength: 240, description: "A distinct portable relative HTML file for this independently reviewable page." },
        contentBrief: {
          type: "object", additionalProperties: false, required: ["goal", "requiredContent", "composition"],
          properties: {
            goal: text("What this specific page communicates or helps its audience accomplish.", 400),
            requiredContent: { type: "array", minItems: 1, maxItems: 12, items: text("Actual page-specific copy, meaningful sample records, labels, facts and visual states. Specify content, not generic component names or lorem ipsum.", 600) },
            composition: text("This page's reading order, content grouping, visual emphasis, density and responsive treatment within the chosen design direction.", 1200),
          },
        },
      },
    },
  } },
} as const;

export function parseHtmlAppPagePlan(value: unknown): HtmlAppPlannedPage[] {
  const object = (value: unknown, fields: string[], label: string): Record<string, unknown> => {
    if (value === null || typeof value !== "object" || Array.isArray(value) || Object.keys(value).some(key => !fields.includes(key))) throw new TypeError(`Provide a structured ${label} with only ${fields.join(", ")}.`);
    return value as Record<string, unknown>;
  };
  const read = (value: unknown, label: string, maximum: number, minimum = 1): string => {
    if (typeof value !== "string" || value.trim().length < minimum || value.length > maximum || /\p{Cc}/u.test(value)) throw new TypeError(`${label} needs ${minimum}–${maximum} characters of concrete content.`);
    return value.trim();
  };
  const pages = object(value, ["pages"], "page plan")["pages"];
  if (!Array.isArray(pages) || pages.length < 1 || pages.length > 12) throw new TypeError("Plan one to twelve pages.");
  const ids = new Set<string>(), titles = new Set<string>(), entrypoints = new Set<string>();
  return pages.map(item => {
    const page = object(item, ["id", "title", "entrypoint", "contentBrief"], "planned page");
    const id = read(page["id"], "Page id", 200), title = read(page["title"], "Page title", 200), entrypoint = read(page["entrypoint"], "Page entrypoint", 240);
    if (ids.has(id) || titles.has(title) || entrypoints.has(entrypoint.toLowerCase()) || !/\.html?$/iu.test(entrypoint) || /[\\:<>"|?*#]/u.test(entrypoint)
      || entrypoint.split("/").some(part => !part || part === "." || part === ".." || /[. ]$/u.test(part))) throw new TypeError("Use unique page ids/titles and distinct portable relative HTML entrypoints.");
    ids.add(id); titles.add(title); entrypoints.add(entrypoint.toLowerCase());
    const brief = object(page["contentBrief"], ["goal", "requiredContent", "composition"], "page contentBrief");
    const content = brief["requiredContent"];
    if (!Array.isArray(content) || content.length < 1 || content.length > 12) throw new TypeError("Page requiredContent needs one to twelve concrete items.");
    return { id, title, entrypoint, contentBrief: {
      goal: read(brief["goal"], "Page goal", 400, 3),
      requiredContent: content.map(item => read(item, "Page requiredContent", 600, 3)),
      composition: read(brief["composition"], "Page composition", 1200, 3),
    } };
  });
}

export function formatHtmlAppPagePlan(pages: readonly HtmlAppPlannedPage[]): string {
  return `Page content plan:\n${JSON.stringify({ pages }, null, 2)}\nComplete and visually review each page against its own content brief and the user's request. A repeated shell or unfinished placeholder does not complete a page. Static presentational controls are valid for design purpose.`;
}

export function assertHtmlAppPagePlan(document: HtmlPrototypeDocument, pages: readonly HtmlAppPlannedPage[]): void {
  const missing = pages.filter(page => !document.files.some(file => file.path === page.entrypoint));
  if (missing.length > 0) throw new Error(`The complete App must retain every planned HTML page: ${missing.map(page => page.entrypoint).join(", ")}.`);
  const planned = new Set(pages.map(page => page.entrypoint));
  if (!planned.has(document.entrypoint)) throw new Error("The App's default entrypoint must be in the page content plan.");
  const extras = document.files.filter(file => /\.html?$/iu.test(file.path) && !planned.has(file.path));
  if (extras.length > 0) throw new Error(`Every HTML page must have a content plan and rendered review; unplanned pages: ${extras.map(file => file.path).join(", ")}.`);
}
