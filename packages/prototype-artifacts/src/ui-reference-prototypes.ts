import type { ID, ISODateTime, UiAction, UiNode, UiPage, UiPresentation, UiPrototypeDocument, UiPrototypePreset, UiVisibility } from "./contracts.js";
import { validatePrototypeArtifactDocument } from "./validation.js";

export type UiReferenceScenario = "booking" | "work-items";

export interface CreateUiReferencePrototypeOptions {
  scenario: UiReferenceScenario;
  preset: UiPrototypePreset;
  prototypeId: ID;
  now: ISODateTime;
}

type NodeContent = { [K in UiNode["type"]]: Omit<Extract<UiNode, { type: K }>, "id" | "parentId" | "x" | "y" | "width" | "height"> }[UiNode["type"]];
interface Element {
  key: string;
  content: NodeContent;
  children?: Element[];
  weight?: number;
}

const token = (name: string): string => `token:${name}`;
const textStyle: UiPresentation = { color: token("text"), fontFamily: token("font"), lineHeight: 1.5 };
const secondaryStyle: UiPresentation = { background: token("surface"), color: token("text"), borderColor: token("border"), radius: 12, fontWeight: 600 };

function text(key: string, value: string, fontSize = 16, presentation: UiPresentation = {}): Element {
  return { key, content: { type: "text", text: value, fontSize, presentation: { ...textStyle, ...presentation } } };
}

function heading(key: string, value: string, fontSize = 32): Element {
  return text(key, value, fontSize, { fontWeight: 700, lineHeight: 1.15 });
}

function when(element: Element, key: string, value: string): Element {
  return { ...element, content: { ...element.content, visibleWhen: { key, operator: "equals", value } } };
}

function stack(key: string, children: Element[], options: { row?: boolean; padding?: number; gap?: number; card?: boolean; dark?: boolean; weight?: number; visibleWhen?: UiVisibility } = {}): Element {
  return {
    key,
    ...(options.weight === undefined ? {} : { weight: options.weight }),
    content: {
      type: "container",
      layout: options.row ? "horizontal" : "vertical",
      childIds: [],
      padding: options.padding ?? (options.card ? 24 : 0),
      gap: options.gap ?? 16,
      ...(options.visibleWhen === undefined ? {} : { visibleWhen: options.visibleWhen }),
      presentation: {
        ...(options.card ? { background: token(options.dark ? "accent-soft" : "surface"), borderColor: token("border"), radius: 20 } : {}),
      },
    },
    children,
  };
}

function button(key: string, label: string, destination: string | UiAction, secondary = false): Element {
  return {
    key,
    content: {
      type: "button", label,
      ...(typeof destination === "string" ? { navigateToPageId: destination } : { action: destination }),
      presentation: secondary ? secondaryStyle : { background: token("accent"), color: token("on-accent"), borderColor: token("accent"), radius: 12, fontWeight: 600, fontSize: 16 },
    },
  };
}

function input(key: string, label: string, fieldName: string, formId: string, options: Partial<Extract<UiNode, { type: "input" }>> = {}): Element {
  return { key, content: { type: "input", placeholder: label, label, fieldName, formId, inputType: "text", presentation: { ...textStyle, ...secondaryStyle, fontWeight: 400, fontSize: 16 }, ...options } };
}

