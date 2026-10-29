# Societas Canvas — Product and Technical Design

> Status: Historical architecture design; cited domain contracts retained
> Date: 2026-07-16
> Owners: Canvas product, design, editor, collaboration, and AI platform teams
> Source of intent: [archived July proposal](docs/archive/2026-07-16-innovation-plan.md)
> This document mixes architecture contracts with the original delivery plan.
> It is not a current feature inventory or release acceptance claim. Source
> citations retain their section numbers; see [README.md](README.md) and
> [the evidence lifecycle](docs/EVIDENCE.md) for current behavior and status.

## 1. Decision summary

Societas Canvas is an AI-native, multi-user creative workspace for product and
design teams. It is not a larger version of the existing diagram Skill and it is
not a collection of unrelated media editors. The product is a persistent board
whose human and Agent edits pass through one typed operation system.

The architecture has four deliberately separated layers:

1. **Board:** collaborative spatial composition and lightweight inline elements.
2. **Artifacts:** independently versioned complex content and binary assets.
3. **Agent candidates:** non-canonical proposals that require explicit apply.
4. **Durable operations:** validated transactions, snapshots, audit, and recovery.

This private repository is the product monorepo and design authority. The existing
public Canvas Skill/CanvasIR implementation remains an external dependency owned
by its current repository and is integrated through a versioned adapter.

The first release is a desktop-browser web application and proves the board-to-Agent
editing loop with shape, text, and uploaded image. Diagram integration follows after that loop is reliable. UI/HTML follows
diagram integration. Video and 3D follow only after the artifact, job, sandbox,
and export contracts have proven stable.

## 2. Product thesis

The differentiator is not “AI can generate an image” or “AI can generate HTML.”
The differentiator is that people and Agents can safely create, inspect, select,
revise, compare, apply, undo, share, and export mixed artifacts inside one
durable project without losing intent or overwriting each other.

The product must therefore optimize for:

- Direct manipulation that remains fast without AI.
- Selection-aware Agent operations rather than whole-board regeneration.
- Candidate-first generation rather than hidden canonical mutation.
- Local edits that preserve unaffected content and semantic intent.
- Reproducibility through pinned context, design-system, model, and recipe versions.
- Multi-user correctness through typed operations and fine-grained preconditions.
- Extensibility through artifact contracts, not an ever-growing universal element.

## 3. Competitive synthesis

The competitive products demonstrate complementary patterns:

| Product | Pattern to adopt | Boundary we keep |
| --- | --- | --- |
| Google Mixboard | Separate board, generated assets, edit recipes, references, and jobs | Do not make the board document the media-editing source of truth |
| Google Stitch | Versioned project context, parallel candidates, design-system-aware UI output, developer handoff | Do not treat generated HTML as the only editable UI model |
| Notion HTML blocks | Persistent, collaborative, sandboxed interactive artifacts | Do not execute generated content in the editor origin |
| Manus Design | Selection/object-level Agent tools across media | Do not give an Agent unrestricted access to the full board document |
| Lovart | Local editing, visual research, style continuity | Do not replace whole assets when a typed local recipe can preserve intent |

The architecture is intentionally not a clone of any one product. Mixboard is
strongest as a board/asset/job reference; Stitch is strongest as a project-context
and UI-model reference; Notion is strongest as a hosted HTML safety reference;
Manus and Lovart are strongest as interaction references for selection-aware
creation and local editing.

## 4. Scope and sequencing

### 4.1 MVP-0: reliable AI board loop

Included:

- Projects, boards, membership, and roles.
- Google authentication plus verified-email exact allowlist. Microsoft MSA is a
  compatible future provider, not an MVP implementation requirement.
- Infinite board with shape, text, image, frame, and group.
- Multi-select, transform, grouping, locking, z-order, alignment, and comments.
- Real-time presence and collaboration.
- Typed transactions, idempotency, durable history, and compensating undo.
- Selection-aware Agent tasks.
- Private candidate sets, comparison, explicit apply, conflict response, and rebase preview.
- Image upload, generation, replacement, crop/mask/filter recipes, and export.
- Versioned ProjectContext and DesignSystemRevision.

Excluded:

- DiagramElement editing.
- UIArtifact and executable HTML.
- Video timeline editing.
- 3D editing.
- Plugin marketplace and arbitrary third-party code.

Image generation is capability-gated. Uploaded images and deterministic local
image recipes are sufficient for MVP-0 when no media-generation provider is configured.

### 4.2 MVP-1: diagrams

- Add DiagramElement referencing immutable CanvasIR revisions.
- Embed the existing diagram renderer/editor behind a versioned adapter.
- Preserve CanvasIR as the canonical diagram schema.
- Support “edit as diagram” and “place as rendered snapshot” modes.
- Apply diagram changes through artifact revision replacement transactions.

### 4.3 MVP-2: structured UI and HTML

- Add UIArtifact with a structured component graph and derived previews.
- Add design-system-aware generation and property editing.
- Add prototype links and a sandboxed runtime on a separate origin.
- Export HTML and React from validated structured state.

### 4.4 Later media

- Video uses asset-level recipes and asynchronous FFmpeg/model jobs.
- 3D uses GLB assets, metadata, thumbnails, and bounded asset-level operations.
- Neither becomes a full specialist nonlinear editor or DCC application.

