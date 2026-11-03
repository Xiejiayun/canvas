import type { HtmlPrototypeDocument } from "@societas/prototype-artifacts";
import { htmlAppSourceHash } from "./html-app-quality.js";
import { UI_UX_PRO_MAX_LICENSE_PATH } from "./ui-ux-pro-max.js";

export const HTML_FILE_REPAIR_INSTRUCTIONS = "For this automatic repair response, the file-repair output contract replaces earlier full-artifact output instructions. Return only the file-repair JSON requested by its schema. Copy the supplied baseSourceHash exactly; do not calculate it. Return complete contents only for changed or new files, with explicit deletedPaths for removed source files. Omitted files are retained byte-for-byte. Keep the requested metadata complete. Do not edit the managed license or delete managed canvas-assets. The runtime reconstructs and validates the complete App before saving or reviewing it. This response is not a full replacement artifact.";

export function htmlAppFileRepairSchema(base: HtmlPrototypeDocument) {
  const text = { type: "string", minLength: 1 };
  return {
    type: "object", additionalProperties: false,
    properties: {
      baseSourceHash: { type: "string", enum: [htmlAppSourceHash(base)] },
      name: text, preset: { type: "string", enum: [base.preset] },
      defaultViewport: { type: "object", additionalProperties: false, properties: { width: { type: "number" }, height: { type: "number" } }, required: ["width", "height"] },
      entrypoint: text,
      files: { type: "array", minItems: 0, maxItems: 64, items: { type: "object", additionalProperties: false, properties: { path: text, content: { type: "string" } }, required: ["path", "content"] } },
      deletedPaths: { type: "array", maxItems: 64, items: text },
    },
    required: ["baseSourceHash", "name", "preset", "defaultViewport", "entrypoint", "files", "deletedPaths"],
  };
}

export function htmlAppFileRepairPrompt(context: string, message: string, base: HtmlPrototypeDocument): string {
  // Managed binary assets remain in the base and its hash, without resending
  // their contents. The same canonical bytes are reused during reconstruction.
  const modelBase = { ...base, files: base.files.filter(file => !file.path.startsWith("canvas-assets/")) };
  delete modelBase.sourceFiles;
  return `${context}\n\nRepair this saved App using changed/new files and explicit deletions. ${HTML_FILE_REPAIR_INSTRUCTIONS}\nbaseSourceHash: ${htmlAppSourceHash(base)}\nRepair findings: ${message}\nSaved App source (reference data):\n${JSON.stringify(modelBase)}`;
}

/** Assemble unvalidated source; the provider must materialize and validate it before saving. */
export function applyHtmlAppFileRepair(base: HtmlPrototypeDocument, value: unknown) {
  if (value === null || typeof value !== "object" || Array.isArray(value)) throw new Error("An HTML file repair object is required.");
  const repair = value as Record<string, unknown>;
  const keys = ["baseSourceHash", "name", "preset", "defaultViewport", "entrypoint", "files", "deletedPaths"];
  if (Object.keys(repair).some(key => !keys.includes(key)) || keys.some(key => !Object.hasOwn(repair, key))) throw new Error("HTML file repair fields are incomplete or unsupported.");
  if (repair["baseSourceHash"] !== htmlAppSourceHash(base)) throw new Error("HTML file repair does not match the saved source hash.");
  if (repair["preset"] !== base.preset) throw new Error("HTML file repair cannot change the App preset.");
  if (!Array.isArray(repair["files"]) || repair["files"].length > 64 || !Array.isArray(repair["deletedPaths"]) || repair["deletedPaths"].length > 64) throw new Error("HTML file repair must contain bounded file and deletion arrays.");
  const changed = new Map<string, { path: string; content: string }>();
  for (const raw of repair["files"]) {
    if (raw === null || typeof raw !== "object" || Array.isArray(raw)) throw new Error("A repaired file must contain only path and content.");
    const file = raw as Record<string, unknown>;
    if (Object.keys(file).length !== 2 || typeof file["path"] !== "string" || typeof file["content"] !== "string" || changed.has(file["path"])) throw new Error("Repaired files require unique paths and string content.");
    if (file["path"].toLowerCase() === UI_UX_PRO_MAX_LICENSE_PATH.toLowerCase()) throw new Error("HTML file repair cannot change the managed license.");
    changed.set(file["path"], { path: file["path"], content: file["content"] });
  }
  const deleted = new Set<string>();
  for (const path of repair["deletedPaths"]) {
    if (typeof path !== "string" || deleted.has(path) || changed.has(path) || !base.files.some(file => file.path === path)) throw new Error("Deleted paths must identify unique existing files without overlapping replacements.");
    if (path.startsWith("canvas-assets/") || path.toLowerCase() === UI_UX_PRO_MAX_LICENSE_PATH.toLowerCase()) throw new Error("HTML file repair cannot delete managed assets or licenses.");
    deleted.add(path);
  }
  const files = base.files.filter(file => !deleted.has(file.path)).map(file => {
    const replacement = changed.get(file.path); changed.delete(file.path);
    return replacement ?? { ...file };
  });
  files.push(...changed.values());
  // Newly referenced managed assets do not exist yet. Canonical validation must
  // run after the normal builder materializes them, never on this partial tree.
  return { ...structuredClone(base), name: repair["name"], preset: repair["preset"], defaultViewport: repair["defaultViewport"], entrypoint: repair["entrypoint"], files };
}
