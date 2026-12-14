# Source and adaptation record

- Source repository: [Digital-Artifact-MoE/scene](https://github.com/Digital-Artifact-MoE/scene),
  the pinned commit recorded in `upstream-source.json` (main at `20d8a24`).
- Source package: `packages/doctype-scene` (`0.1.0`, private).
- Additional source: `packages/view-scene/src/archive.ts` and the matching
  engine, budget, GLB, archive tests and generated fixtures.
- Extraction reads pinned Git objects and
  includes the complete v1–v10 core and its runtime-independent domain tests.
  The source repository working tree was not modified.
- Original file SHA-256 values are recorded in `upstream-source.json` so a
  reviewer can distinguish unchanged domain code from the Canvas adaptation.

## Deliberate adaptations

1. Replace UniDocs protocol/SValue/SBlob dependencies with Canvas
   `ArtifactResourceRef` and standalone `cborg` encoding.
2. Keep the original versioned domain document and operation fields; resource references
   use the explicit Canvas shape and are validated against the raw GLB checksum,
   media type and size. Canvas hashes raw bytes; upstream SBlob's tagged digest
   is intentionally not accepted as a Canvas resource hash.
3. Give serialized snapshots and local drafts distinct Canvas version markers.
   Preserve the portable Scene ZIP v1 interchange format and pending-upload
   semantics rather than pretending old private snapshot references are valid.
4. Preserve canonical CBOR domain byte accounting and all scene/geometry limits.
   The new resource-map encoding has a different byte cost from SBlob tags.
5. Remove Host/network/renderer requirements from the archive code. Host access
   remains an injected callback; resource authorization is never inferred from
   knowing a hash.
6. Preserve upstream behavioral test assertions and adapt only their package,
   codec and resource-reference boundaries. New tests cover the Canvas boundary.
7. Keep Canvas's deterministic draft ZIP timestamps and snapshot/draft envelopes.
   Domain documents v1–v10 use the existing Canvas envelope version 1; importing
   a portable archive never implicitly upgrades its document version.
8. Retain the source's JSCAD 2.13.0 budget patch through workspace
   `patchedDependencies`. It bounds cumulative Boolean work, nodes, fragments,
   vertices and slots. An unpatched JSCAD package is not compatible.
9. The 64 legacy schema fingerprints in the migrated space regression record
   the reviewed Canvas dialect and resource descriptor adaptations. Upstream
   originals remain identified by their source hashes. Numerical, topology,
   migration, allocation-budget and atomicity assertions are preserved.
10. Keep upstream `tests/vitest.config.ts`'s two-worker limit for CPU-bound
    geometry tests. Canvas runs package test commands concurrently through pnpm;
    bounding this nested pool prevents contention without changing test/hook
    timeouts, geometry budgets or assertions.
11. Sync the upstream editing-performance changes without changing document
    schemas or tessellation: previews reuse one assembly evaluation and index
    descendant locks once; extrusion consumers share equal source/height meshes
    within one evaluation. Public compilation and persisted operations still
    perform authoritative validation, including per-consumer geometry budgets.
    Compile options omit an unset `rigidDelta` for Canvas consumers using
    `exactOptionalPropertyTypes`, while never forwarding renderer assembly data.
12. Shared example archives may supply replacement scene JSON. This input still
    passes the existing structure, manifest, hash and asset-metadata checks;
    imported assets remain pending destination-host authorization. Preserve
    Canvas's captured-document export behavior during asynchronous host reads.
13. Canvas adds `profile-solid.ts` to compile seven bounded profile shapes into
    existing sketch and extrusion operations. `previewSketchExtrusion` uses the
    same sketch evaluator and triangulator. The preview does not replace normal
    operation validation, topology checks, cumulative limits or export audits.

The earlier Canvas archive and legacy tests originated at `a01b663` and remain
adapted in place. Their resource authorization, archive integrity, canonical
codec, deterministic draft and pending-upload regression coverage is retained.
Two pure geometry fixtures originally in upstream `tests/scene-operator` are
copied into `test/doctype-scene` to support the core's independent assembly
review probes; no Operator runtime or network harness is included.

## Ownership and third-party notices

No repository LICENSE/COPYING/NOTICE file or root/package `license` declaration
was found in the Scene source at this commit. This internal extraction follows
the user's authorization to integrate their workspaces. It does not declare
upstream Scene code to be MIT or grant additional distribution rights; the
source ownership/authorization record must be resolved before external reuse.

Runtime dependencies keep their respective licenses:

| Dependency | Pinned version | Declared license |
| --- | --- | --- |
| `cborg` | 6.1.3 | Apache-2.0 |
| `fflate` | 0.8.2 | MIT |
| `gl-matrix` | 3.4.4 | MIT |
| `earcut` | 3.0.2 | ISC |
| `@jscad/modeling` | 2.13.0, patched | MIT |
| `@societas/blob-store-contracts` | workspace | Canvas repository terms |

`LICENSE.earcut` is an unchanged copy of Earcut 3.0.2's package `LICENSE`
(ISC, Copyright 2024 Mapbox). The complete notice is also a retained
`/*! @license */` comment next to its import in `src/sketches.ts`, so browser
minification carries the required copyright, permission and warranty text.
The JSCAD MIT notice is retained in `src/boolean-kernel.ts` in the same form.

The desk sample contains only numeric primitive/material/light data. The GLB
fixtures are generated from fixed vertices and PBR values by the upstream
`tests/generate-fixtures.mjs`; they do not contain downloaded models or textures.
This statement describes their source, not a new license declaration.
