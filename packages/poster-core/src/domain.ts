// Domain exports preserve the source schemas and operations. UniDocs Host and
// Operator entry points are deliberately not part of this package.
export * from "./upstream/model.js";
export * from "./upstream/validation.js";
export * from "./upstream/operations.js";
export * from "./upstream/template.js";
export * from "./upstream/native.js";
export * from "./upstream/contract.js";
export * from "./upstream/text-compositions.js";
export * from "./upstream/vector-icons.js";
export * from "./upstream/migrations.js";
export * from "./upstream/snapshot-budget.js";
export * from "./upstream/rich-text.js";
export * from "./upstream/paint.js";
export * from "./upstream/path-geometry.js";
export * from "./upstream/resources.js";
export type { OutlineCommand, TextBounds, LayoutDiagnostic, LayoutPath, TextLayout } from "./upstream/text-layout/types.js";
export { graphemeBoundaries, UNICODE_SEGMENTATION_VERSION } from "./upstream/text-layout/unicode.js";
export * from "./upstream/template-application.js";
export * from "./upstream/template-assets.js";
export * from "./upstream/builtin-font-assets.js";
export * from "./upstream/image-header.js";
export * from "./upstream/visible-elements.js";
export * from "./upstream/working-copy-identity.js";
export * from "./upstream/agent-check.js";
export * from "./upstream/merge-v4.js";
