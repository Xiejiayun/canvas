import type { UiPrototypeDocument } from "@societas/prototype-artifacts";

/** Exact provider wire shape, including required null fields in strict objects. */
export function referenceProviderResponse(document: UiPrototypeDocument) {
  const experience = document.experience!;
  return {
    name: document.name, preset: document.preset,
    experience: {
      ...experience, language: experience.language ?? null, designSystemRevisionId: experience.designSystemRevisionId ?? null,
      tokens: Object.entries(experience.tokens).map(([name, value]) => ({ name, value })),
      initialState: Object.entries(experience.initialState ?? {}).map(([key, value]) => ({ key, value })),
      flows: experience.flows.map((flow) => ({ name: flow.name, entryPageKey: flow.entryPageId, completionPageKey: flow.completionPageId })),
    },
    pages: document.pageOrder.map((pageId) => {
      const page = document.pages[pageId]!;
      return {
        key: page.id, name: page.name, width: page.width, height: page.height, state: page.state ?? null,
        nodes: Object.values(page.nodes).map((node) => {
          const base = {
            key: node.id, type: node.type, parentKey: node.parentId ?? null, x: node.x, y: node.y, width: node.width, height: node.height,
            presentation: node.presentation === undefined ? null : Object.fromEntries(["background", "color", "borderColor", "radius", "fontSize", "fontFamily", "fontWeight", "lineHeight", "align"].map((key) => [key, node.presentation?.[key as keyof NonNullable<typeof node.presentation>] ?? null])),
            visibleWhen: node.visibleWhen ?? null,
          };
          if (node.type === "container") return { ...base, layout: node.layout, fill: node.fill ?? null, gap: node.gap ?? null, padding: node.padding ?? null };
          if (node.type === "text") return { ...base, text: node.text, fontSize: node.fontSize, color: node.color ?? null };
          if (node.type === "input") return { ...base, placeholder: node.placeholder, label: node.label ?? null, inputType: node.inputType ?? null, fieldName: node.fieldName ?? null, formId: node.formId ?? null, required: node.required ?? null, helpText: node.helpText ?? null, options: node.options ?? null };
          if (node.type === "image") return { ...base, alt: node.alt };
          const action = node.action === undefined ? null : node.action.type === "submit"
            ? { type: "submit", formId: node.action.formId, successPageKey: node.action.successPageId }
            : node.action.type === "reset" ? { type: "reset", formId: node.action.formId ?? null } : node.action;
          return { ...base, label: node.label, navigateToPageKey: node.navigateToPageId ?? null, action };
        }),
      };
    }),
  };
}

export function generatedExperienceFixture() {
  const text = (key: string, copy: string, y: number) => ({ key, type: "text", parentKey: "root", x: 40, y, width: 800, height: 80, text: copy, fontSize: 24, color: null, presentation: { color: "token:ink" } });
  const button = (key: string, label: string, y: number, destination: string | null, action: unknown = null) => ({ key, type: "button", parentKey: "root", x: 40, y, width: 240, height: 48, label, navigateToPageKey: destination, action, presentation: { background: "token:accent", color: "token:onAccent" } });
  const root = () => ({ key: "root", type: "container", parentKey: null, x: 0, y: 0, width: 1280, height: 800, layout: "vertical", fill: null, gap: 24, padding: 40, presentation: { background: "token:surface" } });
  return {
    name: "Community sessions", preset: "web",
    experience: {
      version: 1, platform: "web", layout: "responsive", language: "en", designSystemRevisionId: null,
      tokens: [{ name: "surface", value: "#ffffff" }, { name: "ink", value: "#172033" }, { name: "accent", value: "#4338ca" }, { name: "onAccent", value: "#ffffff" }],
      brief: { originalPrompt: "Model altered prompt", audience: "Local residents (inferred)", primaryTask: "Book a community session", artDirection: "Calm editorial typography and indigo actions (inferred)", assumptions: ["A browser booking simulation is sufficient; no payment is requested."] },
      flows: [{ name: "Book a session", entryPageKey: "discover", completionPageKey: "success" }],
      initialState: [{ key: "query", value: "" }],
    },
    pages: [
      { key: "discover", name: "Discover", width: 1280, height: 800, state: "normal", nodes: [root(), text("title", "Time for something new", 40), text("intro", "Join a session with your community.", 144), button("book", "Book a session", 248, "booking")] },
      { key: "booking", name: "Your details", width: 1280, height: 800, state: "normal", nodes: [root(), text("title", "Tell us where to send your confirmation", 40),
        { key: "email", type: "input", parentKey: "root", x: 40, y: 144, width: 440, height: 64, placeholder: "you@example.com", label: "Email address", inputType: "email", fieldName: "email", formId: "booking", required: true, helpText: "Used only for this local prototype.", options: null },
        button("confirm", "Confirm booking", 240, null, { type: "submit", formId: "booking", successPageKey: "success" }), button("back", "Back", 312, null, { type: "back" }), button("clear", "Clear details", 384, null, { type: "reset", formId: "booking" })] },
      { key: "success", name: "Booking confirmed", width: 1280, height: 800, state: "success", nodes: [root(), text("title", "You have a place", 40), text("summary", "This is a local simulation. No booking was sent.", 144), button("again", "Browse more sessions", 248, "discover")] },
    ],
  };
}