## 5. System architecture

```text
Web client
  ├─ Board renderer (React + Konva)
  ├─ DOM/WebGL overlays
  ├─ Local optimistic command queue
  ├─ Candidate tray and Agent panel
  └─ Yjs live projection client

API / BFF
  ├─ Identity, projects, boards, comments, assets
  ├─ Signed upload/download URLs
  ├─ Agent task and candidate APIs
  └─ Export APIs

Operation service (only canonical writer)
  ├─ Authorization and schema validation
  ├─ Preconditions and idempotency
  ├─ Transaction persistence
  ├─ Canonical snapshot projection
  └─ Tagged Yjs projection updates

Collaboration service
  ├─ Hocuspocus rooms
  ├─ Presence/awareness
  └─ Rebuilds live Y.Doc from canonical state

Agent orchestrator
  ├─ Capability registry
  ├─ Selection/context projection
  ├─ Provider adapters
  ├─ Candidate validation
  └─ Rebase/re-plan

Job workers
  ├─ Image/media generation
  ├─ Rendering and thumbnailing
  ├─ Export
  ├─ Embeddings/indexing
  └─ Cleanup and retention

Data
  ├─ PostgreSQL: metadata, transactions, revisions, permissions, audit
  ├─ Blob storage: binaries, previews, exports, checkpoints
  ├─ Service Bus: asynchronous jobs
  └─ Redis: ephemeral coordination, rate limits, presence support
```

## 6. Canonical data model

### 6.1 Identity and version primitives

All IDs are opaque UUIDv7 values. Client-created command IDs may be UUIDv7 and
are accepted only inside an authenticated tenant boundary. Revisions are immutable.

```ts
type ID = string;
type ISODateTime = string;

interface RevisionRef {
  revisionId: ID;
  revisionNumber: number;
  contentHash: string;
}
```

`contentHash` verifies immutable artifact/blob content. Concurrency uses monotonic
element or entity revision numbers; it does not repeatedly hash mutable board JSON.

### 6.2 Project and context

```ts
interface Project {
  id: ID;
  tenantId: ID;
  name: string;
  defaultContextRevisionId: ID;
  defaultDesignSystemRevisionId?: ID;
  createdAt: ISODateTime;
  updatedAt: ISODateTime;
}

interface ProjectContextRevision {
  id: ID;
  projectId: ID;
  revisionNumber: number;
  parentRevisionId?: ID;
  projectGoals: string[];
  targetAudiences: string[];
  brandVoice: string[];
  semanticRationale: ContextEntry[];
  accessibilityPolicy: AccessibilityPolicy;
  forbiddenPatterns: string[];
  designSystemRevisionId?: ID;
  createdBy: ID;
  createdAt: ISODateTime;
}

interface DesignSystemRevision {
  id: ID;
  projectId: ID;
  revisionNumber: number;
  parentRevisionId?: ID;
  tokens: Record<string, DesignToken>;
  componentDefinitions: ComponentDefinition[];
  assetLibraryRefs: ID[];
  createdBy: ID;
  createdAt: ISODateTime;
}
```

Project context contains goals, language, reasons, and policies used by humans and
Agents. The design-system revision contains machine-consumable visual tokens and
component definitions. A board pins exact revisions for reproducibility while a
project retains defaults for newly created boards.

### 6.3 Board document

```ts
interface BoardDocument {
  id: ID;
  projectId: ID;
  schemaVersion: number;
  boardRevision: number;
  contextRevisionId: ID;
  designSystemRevisionId?: ID;
  elements: Record<ID, BoardElement>;
  orderByParent: Record<"root" | ID, ID[]>;
  createdAt: ISODateTime;
  updatedAt: ISODateTime;
}

type BoardElement =
  | ShapeElement
  | TextElement
  | ImageElement
  | FrameElement
  | GroupElement
  | DiagramElement
  | UIElement
  | VideoElement
  | Model3DElement
  | UnknownElement;

interface ElementBase {
  id: ID;
  type: string;
  schemaVersion: number;
  elementRevision: number;
  parentId?: ID;
  transform: Transform2D;
  opacity: number;
  visible: boolean;
  locked: boolean;
  createdBy: ID;
  updatedBy: ID;
}
```

Shape and normal text remain inline because they are high-frequency board state.
An object becomes an artifact when it needs one or more of: a binary blob,
asynchronous generation, cross-board reuse, a complex edit recipe, or an
independent revision timeline.

Artifact-backed elements contain only an artifact revision reference, board
transform, and a small allowlist of display overrides. Crop, masks, filters,
timeline state, component graphs, and other editable media state do not leak into
the board document.

Unknown element types are retained as opaque envelopes and rendered as unsupported
placeholders. They are read-only by default. A server compatibility handshake may
allow explicitly listed generic operations such as move, hide, lock, or z-order;
delete requires type support or a separate high-risk confirmation. This prevents
destructive downgrade behavior.

Schema evolution is additive. Stored envelopes retain unknown fields, immutable
revisions are migrated by creating successors rather than rewriting audit history,
and each service declares the minimum and maximum schema versions it can safely handle.

### 6.4 Artifacts and revisions

