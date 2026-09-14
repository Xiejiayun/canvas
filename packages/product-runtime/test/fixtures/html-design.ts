import type { HtmlAppDesignBrief } from "../../src/html-app-design.js";

export function htmlDesignBriefFixture(overrides: Partial<HtmlAppDesignBrief> = {}): HtmlAppDesignBrief {
  return { purpose: "prototype", audience: "Community members booking a local class on their phone.", primaryTask: "Choose a suitable class and see an honest local booking confirmation.",
    informationHierarchy: ["Class and availability", "Date and attendee details", "Booking confirmation"],
    visualDirection: "Use a compact readable timetable, clear sans-serif labels and the supplied brand colors. Emphasize availability and the selected action; retain the existing visual identity during edits.",
    responsiveStrategy: "Reflow the timetable into readable rows on a phone and keep the primary booking action reachable without covering content.",
    criticalStates: ["Available classes and selection", "Invalid attendee details", "Booking confirmation and return to the selected class"], ...overrides };
}

export function isHtmlDesignRequest(body: Record<string, unknown>): boolean {
  return (body["text"] as { format?: { name?: string } } | undefined)?.format?.name === "canvas_html_design_brief"
    || (body["response_format"] as { json_schema?: { name?: string } } | undefined)?.json_schema?.name === "canvas_html_design_brief";
}
