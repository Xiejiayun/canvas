import { HTML_DESIGN_ICON_PATHS } from "./html-design-assets-data.js";

/** A concise starting point for selection; the full catalog remains searchable in tool workspaces. */
export const HTML_DESIGN_ICON_GROUPS = {
  "Navigation and layout": ["house", "layout-dashboard", "panels-top-left", "panel-left", "menu", "chevron-down", "chevron-left", "chevron-right", "arrow-left", "arrow-right", "arrow-up-right", "compass"],
  "Actions and tools": ["search", "list-filter", "sliders-horizontal", "settings-2", "plus", "x", "check", "pencil", "trash-2", "copy", "download", "upload", "share-2", "external-link", "undo-2", "redo-2", "ellipsis"],
  "Files and work": ["folder", "folder-open", "file-text", "files", "file-image", "file-code-corner", "archive", "paperclip", "clipboard", "clipboard-check", "cloud-download", "save"],
  "Status and security": ["circle-check", "circle-x", "circle-alert", "triangle-alert", "info", "circle-question-mark", "loader-circle", "lock", "lock-open", "shield-check", "shield-alert", "key-round", "eye", "eye-off"],
  "People and communication": ["user-round", "users-round", "contact", "mail", "mailbox", "message-circle", "messages-square", "bell", "bell-off", "phone", "phone-call", "video", "mic", "log-in", "log-out"],
  "Time and scheduling": ["calendar-days", "calendar-check", "calendar-plus", "calendar-clock", "clock-3", "alarm-clock", "timer", "history"],
  "Commerce and analytics": ["shopping-bag", "shopping-cart", "shopping-basket", "credit-card", "wallet", "banknote", "receipt-text", "badge-percent", "chart-column", "chart-line", "chart-pie", "chart-no-axes-combined", "trending-up"],
  "Travel and logistics": ["map-pin", "map", "route", "navigation", "package", "package-check", "package-search", "warehouse", "truck", "ship", "plane", "train-front", "car", "bike", "footprints"],
  "Health and wellbeing": ["stethoscope", "heart-pulse", "hospital", "pill", "syringe", "activity", "dumbbell", "hand-heart", "accessibility"],
  "Learning and technology": ["book-open", "graduation-cap", "notebook-pen", "library", "lightbulb", "flask-conical", "code-xml", "terminal", "bug", "git-branch", "database", "server", "cpu", "monitor", "smartphone", "wifi", "globe"],
  "Media and saved items": ["camera", "image", "music", "headphones", "volume-2", "play", "pause", "skip-forward", "heart", "star", "bookmark", "bookmark-check"],
  "Food and outdoors": ["coffee", "utensils", "chef-hat", "cooking-pot", "sun", "moon", "cloud", "cloud-rain", "leaf", "trees", "flower-2", "dog", "paw-print"],
} as const satisfies Record<string, readonly (keyof typeof HTML_DESIGN_ICON_PATHS)[]>;

export const HTML_DESIGN_ICON_SHORTLIST = Object.entries(HTML_DESIGN_ICON_GROUPS)
  .map(([purpose, names]) => `- ${purpose}: ${names.join(", ")}.`).join("\n");

export const HTML_DESIGN_ICON_NAMES = Object.keys(HTML_DESIGN_ICON_PATHS).sort().join("\n");

export const HTML_DESIGN_ICON_CATALOG = `Lucide portable SVG icon catalog\nUse the exact names below as canvas-assets/icons/NAME.svg. Search by concept or name with native grep/view; use the closest truthful meaning, not a guessed filename. This is reference data, not App source.\n\n${HTML_DESIGN_ICON_SHORTLIST}\n\nAll available names (${Object.keys(HTML_DESIGN_ICON_PATHS).length}):\n${HTML_DESIGN_ICON_NAMES}\n`;