```ts
interface Artifact {
  id: ID;
  projectId: ID;
  kind: "image" | "diagram" | "ui" | "video" | "model3d";
  currentRevisionId: ID;
  createdBy: ID;
  createdAt: ISODateTime;
  deletedAt?: ISODateTime;
}

interface ArtifactRevision<TRecipe = ArtifactRecipe> {
  id: ID;
  artifactId: ID;
  revisionNumber: number;
  parentRevisionId?: ID;
  schemaVersion: number;
  recipe: TRecipe;
  sourceBlobIds: ID[];
  outputBlobIds: ID[];
  previewBlobIds: ID[];
  metadata: Record<string, unknown>;
  contentHash: string;
  provenance: Provenance;
  createdBy: ID;
  createdAt: ISODateTime;
}

type ArtifactRecipe =
  | ImageRecipe
  | DiagramRecipe
  | UIRecipe
  | VideoRecipe
  | Model3DRecipe;
```

Artifact revisions never change after creation. Re-editing creates a new child
revision. Board elements can remain pinned to an older revision even when an
artifact has a newer current revision.

Blobs are tenant-scoped and content-addressed. Reference accounting includes board
elements, artifact revisions, candidates, exports, snapshots, and legal/audit holds;
garbage collection starts only after all reference classes are absent and the
retention period has elapsed.

## 7. Commands, transactions, and consistency

### 7.1 Client command

```ts
interface BoardCommand {
  commandId: ID;
  boardId: ID;
  requestedIntent?: string;
  idempotencyKey: string;
  baseBoardRevision?: number;
  preconditions: Precondition[];
  operations: BoardOperation[];
  clientTimestamp: ISODateTime;
}

interface Precondition {
  entityType: "element" | "artifact" | "context" | "designSystem" | "board";
  entityId: ID;
  expectedRevision?: number;
  expectedRevisionId?: ID;
  expectedContentHash?: string;
}
```

The authenticated session supplies actor, tenant, and project membership. Clients
cannot claim an actor or authorization capability. The server derives required
capabilities from the typed operation union and authorizes each one. Client time is
telemetry only and never participates in ordering or conflict resolution.

### 7.1.1 Operation union

```ts
interface OperationBase {
  operationId: ID;
  schemaVersion: number;
  type: string;
}

type BoardOperation =
  | CreateElementOperation
  | UpdateElementFieldsOperation
  | DeleteElementsOperation
  | TransformElementsOperation
  | ReparentElementsOperation
  | ReorderChildrenOperation
  | ReplaceArtifactRevisionOperation
  | SetBoardContextOperation;
```

Update operations use type-specific field allowlists, not arbitrary JSON Patch.
Every accepted document must satisfy: each element appears exactly once in its
parent order; `parentId` matches `orderByParent`; parent cycles are absent; only
container types own children; and root uses the fixed `root` key. Violating any
invariant rejects the whole command.

`baseBoardRevision` is diagnostic and establishes a rebase baseline. Ordinary
transactions are not rejected merely because an unrelated element changed.
Operations that depend on a whole-board invariant may explicitly include an exact
board precondition.

### 7.2 Accepted transaction

```ts
interface BoardTransaction {
  transactionId: ID;
  boardId: ID;
  actor: ActorRef;
  source: "human" | "agent-apply" | "undo" | "migration" | "system";
  idempotencyKey: string;
  preconditions: Precondition[];
  operations: BoardOperation[];
  inverseOperations?: BoardOperation[];
  beforeBoardRevision: number;
  afterBoardRevision: number;
  createdArtifactRevisionIds: ID[];
  provenance?: Provenance;
  acceptedAt: ISODateTime;
}
```

The operation service is the only durable canonical writer. One PostgreSQL commit
persists the accepted transaction, canonical projection change, idempotency result,
and an outbox event. A publisher delivers the outbox event to collaboration clients
at least once; consumers deduplicate by transaction ID. Recovery republishes missing
outbox entries. Arbitrary client Yjs updates never become durable truth.

### 7.3 Atomicity and conflicts

- A logical command is atomic.
- Partial application is prohibited.
- Failed preconditions return structured conflicts with expected and actual state.
- The system may create a rebased candidate preview, but never silently applies it.
- Deleted targets are not resurrected unless an explicit restore capability is used.
- Retrying an idempotency key returns the original result.

### 7.4 Undo

Undo creates a compensating transaction for the actor's most recent eligible
logical transaction. Remote transactions never enter a user's undo stack. The
inverse passes current authorization and precondition checks. When a clean inverse
conflicts with later work, the system converts the proposed inverse into a candidate
revision instead of erasing another collaborator's changes.

## 8. Collaboration model

Yjs is the live collaboration projection and Hocuspocus is the room transport.
The accepted transaction log plus verified board snapshots are canonical.

Recovery is deterministic:

1. Load the newest verified snapshot.
2. Verify schema version, checksum, and `lastTransactionId`.
3. Replay accepted transactions after the snapshot in order.
4. Quarantine a transaction that cannot replay; retain its full audit record.
5. Build the Y.Doc from the recovered canonical projection.
6. Use the state vector only for connection-level incremental synchronization.

