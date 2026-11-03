# @societas/scene-core

Renderer-independent static Scene documents extracted from Scene commit
`a01b663a4083b8d2de67855de0c3e7cfb3182dc7`. See [SOURCE.md](SOURCE.md) and
[upstream-source.json](upstream-source.json) for the source and adaptation record.

Package-local `.gitattributes` preserves extracted source, example and fixture
bytes across Git newline settings, including Windows `core.autocrlf=true`.
It disables newline conversion rather than normalizing upstream files. The
source record retains original hashes; adapted files remain documented in
`SOURCE.md`, and fixture hashes continue to cover their exact bytes.

The full Scene v1 domain remains intact: stable node identities, a single-parent
scene tree, local TRS, meter/Y-up coordinates, groups, four primitive types,
materials, lights, GLB instances/source-node mapping, saved views, environment,
retired IDs, atomic operations, session history, location resolution and budgets.
It does not include React, Three.js rendering, UniDocs Host/Operator, model
providers, CAD, animation, skinning, or arbitrary script execution.

## Storage and host boundary

`SceneAsset.blob` is an `ArtifactResourceRef` from
`@societas/blob-store-contracts`, or `null` while local bytes await upload. The
reference contains `kind: "canvas-resource"`, the normalized `sha256:` hash of
the raw resource bytes, media type and byte length. It is metadata, not permission to read. The
host must authorize project/revision ownership before resolving it and must
verify the actual GLB bytes with `verifyAssetBytes`/`verifyDocumentAssets`.
The raw GLB `sha256` remains an unprefixed checksum; core validation requires
`blob.hash === "sha256:" + sha256`. This differs from upstream UniDocs SBlob's
tagged storage digest. Neither form of the checksum grants resource access.

Human and AI changes use `applyOperations`; each batch validates a copy and
returns the next document only after all operations succeed. The host remains
responsible for document authorization, AI selection scope, version-baseline
checks, atomic revision commits, and cancellation. The core's `readOnly` option
is an additional guard, not a substitute for host authorization.

`snapshotToValue`/`snapshotFromValue` validate persisted plain-data documents;
pending assets are rejected. `encodeSnapshot`/`decodeSnapshot` use canonical
RFC 8949 CBOR with a `canvas-scene-snapshot`, version `1` envelope. They **do not**
read or emit UniDocs SValue snapshots. Old unwrapped snapshots and CBOR tags
(including SBlob) are rejected. Use a native Scene ZIP to exchange documents.

The domain retains the original 1 MiB canonical-CBOR document budget, independent
of JSON escaping and the fixed wire envelope. Resource descriptors are now
explicit maps rather than compact SBlob tags, so their encoded sizes differ;
this is a format change, not byte-for-byte SValue compatibility. Scene's node,
triangle, asset-byte, decoded-texture, light and shadow-light limits are retained.
JSON transport hosts must enforce their own wire limits without lowering the
domain budget merely because Unicode/control characters expand in JSON.

## Portable files and drafts

`exportNative`/`importNative` retain the original Scene ZIP v1 format:
`manifest.json`, `scene.json`, and `assets/<raw-sha256>.glb`. Every referenced GLB
is verified. Export replaces private references with package-local file entries;
import restores `blob: null` so the destination host uploads and authorizes the
assets anew. It preserves scene structure, identity, materials, lights and views,
but it does not carry UniDocs discussions or version history.

`encodeDraft`/`decodeDraft` use a distinct `canvas-scene-draft` v1 manifest. They
preserve Canvas resource descriptors and pending local bytes; missing pending
files are reported for explicit recovery. UniDocs private draft files are
rejected instead of relabeling their hashes as Canvas resources. The original
8 MiB uncompressed draft and 16 MiB download/archive limits remain in force.
Draft ZIP entry timestamps use the fixed local ZIP epoch (1980-01-01), so
recapturing an unchanged document and pending bytes preserves the exact draft
bytes. Existing v1 drafts with capture-time timestamps remain readable.

GLB input is the original self-contained static PBR subset: external URIs,
extensions (including compression), animation, skinning, morph targets,
sparse accessors and unsupported geometry/texture layouts are rejected.
The core parses and verifies GLB; PNG/GLB rendering/export belongs to an editor
or rendering worker and is not implemented by this package.

## Validation

From the Canvas workspace, after installing its locked dependencies:

```powershell
pnpm --filter @societas/scene-core typecheck
pnpm --filter @societas/scene-core test
```

The migrated engine, budget, GLB and archive tests retain their behavioral
assertions. Codec/resource assertions explicitly target the new Canvas format.
These are package-level checks, not browser, GPU, Host, AI, or deployment evidence.