/** Assign real authored geometry as well as the responsive tree, for lossless editing. */
function makePage(input: CreateUiReferencePrototypeOptions, key: string, name: string, elements: Element[], state: UiPage["state"] = "normal"): UiPage {
  const mobile = input.preset === "mobile";
  const width = mobile ? 390 : 1440;
  const minimumHeight = mobile ? 844 : 900;
  const id = `${input.prototypeId}:${key}`;
  const nodes: Record<string, UiNode> = {};
  function place(element: Element, x: number, y: number, availableWidth: number, parentId?: string): { id: string; height: number } {
    const nodeId = `${id}:${element.key}`;
    const content = element.content;
    let height: number;
    const childIds: string[] = [];
    if (content.type === "container") {
      const padding = content.padding ?? 0;
      const gap = content.gap ?? 0;
      const children = element.children ?? [];
      const row = content.layout === "horizontal" && !mobile;
      const contentWidth = Math.max(availableWidth - 2 * padding, 1);
      const weights = children.reduce((sum, child) => sum + (child.weight ?? 1), 0);
      let cursor = 0;
      let maximum = 0;
      for (const child of children) {
        const childWidth = row ? (contentWidth - gap * Math.max(children.length - 1, 0)) * (child.weight ?? 1) / weights : contentWidth;
        const placed = place(child, x + padding + (row ? cursor : 0), y + padding + (row ? 0 : cursor), childWidth, nodeId);
        childIds.push(placed.id);
        cursor += (row ? childWidth : placed.height) + gap;
        maximum = Math.max(maximum, placed.height);
      }
      height = padding * 2 + (row ? maximum : Math.max(cursor - gap, 0));
    } else if (content.type === "text") {
      const fontSize = content.presentation?.fontSize ?? content.fontSize;
      const lineHeight = content.presentation?.lineHeight ?? 1.5;
      height = Math.max(fontSize * lineHeight, Math.ceil(content.text.length / Math.max(availableWidth / (fontSize * 0.55), 1)) * fontSize * lineHeight);
    } else height = content.type === "input" ? (content.helpText ? 116 : 92) : 52;
    nodes[nodeId] = {
      ...content, id: nodeId, ...(parentId === undefined ? {} : { parentId }), x, y, width: availableWidth, height,
      ...(content.type === "container" ? { childIds, layout: mobile && content.layout === "horizontal" ? "vertical" as const : content.layout } : {}),
    } as UiNode;
    return { id: nodeId, height };
  }
  const root = stack("root", elements, { padding: mobile ? 24 : 48, gap: mobile ? 24 : 32 });
  root.content.presentation = { background: token("canvas"), color: token("text"), fontFamily: token("font") };
  const placed = place(root, 0, 0, width);
  const height = Math.max(minimumHeight, Math.ceil(placed.height));
  nodes[placed.id]!.height = height;
  return { id, name, width, height, rootNodeIds: [placed.id], nodes, state };
}