Local optimistic changes live only in a client overlay/store and are never written
to the shared Y.Doc. Drag intermediate frames use ephemeral awareness; drag-end sends
one durable command. Only accepted tagged updates enter the shared Y.Doc. A rejection
reconciles the client to the last accepted sequence and presents structured conflicts.

Presence includes cursors, selections, viewport, and coarse Agent job awareness.
Job awareness is on by default for project members and exposes only member identity,
capability category, and coarse status. Prompts, candidates, provider details, and
cost remain private unless explicitly shared.

## 9. Agent architecture

### 9.1 Lifecycle

```text
AgentTask
  -> capability-scoped ContextProjection
  -> provider/tool execution
  -> CandidateSet
  -> CandidateRevision(s)
  -> validation and preview
  -> explicit ApplyTransaction
  -> accepted BoardTransaction
```

Agent output is never canonical before apply.

```ts
interface AgentTask {
  id: ID;
  projectId: ID;
  boardId: ID;
  actorId: ID;
  capability: string;
  structuredIntent: Record<string, unknown>;
  rawPromptRef?: ID;
  selectionProjection: SelectionProjection;
  contextRevisionId: ID;
  designSystemRevisionId?: ID;
  baseBoardRevision: number;
  visibility: "private" | "shared";
  status:
    | "created"
    | "planning"
    | "queued"
    | "running"
    | "ready"
    | "ready_with_partial_candidates"
    | "failed"
    | "timed_out"
    | "cancelled";
  createdAt: ISODateTime;
}

interface AgentAttempt {
  id: ID;
  taskId: ID;
  attemptNumber: number;
  providerId: string;
  modelOrAgentId: string;
  capabilityContractVersion: string;
  status: "queued" | "running" | "succeeded" | "failed" | "timed_out" | "cancelled";
  inputProjectionHash: string;
  outputManifestHash?: string;
  startedAt?: ISODateTime;
  finishedAt?: ISODateTime;
}

interface CandidateRevision {
  id: ID;
  candidateSetId: ID;
  revisionNumber: number;
  parentRevisionId?: ID;
  proposedOperations: BoardOperation[];
  proposedArtifactRevisions: ProposedArtifactRevision[];
  preconditions: Precondition[];
  previewRefs: ID[];
  validation: ValidationResult;
  provenance: Provenance;
}

interface CandidateSet {
  id: ID;
  taskId: ID;
  baseSnapshotId: ID;
  baseBoardSequence: number;
  visibility: "private" | "shared";
  completeness: "complete" | "partial";
  previewModeHint: "overlay" | "preview-branch";
  state: "draft" | "ready" | "discarded" | "applied" | "expired";
  revisionIds: ID[];
}
```

Agent-created artifact outputs remain proposed/quarantined until apply. Apply
materializes formal artifact revisions and one atomic board transaction. Candidate
preconditions are server-generated from the base snapshot and target revisions;
clients cannot remove or weaken them.

### 9.2 Context projection

Each capability declares the minimum fields it requires. A projection contains
selected IDs, types, exact revisions, bounds, necessary adjacency, visible-frame
summary, pinned context/design-system revisions, and the allowlisted operation set.
Media is passed through short-lived signed references, not embedded blobs. The
Agent never receives the full Y.Doc by default.

All provider executions are queue-first in MVP. Intent parsing, permission checks,
and budget checks may complete synchronously, but every SDK/model invocation creates
a durable attempt and is executed by a worker. SSE/WebSocket reports progress. Any
future short-task bypass must retain the same task, idempotency, cancellation, retry,
audit, and result-validation contracts.

### 9.3 Candidate visibility

- Candidate content defaults to creator-private.
- A creator may explicitly share a set or revision.
- Coarse running-task presence is visible by default.
- Applying a candidate requires board write permission and current preconditions.
- Shared candidates remain non-canonical until an authorized apply succeeds.

### 9.4 Provider neutrality

The orchestrator targets capabilities, not model names. A capability registry
describes input schemas, projection fields, output schemas, cost/latency class,
supported providers, region availability, and fallback policy. Provenance records
the actual provider, model/deployment, tool versions, input revision pins, safety
results, and recipe versions.

## 10. Media and UI contracts

### 10.1 Images

Image crop, mask, filter, inpaint, expand, and replace operations are typed
`ImageRecipe` steps. The board element stores only the selected artifact revision.
Non-destructive recipes preserve source references and create derived outputs.
Crop, masks, filters, and local edits belong to `ImageRecipe`, not element display
overrides. The element override allowlist is limited to opacity, visibility, lock
state, z-order, board transform, and presentation-only clipping that does not change
the artifact's editable semantics.

### 10.2 Diagrams

CanvasIR remains the canonical diagram model. A Diagram artifact revision stores a
CanvasIR document plus derived HTML/SVG/PNG/Draw.io outputs. The board never copies
CanvasIR nodes into universal board elements. Diagram editing occurs through the
versioned diagram adapter and replaces the referenced artifact revision atomically.

Bidirectional editing is bounded: the embedded diagram editor may round-trip only
CanvasIR features supported by the pinned adapter version. Unsupported imports are
preserved as opaque/snapshot revisions and never silently degrade into partially
editable diagrams.

### 10.3 UIArtifact

