// Reproducible, semantic-preserving adaptations to Canvas lint rules. Original
// source hashes remain in upstream-manifest.json; no source assertion is removed.
const rules = [
  {
    id: "explicit-omitted-snapshot-blob",
    paths: ["src/upstream/model-v1.ts", "src/upstream/model-v2.ts", "src/upstream/model-v3.ts"],
    before: "([id, { blob: _blob, ...asset }]) => [id, asset]",
    after: "([id, { blob: _blob, ...asset }]) => { void _blob; return [id, asset]; }", count: 1,
  },
  {
    id: "explicit-omitted-v4-snapshot-blobs", paths: ["src/upstream/model.ts"],
    before: "([id, { blob: _blob, ...metadata }]) => [id, metadata]",
    after: "([id, { blob: _blob, ...metadata }]) => { void _blob; return [id, metadata]; }", count: 2,
  },
  {
    id: "equal-ieee-double-literal", paths: ["src/upstream/text-layout/deterministic-trig.ts"],
    before: "const TWO_OVER_PI = 0.63661977236758134308;",
    after: "const TWO_OVER_PI = 0.6366197723675814;", count: 1,
  },
  {
    id: "equivalent-font-name-control-check", paths: ["src/upstream/text-layout/font-inspection.ts"],
    before: "/[\\u0000-\\u001f\\u007f]/.test(value)",
    after: "Array.from(value).some(character=>{const code=character.charCodeAt(0);return code<32||code===127;})", count: 1,
  },
  {
    id: "ambient-types-from-project-configuration",
    paths: ["src/upstream/text-layout/layout.ts", "src/upstream/text-layout/scalar-bidi.ts"],
    before: "/// <reference path=\"./vendor-types.d.ts\" />\n",
    after: "// Ambient vendor types are included by this package's TypeScript projects.\n", count: 1,
  },
  {
    id: "equivalent-hard-break-escapes", paths: ["src/upstream/text-layout/layout.ts"],
    before: "[\\n\\r\\u000b\\u000c\\u0085\\u2028\\u2029]",
    after: "[\\n\\r\\v\\f\\u0085\\u2028\\u2029]", count: 1,
  },
  {
    id: "remove-unused-run-style-read", paths: ["src/upstream/text-layout/layout.ts"],
    before: "const group=logicalGroups[index],style=element.runs[group.runIndex].style;",
    after: "const group=logicalGroups[index];", count: 1,
  },
  {
    id: "constant-previous-boundary", paths: ["src/upstream/text-layout/layout.ts"],
    before: "let previous=lowerBound(boundaries,to)-1,word=-1;",
    after: "const previous=lowerBound(boundaries,to)-1;let word=-1;", count: 1,
  },
  {
    id: "native-exports-bind-after-instantiation", paths: ["src/upstream/text-layout/native-hb.ts"],
    before: "  let native: NativeExports;\n",
    after: "  // Bind native exports after module instantiation, before native constructors.\n", count: 1,
  },
  {
    id: "native-exports-before-constructors", paths: ["src/upstream/text-layout/native-hb.ts"],
    before: "  native = instance.exports as NativeExports;",
    after: "  // The bundled module has no start section; constructors run after this binding.\n  const native = instance.exports as NativeExports;", count: 1,
  },
  {
    id: "explicit-omitted-image-blend", paths: ["src/upstream/validation-v4.ts"],
    before: "const { blendMode: _blend, ...image } = e; validateV2Element",
    after: "const { blendMode: _blend, ...image } = e; void _blend; validateV2Element", count: 1,
  },
  {
    id: "explicit-omitted-test-path-fields", paths: ["test/upstream/merge-v4-capacity.test.ts"],
    before: "const { kind: _kind, cornerRadius: _corner, ...common } = shape();",
    after: "const { kind: _kind, cornerRadius: _corner, ...common } = shape(); void _kind; void _corner;", count: 2,
  },
  {
    id: "explicit-omitted-test-shape-fields",
    paths: ["test/upstream/merge-v4-resources.test.ts", "test/upstream/merge-v4-test-support.ts"],
    before: "const { kind: _kind, fill: _fill, stroke: _stroke, strokeWidth: _strokeWidth, cornerRadius: _cornerRadius, ...base } = shape(id);",
    after: "const { kind: _kind, fill: _fill, stroke: _stroke, strokeWidth: _strokeWidth, cornerRadius: _cornerRadius, ...base } = shape(id); void _kind; void _fill; void _stroke; void _strokeWidth; void _cornerRadius;", count: 1,
  },
  {
    id: "explicit-omitted-icon-name", paths: ["test/upstream/vector-icons.test.ts"],
    before: "({ name: _name, ...element }) => element",
    after: "({ name: _name, ...element }) => { void _name; return element; }", count: 1,
  },
];

export function adaptUpstream(path, bytes) {
  const selected = rules.filter(rule => rule.paths.includes(path));
  if (!selected.length) return { bytes, adaptations: [] };
  let source = bytes.toString("utf8");
  for (const rule of selected) {
    const count = source.split(rule.before).length - 1;
    if (count !== rule.count) throw new Error(`Unexpected source for ${path}: ${rule.id} (${count} matches)`);
    source = source.replaceAll(rule.before, rule.after);
  }
  return { bytes: Buffer.from(source), adaptations: selected.map(rule => rule.id) };
}

export function restoreUpstream(path, bytes) {
  const selected = rules.filter(rule => rule.paths.includes(path));
  if (!selected.length) return { bytes, adaptations: [] };
  let source = bytes.toString("utf8");
  for (const rule of [...selected].reverse()) {
    const count = source.split(rule.after).length - 1;
    if (count !== rule.count) throw new Error(`Unexpected adaptation for ${path}: ${rule.id} (${count} matches)`);
    source = source.replaceAll(rule.after, rule.before);
  }
  return { bytes: Buffer.from(source), adaptations: selected.map(rule => rule.id) };
}
