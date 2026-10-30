# Poster core for Canvas

This package extracts the original editable Poster domain from source commit
`8627c60533f3f093eb3e5f4409a0fa9f902db9ac`. It preserves v1–v4 documents,
multi-page ownership trees, rich text and arc text, paths, gradients, templates,
font admission, the deterministic text engine, native `.poster` files and the
three-way merge kernel. It is not a replacement model or a flattened image editor.

## Source boundary

`src/upstream/` originates from Git-object bytes at the pinned commit.
`upstream-manifest.json` records original paths and SHA-256 values for every
imported source, asset, notice, fixture and regression suite. Fourteen source/test
files have explicit, reversible Canvas lint adaptations recorded by
`scripts/upstream-adaptations.mjs`: omitted destructuring fields, constant bindings,
equivalent control-character checks, an equal IEEE double literal, and ambient
type inclusion through project configuration. Original and integrated hashes are
distinct; imported assertions remain unchanged. Other test changes only adapt
module/resource paths. `pnpm verify:source` checks integrated hashes and replays
each declared adaptation, including its pre-adaptation hash, without requiring the
original repository. The one-time importer refuses to overwrite an extraction.

Package-local `.gitattributes` disables Git newline conversion for the imported
paths, including text fixtures and notices. This preserves their exact bytes and
SHA-256 values on fresh Windows checkouts with `core.autocrlf=true`; it does not
normalize source files or weaken hash verification. Keep these attributes with
the extraction when moving it to another repository.

This is a compiled package boundary. Public exports resolve to ignored `dist/`
JavaScript and declarations, never to the upstream TypeScript. `build` first checks
the extracted domain with its original strict compiler semantics and ES2024 library
declarations, then emits the domain and text engine. The Canvas facade imports only
that declaration boundary via `#poster-domain`; it independently inherits Canvas's
`strict` and `noUncheckedIndexedAccess` with ES2023 library declarations. The
upstream implementation is **not** claimed to pass `noUncheckedIndexedAccess`.
Its newer string API implementation details do not leak into consumer typechecks.

`build`, `typecheck` and `test` rebuild this boundary from source. Installation
does not compile it: Docker dependency-cache stages have only package manifests,
and the Browser Runner/MCP workspaces do not include Poster. Root consumer commands
explicitly run `pnpm artifacts:prepare`; when running a consumer package directly,
run that command first, including fresh checkouts without `dist/`. After compiling,
Docker refreshes injected workspace copies before building and deploying consumers.
The build verifies source
hashes and typechecks both compilation units; it does not skip diagnostics or
require committed generated files. Imported regression tests retain the source's
original strict compiler configuration in `tsconfig.tests.json`.

The source checkout was dirty when inspected. Its two staged domain changes
(`merge-v4.ts` and `merge-v4-types.ts`) add `reviewConflicts` to merge resolutions;
they are **not included**. The M7 View/Host/mobile changes and their incomplete
browser matrix are also excluded. No current-source or historical E2E pass claim
is made by this extraction.

No UniDocs Host, View, Operator, Agent Session, Cloudflare Durable Object or
server credentials are imported. The old Agent wrapper is excluded; its query
and operation adapter will be implemented against Canvas's candidate lifecycle.
The original pure `agent-check` and merge kernels remain available.

The published `@unidocs/protocol` and `@unidocs/svalue-codec` dependencies remain
explicit compatibility dependencies for original SBlob snapshots/schema and the
conservative CBOR snapshot-budget check called by domain operations. They do not
provide storage, authorization or a second version service. The source Worker-only
WOFF2 bundling patch is not applied here: the retained engine accepts explicitly
supplied compiled modules, and this package does not deploy a Worker. Reassess that
patch when adding a Worker bundler rather than copying the old deployment setup.

## Canvas persistence boundary

