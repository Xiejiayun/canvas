# Editable artifact contracts

`artifactId` identifies content, `revisionId` identifies an immutable version, and
`placementId` identifies one Board element. Several placements may pin different
revisions of the same artifact. An artifact's current head does not change those
pins automatically.

## Placement mutation protocol v1

`POST /api/projects/:projectId/placement-mutations?boardId=:boardId` requires an
explicit Board, an authenticated editor, a stable `mutationId`, and a UTC
`clientTimestamp`. The request union is `PlacementMutation` in
`src/placement-mutations.ts`; unknown fields are rejected. Transport capabilities
remain in `x-canvas-artifact-capabilities` and cannot be granted by body fields.

| Operation | Content effect | Board effect |
| --- | --- | --- |
| `place` | Read an existing revision | Create a new placement |
| `pin` | Read another revision of the same artifact | Change only the selected pin |
| `update` | None | Change selected geometry, lock or bookmark fields |
| `remove` | Retain artifact and revision history | Remove one placement |
| `save` | Append a kept revision to the current head | Repin one placement |
| `restore` | Append an exact copy of the source with restore provenance | Repin one placement |
| `fork` | Create an independent artifact and first revision with fork provenance | Create a new placement |

Existing placement mutations require `target: {placementId, artifactId,
revisionId, elementRevision}`. Save and Restore also require
`expectedHeadRevisionId`. Save rejects historical pins; fork before editing them.
An unchanged Save records an idempotent result without a new revision or Board
transaction. Restore from the current head only repins the target if necessary.
Restore from any other revision appends a new version even when its content
matches the head.

The SQL transaction locks the business idempotency key, Canvas lifecycle, Board
and artifact in that order. It rechecks permissions, the authoritative Board's
capabilities, placement CAS and head CAS before writing. Revision numbering uses
the maximum persisted number under the artifact lock, including after a legacy
head rollback. Artifact writes, Board transactions, snapshots, idempotency and
outbox commit or roll back together. The same mutation key and semantic request
replay the original result, even after later Board changes; changed input returns
409. Client timestamps and capability headers do not change the business hash.

Placement v1 opens `ui`, `html`, `diagram` and `blank`. Native Poster/Scene writes
use the resource-adopting protocol below; placement v1 remains closed to native
documents. Legacy lifecycle writes reject Boards with multiple
placements of one artifact or historical pins. Legacy Discard also rejects
artifacts referenced by another Board because it deletes content; use `remove`
for placement removal. Workspace projections expose `elementRevision` and
`artifactHeadRevisionId` alongside each pinned revision.

Canvas organization addresses placement ids with a Board revision precondition,
so frames and grouping remain available with repeated artifacts or historical
pins. It preserves content heads and retains the full Board compatibility check.
Placement `update` coordinates are relative to the element's parent and preserve
the existing rotation and scale.

## Project resource library reads

`GET /api/projects/:projectId/artifact-library` lists resources independently of
the selected Board, including resources whose placements have all been removed.
`/:artifactId/revisions` lists immutable versions and
`/:artifactId/revisions/:revisionId` reads an exact version. All three paths are
relative to the library collection. List endpoints accept `limit` (1–100,
default 30) and an opaque `cursor`. The cursor is scoped to the project and,
for revision pages, the resource. Directory order uses creation time and id;
version order uses revision number and id, both descending.

Directory items show the authoritative head and only references from accessible,
active project Boards. Current Board pins do not change resource summaries.
The API requires project read access and no capability header or Board query;
an optional legacy `boardId` query is ignored. Reads use one repeatable-read
snapshot and recheck membership and API-token validity. Mutation capability
flags also reflect the current role and token scope, and do not replace trusted
write authorization.

Valid legacy and supported Poster/Scene documents report `editable`; future or
unknown schemas report `unsupported`. Unsupported documents retain their complete
JSON on exact reads and advertise no Place, Fork or Pin capability. Known
malformed documents return `artifact_document_unreadable` instead
of being reclassified as unknown content. Pagination failures return
`invalid_library_query` or `invalid_library_cursor`; inaccessible or absent
resources return `resource_not_found`.

## Native artifact mutations and member shares

`POST /api/projects/:projectId/artifact-mutations?boardId=:boardId` uses the
`ArtifactPlacementMutation` union from `src/placement-mutations.ts`. It supports
the placement operations above plus native `create`, with the same trusted
authorization, Board compatibility, placement/head CAS, durable replay and atomic
commit boundaries. Native document writes include exact `resources` bindings to
authorized upload, private draft or immutable revision proofs. Successful saves
adopt independent immutable manifests in the revision transaction. Native content
cannot enter the legacy placement route by advertising capability headers.

Library reads, native mutations, resource upload/read and Board history routes
also have `/api/v1/projects/:projectId/...` aliases for Project API tokens. Both
HTTP surfaces parse the same capability header and apply the same body limits;
the versioned surface authenticates a Bearer token before reading request bodies.

