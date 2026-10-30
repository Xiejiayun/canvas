# Source and adaptation record

- Source repository: `C:/workspace/scene`, commit
  `a01b663a4083b8d2de67855de0c3e7cfb3182dc7`.
- Source package: `packages/doctype-scene` (`0.1.0`, private).
- Additional source: `packages/view-scene/src/archive.ts` and the matching
  engine, budget, GLB, archive tests and generated fixtures.
- The source runtime and copied tests were clean at extraction. The source
  working tree contained edited project guidance/design/release/test documents
  and untracked prototype-roadmap/geometry probes; none of those unpublished
  prototype features is included here. The source repository was not modified.
- Original file SHA-256 values are recorded in `upstream-source.json` so a
  reviewer can distinguish unchanged domain code from the Canvas adaptation.

## Deliberate adaptations

1. Replace UniDocs protocol/SValue/SBlob dependencies with Canvas
   `ArtifactResourceRef` and standalone `cborg` encoding.
2. Keep the original domain document and operation fields; resource references
   use the explicit Canvas shape and are validated against the raw GLB checksum,
   media type and size. Canvas hashes raw bytes; upstream SBlob's tagged digest
   is intentionally not accepted as a Canvas resource hash.
3. Give serialized snapshots and local drafts distinct Canvas version markers.
   Preserve the portable Scene ZIP v1 interchange format and pending-upload
   semantics rather than pretending old private snapshot references are valid.
4. Preserve canonical CBOR domain byte accounting and all static-scene limits.
   The new resource-map encoding has a different byte cost from SBlob tags.
5. Remove Host/network/renderer requirements from the archive code. Host access
   remains an injected callback; resource authorization is never inferred from
   knowing a hash.
6. Preserve upstream behavioral test assertions and adapt only their package,
   codec and resource-reference boundaries. New tests cover the Canvas boundary.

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
| `@societas/blob-store-contracts` | workspace | Canvas repository terms |

The desk sample contains only numeric primitive/material/light data. The GLB
fixtures are generated from fixed vertices and PBR values by the upstream
`tests/generate-fixtures.mjs`; they do not contain downloaded models or textures.
This statement describes their source, not a new license declaration.
