/**
 * Browser-safe lightweight entry point for @societas/prototype-artifacts.
 * NEVER imports acorn, parse5, postcss, or postcss-value-parser
 * (excludes html-sources.ts, html-content-edit.ts, html-script-references.ts,
 * html-renderer.ts, validation.ts, generator.ts, html-demo.ts, ui-reference-prototypes.ts, ui-renderer.ts).
 */
export type * from "./contracts.js";
export * from "./device-frames.js";
export * from "./diagram-types.js";
export * from "./diagram-svg.js";
export * from "./diagram-templates.js";
export * from "./ui-presentation.js";
export * from "./ui-quality.js";
export {
  PrototypeArtifactValidationError,
  MAX_HTML_APP_FILES,
  MAX_HTML_APP_BYTES,
  parseHtmlAppPurpose,
  validateGeneratedSourceFiles,
  validatePrototypeArtifactDocumentLight,
} from "./light-validation.js";