UIArtifact stores a validated component graph/AST as canonical editable state and
may store a derived immutable runtime bundle for exact preview. HTML, React code,
screenshots, and interactive bundles are derived revisions or exports. Direct HTML
may be imported, but it is treated as an opaque sandboxed artifact until it can be
parsed into the supported structured model. The graph and runtime bundle carry
separate hashes so preview reproducibility does not make generated code canonical.

Executable previews run on a separate origin with restrictive CSP, sandboxed
iframes, no ambient credentials, no same-origin access to the editor, and a typed
versioned `postMessage` bridge. Capabilities such as navigation, clipboard, network,
storage, file access, and external links are denied by default and granted through
explicit preview permissions.

### 10.4 Video and 3D

Video and 3D depend on the artifact revision model, asynchronous jobs, signed
assets, previews, cancellation, quotas, provenance, and export reliability. They
therefore do not enter the first two milestones. Their board representation remains
lightweight; specialist editing state stays in typed recipes and artifact revisions.

## 11. Persistence model

Core PostgreSQL tables:

- `tenants`, `users`, `auth_identities`, `login_allowlist`, `sessions`
- `memberships`, `roles`, `role_capabilities`
- `projects`, `boards`, `board_snapshots`, `board_projections`
- `board_transactions`, `transaction_operations`, `idempotency_records`, `outbox_events`
- `project_context_revisions`, `design_system_revisions`
- `artifacts`, `artifact_revisions`, `artifact_revision_edges`
- `blobs`, `blob_references`, `exports`
- `agent_tasks`, `agent_attempts`, `candidate_sets`, `candidate_set_members`, `candidate_revisions`
- `jobs`, `job_attempts`, `provider_invocations`
- `comments`, `audit_events`, `security_events`

Blob rows are content-addressed inside a tenant security boundary. References, not
raw object keys, appear in domain objects. Deletion is two-stage: logical deletion
immediately removes normal access; a retention worker deletes unreferenced blobs
after policy and legal-hold checks. Snapshots, audit, applied revisions, and exports
retain references according to their own policies.

`auth_identities` uniquely binds `(issuer, subject)` to a user and stores provider
and last verified email as attributes, never as the authorization identity key.
`login_allowlist` stores normalized exact emails, status, optional provider limits,
inviter, expiry, and revocation. Every login rechecks verified email and allowlist
status before issuing an application session.

## 12. API surface

Representative endpoints:

```text
GET    /v1/auth/login/google
GET    /v1/auth/login/microsoft
GET    /v1/auth/callback
GET    /v1/auth/session
POST   /v1/auth/logout

POST   /v1/projects
GET    /v1/projects/:projectId
POST   /v1/projects/:projectId/boards
GET    /v1/boards/:boardId
GET    /v1/boards/:boardId/bootstrap
POST   /v1/boards/:boardId/commands
GET    /v1/boards/:boardId/transactions
POST   /v1/boards/:boardId/undo

POST   /v1/assets/uploads
POST   /v1/artifacts
GET    /v1/artifacts/:artifactId/revisions/:revisionId

POST   /v1/boards/:boardId/agent-tasks
GET    /v1/agent-tasks/:taskId
GET    /v1/agent-tasks/:taskId/events?after=:cursor
GET    /v1/agent-tasks/:taskId/candidate-sets
POST   /v1/agent-tasks/:taskId/retry
POST   /v1/agent-tasks/:taskId/cancel
POST   /v1/candidate-revisions/:candidateRevisionId/share
POST   /v1/candidate-revisions/:candidateRevisionId/rebase
POST   /v1/candidate-revisions/:candidateRevisionId/apply

POST   /v1/boards/:boardId/exports
GET    /v1/jobs/:jobId
POST   /v1/jobs/:jobId/cancel
```

The callback verifies issuer, audience, signature, nonce/state, provider policy,
verified email, and allowlist before creating/updating the identity and issuing an
HttpOnly Secure session cookie. Non-allowlisted identities receive
`403 account_not_allowlisted` and no membership or session.

Board bootstrap returns a verified snapshot/projection, board sequence, transactions
after a supplied cursor, compatibility/safe-generic-operation capabilities, and a
short-lived collaboration token. Command responses are either accepted transactions
or structured conflicts.

Undo requires `targetTransactionId` and idempotency key; the server verifies actor
eligibility. Candidate apply requires expected candidate state/base board sequence,
the candidate revision, and idempotency key, and returns either one accepted
transaction or conflicts. Task events are cursor-resumable after reconnect.

Commands use explicit idempotency keys scoped by tenant, actor, route/capability, and
optional board. The record stores a request hash. Same key plus same hash returns the
original result; same key plus a different hash returns `409 idempotency_key_reused`.
Agent create/apply, undo, export, retry, and cancellation follow the same rule.
Long-running work returns a durable task/job resource.
Webhooks/events are versioned and contain tenant, project, board, actor, correlation,
and causation IDs.

## 13. Client architecture

The client uses React and TypeScript. Konva owns ordinary board rendering and direct
manipulation. DOM/WebGL overlays render content that Konva should not own, including
rich text editing, HTML previews, video controls, and 3D viewports. Overlay position,
clip, visibility, selection, and z-order derive from the same board projection.

Performance design:

