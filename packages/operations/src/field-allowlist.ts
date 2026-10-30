// Type-specific field allowlists for UpdateElementFieldsOperation (DESIGN.md
// §7.1.1). Arbitrary JSON Patch is forbidden. Unknown elements are read-only:
// no field updates are allowed through this path (§6.3, invariant §20.9).

const COMMON_FIELDS = ["opacity", "visible", "locked", "bookmarked"] as const;

const FIELD_ALLOWLIST: Record<string, readonly string[]> = {
  shape: [...COMMON_FIELDS, "shape", "fill", "stroke", "strokeWidth", "width", "height"],
  text: [...COMMON_FIELDS, "text", "fontFamily", "fontSize", "color", "width", "height"],
  image: [...COMMON_FIELDS, "width", "height"],
  frame: [...COMMON_FIELDS, "name", "width", "height", "clipContent", "collapsed"],
  group: [...COMMON_FIELDS],
  diagram: [...COMMON_FIELDS, "width", "height"],
  ui: [...COMMON_FIELDS, "width", "height"],
  video: [...COMMON_FIELDS, "width", "height"],
  model3d: [...COMMON_FIELDS, "width", "height"],
  poster: [...COMMON_FIELDS, "width", "height"],
  // unknown: intentionally absent — no updatable fields.
};

export function allowedFieldsFor(type: string): readonly string[] | undefined {
  return FIELD_ALLOWLIST[type];
}