Existing share links support `audience: project_members` and `view` only. Native
artifact shares return the full exact pinned revision in the existing
`artifact_revision` preview envelope. Preview media uses the same Project and
revision-scoped resource endpoint; a share id or raw content hash grants no media
access. Active membership is required for the preview and each resource request.
Revocation removes the share preview, while a continuing member retains ordinary
Project access to the revision. Anonymous/public sharing is not enabled.

## Native media and materialized private checkpoints

All resource routes are project-scoped and resolve before any Board lookup. They
require authentication and recheck project permission inside the SQL transaction;
actor, tenant and access capabilities cannot be supplied by request bodies.

- `POST /api/projects/:projectId/artifact-resource-uploads` accepts a stable
  `uploadId`, canonical base64 and an exact SHA-256/media type/byte-length reference.
  The limit is 8 MiB per resource and 128 resources or 64 MiB in active staging
  per actor/project. Uploads expire after 24 hours.
- `GET /api/projects/:projectId/artifact-resources/:hash` requires exactly one
  explicit proof: `?uploadId=...`, `?draftId=...`, or
  `?artifactId=...&revisionId=...`. A hash alone grants no access. Upload and draft
  proofs are actor-private; revision manifests permit project-authorized reads.
- `POST /api/projects/:projectId/artifact-drafts/:draftId/checkpoint` stores a
  validated native document and its exact resource bindings for seven days.
  `GET` on the draft reads it; `POST .../discard` closes it with
  `expectedDraftVersion`. These calls never append artifact revisions or Board
  history, move a head, or change a placement.

Checkpoints use an independent `draftVersion` CAS and durable `mutationId` replay.
`editorEditSequence` is recovery metadata: a successful save may advance
`baseRevisionId` without another editor operation. Artifact identity and kind
remain fixed within a draft. Expired/discarded drafts require a new draft id.
The protocol carries materialized content only. Full editor recovery archives,
including undo/redo and pending local bytes, use Desktop storage or the Web
host's IndexedDB; they must not be reduced to the current document to fit this API.

Adoption verifies actual authorized bytes with the original Poster/Scene domain
validator. The product runtime supplies the Node font-admission service, including
WOFF2 decoding and glyph validation. Other hosts must supply the same trusted font
boundary; font sources fail with 422 when it is absent. Invalid byte hashes and encodings fail with 400;
conflicting replay keys, checkpoint CAS and manifest integrity fail with 409.

`PostgresArtifactResourceStore.attachRevisionManifest` must be bound to the same
SQL transaction as the native revision save. It checks the exact stored document
and immutable resource set, then creates independent referenced A26 descriptors.
Staged upload/draft descriptors remain separate and may expire or be collected
without invalidating committed revisions. These resource endpoints do not enable
native writes through the legacy placement protocol.

## Native AI candidates and Workflow

Account model connections (OpenAI Responses, Chat Completions and Copilot) can
edit saved Poster and Scene documents. They submit domain operation batches, then
the host validates the resulting document and actual write set. Poster supports
document, page and layer-selection scopes; Scene supports document and node-selection
scopes. Scoped edits cannot alter unselected objects through shared materials or
ancestor transforms. The first version reuses only the pinned revision's admitted
media; upload new media through the editor before requesting an AI edit.

Native candidate blobs use the closed `NativeArtifactCandidatePayload` envelope
and `native_document` derived scope. Preview reports document/page/object changes
without publishing a revision. Apply rechecks the exact Board placement, current
artifact head, account permissions, client capabilities and resource manifest in
one SQL transaction. Resource adoption, Board/history, revision and outbox writes
roll back together. The original task requester may undo/redo the resulting pin
change; immutable content revisions and library heads remain retained.

The `native-edit` Workflow block freezes target `boardId`, `placementId`,
`artifactId`, `revisionId`, scope and instruction. A connected artifact input must
match that exact revision. The graph's Board may differ from the target Canvas.
Execution uses the same durable account task, preview and apply path. Run/block/item
idempotency resumes the task after response loss without producing a second revision.
Apply verifies the worker's lease token/version and unexpired lease plus the running,
uncancelled Workflow under SQL locks, and rechecks before commit. Historical pins
must be forked before editing. The output is an `artifact-revision` context with the
new revision and the target placement identity.

## Scene renders in Poster

A Poster envelope may contain `resourceOrigins`, keyed by its image asset id.
Each `scene-render` entry binds the PNG's exact `imageHash` to a saved Scene
`artifactId`, `revisionId` and `contentHash`, a named saved view, camera,
environment and the closed `canvas-scene/1` PNG render recipe. Dimensions are
integer 64–2048 pixels per side with at most 2048² pixels, pixel ratio 1,
opaque background and no editor helpers. These are recorded client rendering
inputs, not an attestation that the server reproduced the raster.

The trusted host resolves source revisions only within the authorized project
and verifies that their camera and environment exactly match the recorded view.
The PNG follows normal upload and immutable revision-manifest admission. Its
bytes are independent of later Scene edits, head changes or removed placements.
Saving, forking and restoring retain origin records; replacing or deleting the
corresponding image removes its previous origin. Source ids never authorize
resource reads. The full editable Scene is retained in its own version chain.