- Viewport culling and spatial indexing for ordinary elements.
- Thumbnail substitution for expensive offscreen or low-zoom artifacts.
- Localized rerendering for selected elements and connected relationships.
- Worker-based preview decoding and expensive geometry where appropriate.
- Batched presence updates separate from durable operations.
- Optimistic local commands with authoritative acceptance/rejection reconciliation.

Offline commands remain a dependency-ordered local queue. Reconnect submits them in
order with original idempotency keys. A conflict pauses dependent commands and turns
the unresolved intent into a recovery candidate; it is never silently discarded or
blindly replayed beyond its declared scope.

Bootstrap compatibility includes `minReadVersion`, `minWriteVersion`, and an optional
grace deadline. A client below the write minimum becomes read-only after persisting a
recovery bundle for pending commands. Service-worker activation waits until no drag,
apply, or pending durable command is active; users are not forcibly refreshed in the
middle of collaborative work.

The web client is the only full editor target until the web SLOs and workflows pass.
A later desktop application wraps/reuses the same editor and service contracts. The
first mobile application is optimized for viewing, comments, presence, approvals,
and bounded edits; full touch-first composition is a separate milestone.

## 14. Security and trust boundaries

- Entra External ID is the authentication broker for Google and personal Microsoft
  accounts. Only verified email claims are accepted.
- Authentication does not grant product access. A PostgreSQL allowlist is an
  independent authorization gate with exact-email and optional domain rules; a
  non-allowlisted identity receives no application session.
- The OIDC callback verifies issuer, audience, signature, nonce/state, and upstream
  verified-email claims before allowlist normalization/checking. Unverified or
  user-entered email is never trusted. A rejected login creates a security audit
  event but no user membership, project, board, or application session.
- Entra-backed identity and tenant-scoped authorization.
- Every operation authorizes an explicit capability against current membership.
- Signed asset URLs are short-lived, audience-bound, and tenant-scoped.
- Provider credentials exist only in managed server-side secret stores.
- Generated HTML runs on an isolated origin with deny-by-default permissions.
- File types, dimensions, decompression ratios, metadata, and malware are validated.
- Agent tools receive capability-scoped context and allowlisted operations.
- Audit records correlate requests, tasks, provider invocations, jobs, transactions,
  exports, and security decisions.
- Prompt and candidate privacy follow the creator-private default.

Demo RBAC has tenant-level `TenantAdmin` plus project roles `Owner`, `Editor`,
`Commenter`, and `Viewer`. TenantAdmin alone manages the login allowlist. Project
Owner manages project membership and settings; Editor creates/edits and applies
candidates; Commenter comments and requests suggestions but cannot apply; Viewer is
read-only. Agent execution never exceeds the initiating user's effective capabilities.

The Demo is single-tenant and allowlist-only. Anonymous links and external guests
are out of scope. All persisted entities still carry `tenantId` from day one so the
data model does not require a destructive multi-tenant migration later.

Comments, mentions, and approvals use a separate activity/audit stream rather than
the board undo log. If approval gates an apply, the accepted transaction references
the immutable approval ID. Modifying the candidate invalidates its prior approval.

Operational logs default to pseudonymous IDs, hashes, sizes, capability identifiers,
latencies, and result state. They exclude raw prompts, candidate content, email, OIDC
tokens/callback parameters, runner stdout secrets, and asset bytes. Detailed traces
use restricted storage, short retention, and security-auditor access.

## 15. Azure deployment

The list below is the scale-out target, not the Demo provisioning checklist. The
Demo uses the lowest-cost managed Azure services and does not use a VM.

### 15.1 Demo profile: lowest-cost managed Azure

The Demo does not use the existing VM. New Azure resources are designed for an
incremental ceiling of approximately USD 75/month, with lower price preferred over
high availability and managed-service breadth. Exact regional prices are verified in
Azure Pricing Calculator immediately before provisioning.

```text
Azure Container Apps Consumption
  └─ one application/revision: web + API + collaboration + worker

Azure Database for PostgreSQL Flexible Server
  └─ target B1ms Burstable configuration, no HA/read replica

Azure Storage Account (Standard LRS)
  └─ Blob: assets, previews, exports, snapshots and backups

Azure Key Vault
  └─ Google/MSA/Copilot/provider secrets

Azure Container Registry Basic
  └─ immutable application images and deployment digests
```

Container Apps uses minimum replicas one for the Demo so the PostgreSQL-backed queue
has a durable worker consumer; a `minReplicas=0` app cannot claim durable background
execution without an external wake source. The worker uses attempt leases, heartbeat,
graceful shutdown, and idempotent retry. The Demo keeps a strict maximum replica count.
The
custom domain binds directly to Container Apps ingress with a managed certificate.
The Demo uses PostgreSQL tables plus an outbox/worker as its task queue and does not
provision Redis, Service Bus, Front Door, dedicated Container Apps Jobs, read replicas,
or paid observability tiers. Blob uses Hot for active assets and Cool for backups.

PostgreSQL is backed up at least daily, retains at least seven days, and restore is
periodically tested into a disposable target. Logs are sampled and capped. Azure
budget alerts trigger below the hard ceiling, and AI capabilities enforce daily,
per-user, and per-capability quotas. Any forecast above USD 75/month requires owner
approval before deployment.