function bookingPages(inputOptions: CreateUiReferencePrototypeOptions): UiPage[] {
  const mobile = inputOptions.preset === "mobile";
  const pageId = (key: string): string => `${inputOptions.prototypeId}:${key}`;
  const form = "booking";
  const brand = (): Element => stack("brand", [text("wordmark", "STILL / STUDIO", 18, { color: token("accent"), fontWeight: 700 }), text("location", "A little space. Just for you.", 14, { color: token("muted") })], { gap: 4 });
  const back = (label = "Back"): Element => button("back", label, { type: "back" }, true);
  const summary = (): Element => stack("visit-summary", [text("visit-tag", "YOUR VISIT", 13, { color: token("accent"), fontWeight: 700 }), heading("visit-name", "Rest & reset", 28), text("visit-format", "45 minutes · One-to-one session"), text("visit-cost", "$48 · Pay at the studio", 18, { fontWeight: 600 }), text("visit-location", "18 Willow Lane, Riverside\nStep-free entrance · Quiet waiting room", 16, { color: token("muted") })], { card: true, dark: true });
  return [
    makePage(inputOptions, "discover", "Discover sessions", [
      brand(),
      stack("hero", [
        stack("intro", [text("eyebrow", "SLOW DOWN. FEEL MORE LIKE YOU.", 13, { color: token("accent"), fontWeight: 700 }), heading("headline", "Make room for a quieter hour.", mobile ? 36 : 56), text("introduction", "Thoughtful, one-to-one sessions that help you pause, breathe, and find your balance. Start with a simple reset.", 18, { color: token("muted") }), button("explore", "Explore Rest & reset", pageId("detail"))], { gap: 24, weight: 1.6 }),
        stack("studio-note", [text("note-number", "01 / A MOMENT TO YOURSELF", 13, { color: token("accent"), fontWeight: 700 }), heading("note-title", "Less rush.\nMore room.", 36), text("note-copy", "An unhurried welcome, a guided breathing practice, and time to settle into your day."), text("note-bottom", "No experience needed. Come as you are.", 14, { color: token("muted") })], { card: true, dark: true, padding: 32, gap: 24 }),
      ], { row: true, gap: 32 }),
      stack("details", [
        stack("session-card", [text("session-tag", "FEATURED SESSION", 13, { color: token("accent"), fontWeight: 700 }), heading("session-title", "Rest & reset", 28), text("session-description", "A gentle breathing and relaxation session, shaped around how you feel today."), text("session-meta", "45 minutes  /  $48", 18, { fontWeight: 600 }), button("session-open", "View session details", pageId("detail"), true)], { card: true }),
        stack("approach-card", [heading("approach-title", "Small details, taken care of.", 26), text("approach-one", "A calm, accessible studio with step-free entry."), text("approach-two", "Choose a time that works for your day."), text("approach-three", "Change your mind? Reschedule before your visit.", 16, { color: token("muted") })], { card: true }),
      ], { row: true, gap: 24 }),
    ]),
    makePage(inputOptions, "detail", "Rest & reset", [brand(), back("Back to sessions"), stack("detail-columns", [
      stack("session-detail", [text("detail-tag", "A GENTLE PLACE TO START", 13, { color: token("accent"), fontWeight: 700 }), heading("detail-title", "Rest & reset", mobile ? 36 : 48), text("detail-intro", "Leave a little lighter than you arrived. Your guide will lead a comfortable practice at your pace.", 18, { color: token("muted") }), heading("included-title", "What your session includes", 24), text("included-one", "01  A short check-in about how you feel today"), text("included-two", "02  Guided breathing and gentle relaxation"), text("included-three", "03  A simple practice to take home"), text("comfort", "Wear comfortable clothes. All equipment is provided. If you have access needs, add a note when booking.", 16, { color: token("muted") })], { gap: 24, weight: 1.7 }),
      stack("reservation", [summary(), button("choose-time", "Choose date & time", pageId("schedule"))], { gap: 24 }),
    ], { row: true, gap: 32 })]),
    makePage(inputOptions, "schedule", "Choose a time", [brand(), back("Back to session"), text("step", "BOOK YOUR VISIT / STEP 1 OF 2", 13, { color: token("accent"), fontWeight: 700 }), heading("title", "Find a little time for yourself.", mobile ? 32 : 44), stack("schedule-columns", [
      stack("time-form", [input("date", "Visit date", "bookingDate", form, { inputType: "date", required: true, helpText: "Choose any date to try the local booking flow." }), input("slot", "Preferred time", "bookingSlot", form, { inputType: "select", required: true, options: [{ value: "", label: "Select a time" }, { value: "10:00", label: "10:00 AM — morning reset" }, { value: "14:30", label: "2:30 PM — afternoon pause" }, { value: "17:00", label: "5:00 PM — after-work calm" }] }), button("continue", "Continue to contact details", pageId("contact")), button("check-unavailable", "Check Saturday availability", pageId("unavailable"), true)], { card: true, gap: 24, weight: 1.5 }), summary(),
    ], { row: true, gap: 32 })]),
    makePage(inputOptions, "contact", "Contact details", [brand(), back("Back to date & time"), text("step", "BOOK YOUR VISIT / STEP 2 OF 2", 13, { color: token("accent"), fontWeight: 700 }), heading("title", "How can we reach you?", mobile ? 32 : 44), stack("contact-columns", [
      stack("contact-form", [input("name", "Full name", "bookingName", form, { required: true }), input("email", "Email address", "bookingEmail", form, { inputType: "email", required: true, helpText: "Use a sample address. This prototype sends no email." }), input("access", "Access needs or a note (optional)", "bookingNote", form), text("terms", "Your session is $48, payable at the studio. You can reschedule before your visit.", 14, { color: token("muted") }), button("confirm", "Confirm booking", { type: "submit", formId: form, successPageId: pageId("success") })], { card: true, gap: 24, weight: 1.5 }), summary(),
    ], { row: true, gap: 32 })]),
    makePage(inputOptions, "success", "Booking confirmed", [brand(), stack("confirmation", [text("success-tag", "YOU'RE ALL SET", 13, { color: token("accent"), fontWeight: 700 }), heading("success-title", "Your quieter hour is booked.", mobile ? 36 : 48), text("success-copy", "Your Rest & reset session is confirmed in this local prototype. No appointment or email has been sent.", 18, { color: token("muted") }), summary(), text("next-step", "For a real visit, arrive five minutes early and wear something comfortable."), button("review-details", "Review booking details", pageId("contact"), true), button("start-again", "Start a new booking", { type: "reset" })], { gap: 24 })], "success"),
    makePage(inputOptions, "unavailable", "No Saturday availability", [brand(), back("Back to time selection"), stack("no-slots", [text("empty-tag", "SATURDAY SESSIONS", 13, { color: token("accent"), fontWeight: 700 }), heading("empty-title", "A full day at the studio.", mobile ? 32 : 44), text("empty-copy", "There are no Saturday appointments left. Your earlier choices are still saved — choose another day to continue.", 18, { color: token("muted") }), button("another-day", "Choose another day", pageId("schedule"))], { card: true, gap: 24 })], "empty"),
  ];
}