Use `PosterContent` (`format: "canvas-poster/1"`) for Canvas storage. It contains
the original draft scene and an exact resource manifest using the shared
`ArtifactResourceRef` contract from `@societas/blob-store-contracts`. Resources have
content hashes, media types and sizes; no SBlob, URL, credentials or binary bytes
are persisted in this document envelope. The format is not binary-compatible with
a UniDocs snapshot. `.poster` import/export remains the original self-contained
interchange format, with explicit version checks and full original resource bytes.

`materializePosterContent` captures the scene and bytes before asynchronous work,
validates their budgets/containers and user fonts, and calls the supplied staging
port. `hydratePosterContent` reads only captured references and verifies byte
lengths, hashes, image headers and font admission. Unknown fields, surplus/missing
resources and inconsistent references are rejected. Font admission requires the
real text engine whenever user font sources are present; absence is a failure.
Image headers are checked here; `validateImages` optionally accepts the renderer's
actual decode checks. A successful core call alone does not assert pixel validity.

**The host must** authorize every resource read/write against project/revision
scope, enforce the actual operation write set, atomically commit the revision and
Board reference, and retain resources used by drafts, candidates, undo history
and recovery records. An upload success is not a saved revision. Failed staging
must not destroy a draft's original bytes. The core cannot grant blob access.

The original source limits remain: 20 pages; 2,000 elements for v2–v4 (200 for v1);
8 group levels; 5 MiB per image; 6 MiB retained image/font bytes; 16 MiB native
files. Conservative source snapshot encoding limits also remain. This is not a
claim about total browser memory or that these limits are already suitable for
every Canvas deployment. Any replacement budget requires its own measurements.

Read legacy files without a target-version option to preserve their layout model.
`migratePosterSceneToV4` is a structural conversion only. The future editor must
preview changed text layout and obtain explicit application before replacing a
v1–v3 design; Agent execution must not silently approve this migration.

## Editor and rendering follow-up

The future `poster-editor` should reuse the original React/Konva UI, renderer and
exports. Adapt draft/revision/resource/download/location/Agent-preparation ports
instead of importing the complete UniDocs Host. Finish composition input and
commit the latest draft before fixing an Agent base revision. Browser rendering
and SVG/PDF must reuse the bundled fonts and text engine. Current core tests are
not browser rendering, PDF acceptance, real-model tests or deployment evidence.
The concrete extraction and acceptance sequence is documented in
[the editor integration plan](EDITOR_INTEGRATION.zh-CN.md).

Fonts and photography live under `assets/` so both the editor and server renderer
can load the same bytes. Original asset README files retain historical source
references; their old relative build-script links describe the upstream layout.
The asset manifests and source record remain authoritative for byte identity.
Treat the original merge kernel as a proposal generator; Canvas must validate its
current base, resource retention and permissions before accepting its result.

## Verification

From the Canvas workspace, after the root-managed dependency installation:

```powershell
pnpm --filter @societas/poster-core verify:source
pnpm --filter @societas/poster-core typecheck
pnpm --filter @societas/poster-core test
pnpm --filter @societas/poster-core build
```

The migrated suites cover original operations, resource rules, rich text, paths,
templates, deterministic glyph outlines, merge kernels and native admission. The
new tests cover Canvas resource persistence, genuine bundled images/fonts,
v1/v2/v3 native preservation, asynchronous ownership and rejection paths. Full
Host/View/Agent suites and v2/v3 whole-browser archive audits are explicitly
listed in `excludedTests`; their approximately 90 MiB of historical pixel/export
evidence is not copied or claimed as new verification. Fixed document/resource
fixtures needed for core compatibility tests are preserved.

## Licenses

Code is MIT; see `LICENSE`. The four bundled font families are SIL OFL 1.1 and
retain their original licenses. Text runtime and transitive dependency notices
remain under `assets/text-runtime/`; downstream bundles must distribute these
notices, not only this package's MIT license. Photographs retain source records:
three Canva-generated images remain subject to the applicable service terms,
while the Anna Atkins work has the documented NGA/CC0 source. Do not relabel all
assets as MIT or remove their provenance.