The final PostgreSQL SKU, region, storage size, backup retention charge, and compute
schedule are confirmed with the Azure Pricing Calculator before creation. Stopping
PostgreSQL compute during idle periods still incurs storage cost and is not zero-cost.

### 15.2 Managed scale-out target

- Azure Container Apps for API, operation service, collaboration, Agent orchestrator,
  and workers.
- Azure Database for PostgreSQL for durable relational state.
- Azure Blob Storage for binaries, previews, checkpoints, and exports.
- Azure Service Bus for durable asynchronous jobs and dead-letter handling.
- Azure Cache for Redis for ephemeral coordination and rate limiting.
- Azure Front Door and managed certificates for public routing.
- Managed identities and Key Vault for service credentials.
- Application Insights/OpenTelemetry for traces, metrics, and logs.

Each environment uses one authoritative OIDC deployment workflow. Releases use
Container Apps revisions, health verification, and automated traffic rollback.

The initial public surface uses a user-owned custom domain with managed TLS. A
recommended topology is one product host with path routing for web/API and a
WebSocket path for collaboration; executable previews remain on an isolated
subdomain/origin. DNS records and certificate validation are deployment inputs,
not values committed to source.

### 15.3 Copilot Agent Bridge

GitHub announced the Copilot SDK as generally available on June 2, 2026. The owner
also confirms access to a callable Copilot API through a private reverse proxy. The
Demo implements this as a `copilot-proxy` provider adapter for text, layout, style,
and diagram-oriented tasks. This is not the universal provider contract and never
becomes a browser-side credential flow.

The bridge runs in an isolated server-side runner with:

- A per-task ephemeral workspace and explicit input manifest.
- Read/write access only to mounted task files.
- Deny-by-default command, network, and secret access.
- Queue-based execution with concurrency, timeout, cancellation, and cost limits.
- Captured tool events, outputs, exit state, and provenance.
- Output validation before CandidateRevision creation.
- Proxy URL and credentials only from Key Vault; the proxy is unreachable from the
  public browser and is protected by server authentication, rate limits, and egress policy.

The Demo may authenticate the SDK with the owner's account, subject to the current
Copilot plan quotas. Before opening the service to multiple users, the team must
verify premium-request accounting, concurrency, acceptable-use/service terms, and
the correct production authentication model, such as a GitHub App or explicit
bring-your-own-key configuration. The product must not assume a personal interactive
subscription is unlimited production backend entitlement. When the bridge is
unavailable or over budget, supported board editing continues and only its registered
Agent capabilities are disabled.

Azure-hosted or other explicitly configured media providers handle image/video/3D
generation. Provider credentials are isolated in Key Vault and never exposed to
the web client or generated artifacts.

## 16. Observability and SLOs

Every request and background path carries `correlationId`, `causationId`, tenant,
project, board, actor, task/job, and transaction identifiers as applicable.

Errors use stable domain classes `auth`, `validation`, `conflict`, `quota`,
`provider`, and `system`, separate from HTTP status. Responses include a domain code,
retryability, correlation ID, and allowed user action. Conflicts are presented as
decisions/recovery, provider failures preserve input for retry, and system failures
never expose internal stack or secret data.

Scale-out SLOs (broader beta/managed expansion, not private Demo GO gates):

- Drag-start latency p95 <= 100 ms.
- 500 visible ordinary elements frame p95 <= 16.7 ms.
- 1,000 mixed elements with virtualization frame p95 <= 33 ms.
- Same-region accepted-operation propagation p95 <= 250 ms for 20 active users.
- No acknowledged operation lost after reconnect.
- Idempotent retry creates no duplicate transaction or artifact revision.
- Stale candidate apply never overwrites newer confirmed work.

Demo performance gates are staged: first 3 concurrent users/300 mixed elements, then
5 users/500 elements. The 20-user/1,000-element targets remain scale-out acceptance
gates rather than blockers for the first private Demo. Agent runner concurrency starts
at one with hard CPU, memory, timeout, and queue-depth limits.

## 17. Repository and package plan

The repository begins as documentation only. The implementation should start as a
TypeScript monorepo with boundaries that mirror the contracts:

```text
apps/
  web/
  api/
  collaboration/
  worker/
packages/
  board-schema/
  operations/
  artifacts/
  agent-contracts/
  project-context/
  provider-adapters/
  ui-artifact/
  diagram-adapter/
  observability/
  test-fixtures/
infra/
  azure/
docs/
  adr/
```

The first code change should define schemas and deterministic reducers before any
cloud or editor scaffolding. The operation reducer, precondition evaluator,
snapshot/replay path, and Agent apply path require property-based and concurrency
tests before UI features depend on them.

Local executable contracts and the web vertical slice precede expensive Azure
provisioning. Azure deployment begins once the local end-to-end loop can create a
board, accept a transaction, reconnect, run a fake Agent, preview a candidate, and
apply or reject it deterministically.

## 18. Delivery plan

### Phase A — executable contracts

1. Define board, element, artifact, context, Agent, command, and transaction schemas.
2. Implement schema validation and forward-compatible unknown envelopes.
3. Implement deterministic operation reducer and inverse generation.
4. Implement preconditions, idempotency, atomic apply, snapshot, and replay tests.
5. Implement candidate validation, apply, conflict, and rebase-preview tests.