function workPages(inputOptions: CreateUiReferencePrototypeOptions): UiPage[] {
  const mobile = inputOptions.preset === "mobile";
  const pageId = (key: string): string => `${inputOptions.prototypeId}:${key}`;
  const brand = (): Element => stack("brand", [text("wordmark", "FIELDNOTES", 18, { color: token("accent"), fontWeight: 700 }), text("team", "Product team / Launch week", 14, { color: token("muted") })], { gap: 4 });
  const item = (key: string, title: string, description: string, status: "review" | "blocked", metadata: string, destination: string): Element => stack(`${key}-filter`, [stack(`${key}-search`, [
    text(`${key}-status`, status === "review" ? "READY FOR REVIEW" : "NEEDS A DECISION", 12, { color: token(status === "review" ? "accent" : "muted"), fontWeight: 700 }), heading(`${key}-title`, title, 24), text(`${key}-description`, description, 16, { color: token("muted") }), text(`${key}-meta`, metadata, 14, { color: token("muted") }), button(`${key}-open`, title, pageId(destination), true),
  ], { card: true, visibleWhen: { key: "search", operator: "includes", value: `${title} ${description} ${metadata}` } })], { visibleWhen: { key: "filter", operator: "not-equals", value: status === "review" ? "blocked" : "review" } });
  return [
    makePage(inputOptions, "queue", "Work queue", [brand(), stack("intro", [stack("intro-copy", [text("eyebrow", "YOUR FOCUS FOR TODAY", 13, { color: token("accent"), fontWeight: 700 }), heading("title", "Move the good work forward.", mobile ? 34 : 48), text("subtitle", "A small queue of decisions, with the context you need to make them.", 18, { color: token("muted") })], { weight: 2 }), stack("count-card", [heading("count", "03", 44), text("count-label", "items in your team's queue", 14, { color: token("muted") })], { card: true, dark: true })], { row: true, gap: 32 }),
      stack("filters", [input("search", "Search work items", "search", "work-filters", { inputType: "search", helpText: "Search any part of a title, description, or owner." }), input("filter", "Status", "filter", "work-filters", { inputType: "select", options: [{ value: "all", label: "All statuses" }, { value: "review", label: "Ready for review" }, { value: "blocked", label: "Needs a decision" }] })], { row: true, gap: 24 }),
      stack("work-columns", [stack("work-list", [
        item("launch", "Review launch checklist", "Confirm the final checks before the customer onboarding release.", "review", "Maya Chen · Product · Due today", "detail"),
        item("access", "Review accessibility checks", "Review keyboard focus, field labels, and contrast before release.", "review", "Owen Park · Design · Due tomorrow", "accessibility-detail"),
        item("handoff", "Resolve support handoff", "Choose a support owner and record the handoff plan before release.", "blocked", "Ari Shah · Support · Needs an owner", "handoff-detail"),
        text("search-guidance", "No matching items? Try a shorter search or clear your filters.", 14, { color: token("muted") }), button("clear-filters", "Clear filters", { type: "reset", formId: "work-filters" }, true),
      ], { gap: 16, weight: 1.65 }), stack("context-card", [text("context-tag", "UP NEXT / RELEASE 1.8", 13, { color: token("accent"), fontWeight: 700 }), heading("context-title", "A confident first impression.", 28), text("context-copy", "The onboarding release brings setup, accessibility, and support guidance into one clearer experience."), text("context-progress", "2 ready for review · 1 needs a decision", 14, { color: token("muted") }), button("context-open", "Open launch checklist", pageId("detail"))], { card: true, dark: true, gap: 24 })], { row: true, gap: 32 }),
    ]),
    makePage(inputOptions, "detail", "Review launch checklist", [brand(), button("back", "Back to work queue", pageId("queue"), true), text("eyebrow", "RELEASE 1.8 / READY FOR REVIEW", 13, { color: token("accent"), fontWeight: 700 }), heading("title", "Review launch checklist", mobile ? 34 : 46), text("description", "Check the release notes and record your decision. The team needs a clear next step before the customer onboarding release.", 18, { color: token("muted") }), stack("detail-columns", [
      stack("checklist", [heading("checklist-title", "Everything you need to know", 26), text("check-one", "01  Setup instructions have been tested with a new account."), text("check-two", "02  Keyboard and contrast findings are ready for review."), text("check-three", "03  Support handoff still needs a named owner."), text("owner", "Maya Chen · Product lead\nRequested today at 9:15 AM", 14, { color: token("muted") })], { card: true, gap: 24 }),
      stack("review-form", [heading("review-title", "Record your decision", 26), input("decision", "Review decision", "reviewDecision", "work-review", { inputType: "select", required: true, options: [{ value: "", label: "Choose a decision" }, { value: "ready", label: "Ready to ship" }, { value: "follow-up", label: "Needs follow-up" }] }), input("note", "Decision note", "reviewNote", "work-review", { required: true, helpText: "Give the team a clear reason or next step." }), button("save", "Save review", { type: "submit", formId: "work-review", successPageId: pageId("result") })], { card: true, gap: 24 }),
    ], { row: true, gap: 32 })]),
    makePage(inputOptions, "result", "Review recorded", [brand(), stack("result-card", [text("result-tag", "DECISION RECORDED", 13, { color: token("accent"), fontWeight: 700 }), heading("result-title", "A clear next step for the team.", mobile ? 34 : 48), text("result-copy", "Your review and decision note are saved for this local session. No team notification has been sent.", 18, { color: token("muted") }), text("result-context", "Review launch checklist · Release 1.8", 18, { fontWeight: 600 }), button("return-queue", "Return to work queue", pageId("queue")), button("review-again", "Review your decision", pageId("detail"), true)], { card: true, gap: 24 })], "success"),
    makePage(inputOptions, "accessibility-detail", "Review accessibility checks", [brand(), button("back", "Back to work queue", pageId("queue"), true), text("eyebrow", "RELEASE 1.8 / ACCESSIBILITY REVIEW", 13, { color: token("accent"), fontWeight: 700 }), heading("title", "Review accessibility checks", mobile ? 34 : 46), text("description", "Review the setup journey's keyboard, labeling, and contrast findings. Record whether this set of checks is ready or needs more work.", 18, { color: token("muted") }), stack("detail-columns", [
      stack("findings", [heading("findings-title", "Findings ready for your review", 26), text("finding-one", "01  Keyboard focus remains visible through each setup step."), text("finding-two", "02  Required fields have visible, associated labels."), text("finding-three", "03  Text and control boundaries have recorded contrast checks."), text("scope", "These findings cover the setup journey. They do not certify complete accessibility compliance.", 14, { color: token("muted") }), text("owner", "Owen Park · Product designer\nReview requested for tomorrow", 14, { color: token("muted") })], { card: true, gap: 24 }),
      stack("review-form", [heading("review-title", "Record the accessibility review", 26), input("decision", "Accessibility decision", "accessibilityDecision", "accessibility-review", { inputType: "select", required: true, options: [{ value: "", label: "Choose a decision" }, { value: "accepted", label: "Accept these findings" }, { value: "follow-up", label: "Request further checks" }] }), input("note", "Accessibility review note", "accessibilityNote", "accessibility-review", { required: true, helpText: "Name any additional check or issue the designer should address." }), button("save", "Save accessibility review", { type: "submit", formId: "accessibility-review", successPageId: pageId("accessibility-result") })], { card: true, gap: 24 }),
    ], { row: true, gap: 32 })]),
    makePage(inputOptions, "accessibility-result", "Accessibility review recorded", [brand(), stack("result-card", [text("result-tag", "ACCESSIBILITY REVIEW RECORDED", 13, { color: token("accent"), fontWeight: 700 }), heading("result-title", "Accessibility review recorded.", mobile ? 34 : 48), text("result-copy", "Your accessibility decision and review note are saved in this local session. No notification has been sent.", 18, { color: token("muted") }), text("result-context", "Review accessibility checks · Release 1.8", 18, { fontWeight: 600 }), when(text("accepted", "Decision: Accept these findings", 18, { fontWeight: 600 }), "accessibilityDecision", "accepted"), when(text("follow-up", "Decision: Request further checks", 18, { fontWeight: 600 }), "accessibilityDecision", "follow-up"), button("return-queue", "Return to work queue", pageId("queue")), button("review-again", "Review accessibility decision", pageId("accessibility-detail"), true)], { card: true, gap: 24 })], "success"),
    makePage(inputOptions, "handoff-detail", "Resolve support handoff", [brand(), button("back", "Back to work queue", pageId("queue"), true), text("eyebrow", "RELEASE 1.8 / SUPPORT HANDOFF", 13, { color: token("accent"), fontWeight: 700 }), heading("title", "Resolve support handoff", mobile ? 34 : 46), text("description", "Give the support team a named owner and a concrete handoff plan for the onboarding release.", 18, { color: token("muted") }), stack("detail-columns", [
      stack("handoff-context", [heading("context-title", "Make the first response clear", 26), text("context-one", "01  The owner reviews setup questions during launch week."), text("context-two", "02  Share the release notes and escalation path before handoff."), text("context-three", "03  Add the first coverage time to your handoff note."), text("requester", "Ari Shah · Support lead\nWaiting for an owner before release", 14, { color: token("muted") })], { card: true, gap: 24 }),
      stack("handoff-form", [heading("handoff-title", "Confirm the handoff plan", 26), input("owner", "Support owner", "handoffOwner", "support-handoff", { inputType: "select", required: true, options: [{ value: "", label: "Choose an owner" }, { value: "ari-shah", label: "Ari Shah — Support lead" }, { value: "mina-chen", label: "Mina Chen — Customer support" }] }), input("note", "Handoff note", "handoffNote", "support-handoff", { required: true, helpText: "Include the coverage time and escalation contact." }), button("confirm", "Confirm support handoff", { type: "submit", formId: "support-handoff", successPageId: pageId("handoff-result") })], { card: true, gap: 24 }),
    ], { row: true, gap: 32 })]),
    makePage(inputOptions, "handoff-result", "Support handoff confirmed", [brand(), stack("result-card", [text("result-tag", "SUPPORT HANDOFF CONFIRMED", 13, { color: token("accent"), fontWeight: 700 }), heading("result-title", "Support has an owner and a plan.", mobile ? 34 : 48), text("result-copy", "Your selected support owner and handoff note are saved in this local session. No assignment or notification has been sent to a real team.", 18, { color: token("muted") }), text("result-context", "Resolve support handoff · Release 1.8", 18, { fontWeight: 600 }), when(text("owner-ari", "Support owner: Ari Shah", 18, { fontWeight: 600 }), "handoffOwner", "ari-shah"), when(text("owner-mina", "Support owner: Mina Chen", 18, { fontWeight: 600 }), "handoffOwner", "mina-chen"), button("return-queue", "Return to work queue", pageId("queue")), button("review-again", "Review handoff plan", pageId("handoff-detail"), true)], { card: true, gap: 24 })], "success"),
    makePage(inputOptions, "loading", "Loading queue", [brand(), stack("loading-card", [text("loading-tag", "UPDATING YOUR QUEUE", 13, { color: token("accent"), fontWeight: 700 }), heading("loading-title", "Gathering the latest work…", mobile ? 32 : 44), text("loading-copy", "Your search and status choices are kept while the queue loads.", 18, { color: token("muted") }), button("loading-cancel", "Return to saved queue", pageId("queue"), true)], { card: true, gap: 24 })], "loading"),
    makePage(inputOptions, "empty", "No work items", [brand(), stack("empty-card", [text("empty-tag", "NOTHING IN THIS VIEW", 13, { color: token("accent"), fontWeight: 700 }), heading("empty-title", "A little breathing room.", mobile ? 32 : 44), text("empty-copy", "No work items match this view. Clear your filters to see the team's full queue.", 18, { color: token("muted") }), button("empty-clear", "Clear filters and show queue", { type: "reset" })], { card: true, gap: 24 })], "empty"),
    makePage(inputOptions, "error", "Queue unavailable", [brand(), stack("error-card", [text("error-tag", "QUEUE COULD NOT LOAD", 13, { color: token("accent"), fontWeight: 700 }), heading("error-title", "Let's try that again.", mobile ? 32 : 44), text("error-copy", "The queue is temporarily unavailable. Your search and status choices are still here.", 18, { color: token("muted") }), button("retry", "Try again", pageId("queue"))], { card: true, gap: 24 })], "error"),
  ];
}

