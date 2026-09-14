import type { HtmlAppDesignBrief } from "../../src/html-app-design.js";

export const htmlAppDesignFixture: HtmlAppDesignBrief = {
  purpose: "prototype",
  audience: "People booking a local community session on their phone or laptop.",
  primaryTask: "Choose an available session and see a clear local booking confirmation.",
  informationHierarchy: ["Session purpose and date", "Availability and booking action", "Confirmation and next useful action"],
  visualDirection: "A focused contemporary interface with a compact type scale, clear blue action color, restrained borders and a flexible list layout suited to quick booking; no decorative hero is needed.",
  responsiveStrategy: "Keep the booking action next to availability; reflow details into one column on phones with readable labels and unobscured controls.",
  criticalStates: ["Book a session and see the matching confirmation", "Return to selection and verify changed details are reflected"],
};