Exit: the full human/Agent state transition model runs headlessly and deterministically.

### Phase B — board vertical slice

1. Build project/board APIs and PostgreSQL persistence.
2. Build the Konva board for shape, text, frame, group, and image references.
3. Connect the operation service and optimistic reconciliation.
4. Connect Hocuspocus presence and canonical Yjs projection.
5. Add durable history, reconnect, and compensating undo.

Exit: three active editors can collaborate on a 300-element test board without
silent overwrite. Five users/500 elements is the next private-preview gate;
20 users/1,000 elements remains a broader-beta scale-out target.

### Phase C — Agent vertical slice

1. Implement capability registry and context projection.
2. Add one provider adapter and a deterministic fake provider for tests.
3. Add private candidate sets, previews, compare, share, apply, and rebase.
4. Add ProjectContext and DesignSystem revision pinning/provenance.
5. Add image upload, placement, and local non-generative recipe operations.

Image generation remains disabled until a later milestone has an explicitly approved,
budgeted media provider; enabling it is not an MVP-0 exit requirement.

Exit: an Agent can create and revise selected board content without direct mutation.

### Phase D — diagrams and subsequent artifacts

Integrate diagrams, then UIArtifact, then video and 3D according to the milestone
boundaries above. Each artifact type must independently pass create, select, edit,
version, collaborate, recover, audit, and export gates.

## 19. Test strategy

- Schema compatibility tests across supported client versions.
- Property-based reducer and inverse tests.
- Concurrent command fuzzing with unrelated and overlapping element edits.
- Snapshot/replay determinism and corrupted-transaction quarantine tests.
- Candidate stale-apply and rebase tests.
- Multi-user undo tests that protect later collaborator changes.
- Provider contract tests using recorded fixtures and deterministic fakes.
- Browser interaction/performance tests at 500 and 1,000 element fixtures.
- HTML sandbox escape and message-schema tests before UIArtifact release.
- Job idempotency, cancellation, retry, dead-letter, and cost-limit tests.
- Export reopen/validation tests for every supported format.

## 20. Non-negotiable invariants

1. CanvasIR remains diagram-specific.
2. Complex media state does not move into BoardDocument.
3. An Agent never directly mutates canonical board state.
4. Yjs updates are not the durable business audit log.
5. A logical apply is atomic; partial silent apply is forbidden.
6. Unrelated concurrent edits do not cause whole-board stale rejection.
7. Undo never erases another collaborator's later confirmed work.
8. Generated executable content never shares the editor origin.
9. Old clients preserve unknown elements without destructive rewriting.
10. Every durable result is reproducible from pinned inputs and provenance.

## 21. Open implementation details

The following details require prototypes or measurements, not architectural reversal:

- Exact PostgreSQL/Yjs snapshot cadence.
- Spatial index implementation and virtualization thresholds.
- Candidate diff visualization for each element/artifact type.
- ProjectContext semantic search storage and embedding provider.
- UIArtifact component graph schema and supported React export subset.
- Region/provider capability matrix and fallback policies.
- Retention periods, quotas, and cost tiers.

## 22. Design review record

The team completed 150 explicit review rounds on July 16, 2026. Rounds 1–50
established the architecture and MVP boundary; Rounds 51–150 stress-tested product
UX, collaboration/recovery, Agent/proxy safety, identity/Azure cost, implementation,
testing, release, and evolution. The source discussion is retained in the project
coordination thread; accepted conclusions are incorporated throughout this document.

Important decisions changed by counterexample rather than remaining as first drafts:

- MVP-0 moved complete UIArtifact/HTML/React generation to a later milestone.
- Whole-board stale rejection became element/entity preconditions plus atomic apply.
- Yjs became a live projection, not the durable business source of truth.
- Agent execution became queue-first Task/Attempt processing.
- Candidate partial selection must derive a newly validated CandidateRevision.
- Forced client refresh became version-handshake read-only recovery.
- Blob retention moved from fragile reference counters to reachability analysis.
- VM deployment was removed in favor of the lowest-cost managed Azure profile.
- `minReplicas=0` plus a PostgreSQL queue was rejected as non-durable; Demo uses one
  always-available consumer with leases, heartbeat, graceful shutdown, and retries.
- Google authentication became the only first-release IdP; MSA remains additive.
- The private Copilot reverse proxy is treated as an untrusted provider that can only
  return schema-validated candidates and never receives canonical write authority.

### 22.1 Final implementation decision

Proceed with implementation. The first milestone is board-native shape/text/frame/
image editing plus typed transactions, snapshot/replay, Google allowlist auth, small-
scale collaboration, deterministic fake Agent, private candidate/apply/undo, PNG/JSON
export, and managed Azure deployment under the USD 75/month gate. Real Copilot proxy
integration follows only after the fake-provider north-star path and provider security
gates pass.

### 22.2 Commit gate

This design is ready to commit when:

- No VM deployment assumptions remain.
- Google-first authentication and exact allowlist are consistent across scope/model/API.
- The Demo resource list matches the USD 75/month owner gate.
- Background execution has a durable wake/lease/retry story.
- UIArtifact, Diagram, video, 3D, guest sharing, MSA, desktop, and mobile remain outside MVP-0.
- Markdown and Git whitespace checks pass.