export function createUiReferencePrototype(input: CreateUiReferencePrototypeOptions): UiPrototypeDocument {
  const booking = input.scenario === "booking";
  if (!booking && input.scenario !== "work-items") throw new TypeError("scenario must be booking or work-items");
  const pages = booking ? bookingPages(input) : workPages(input);
  const entryPageId = `${input.prototypeId}:${booking ? "discover" : "queue"}`;
  const document: UiPrototypeDocument = {
    schemaVersion: 1, kind: "ui", prototypeId: input.prototypeId,
    name: booking ? "Still Studio — service booking" : "Fieldnotes — work review",
    preset: input.preset,
    defaultViewport: input.preset === "mobile" ? { width: 390, height: 844 } : { width: 1440, height: 900 },
    pageOrder: pages.map((page) => page.id), pages: Object.fromEntries(pages.map((page) => [page.id, page])),
    createdAt: input.now, updatedAt: input.now,
    experience: {
      version: 1, platform: input.preset === "mobile" ? "mobile-web" : "web", layout: "responsive", language: "en",
      tokens: {
        canvas: booking ? "#f7f6f2" : "#f4f6fa", surface: "#ffffff", text: "#17252b", muted: "#53616a",
        accent: booking ? "#235747" : "#2446a8", "accent-soft": booking ? "#e8efe8" : "#eaf0ff",
        "on-accent": "#ffffff", border: "#738179", font: "Inter, system-ui, sans-serif",
      },
      brief: {
        originalPrompt: booking ? "Design a calm service-booking experience from discovery through date, time, contact details, and confirmation, including recovery." : "Design a work-item queue with search, filtering, review details, an actionable decision, and clear result and recovery states.",
        audience: booking ? "People booking their first one-to-one wellbeing session." : "Product team members reviewing work before a release.",
        primaryTask: booking ? "Find a session, choose a time, and confirm a booking." : "Find a work item, review its context, and record a decision.",
        artDirection: booking ? "Quiet editorial design: warm paper, forest green, generous spacing, human copy." : "Focused editorial workspace: cool paper, cobalt accents, strong hierarchy, calm information density.",
        assumptions: [`Canvas reference scenario: ${input.scenario}.`, "Original reference content; a demonstration scenario, not a chosen user business.", "Tokens are resolved local values; no project design-system revision is claimed.", "All data and actions are browser-local simulations; no business backend or notification service is connected.", "Mobile targets mobile Web in a browser; native iOS and Android device behavior has not been validated.", "Loading, empty, and error reference pages can be selected in the prototype review toolbar."],
      },
      flows: booking ? [{ name: "Book a studio visit", entryPageId, completionPageId: `${input.prototypeId}:success` }] : [
        { name: "Record a launch review", entryPageId, completionPageId: `${input.prototypeId}:result` },
        { name: "Review accessibility findings", entryPageId, completionPageId: `${input.prototypeId}:accessibility-result` },
        { name: "Confirm a support handoff", entryPageId, completionPageId: `${input.prototypeId}:handoff-result` },
      ],
      initialState: booking ? { bookingDate: "", bookingSlot: "", bookingName: "", bookingEmail: "", bookingNote: "" } : { search: "", filter: "all", reviewDecision: "", reviewNote: "", accessibilityDecision: "", accessibilityNote: "", handoffOwner: "", handoffNote: "" },
    },
  };
  validatePrototypeArtifactDocument(document);
  return document;
}
