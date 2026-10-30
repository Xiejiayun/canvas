# A24 Intent-First Infinite Canvas Product Contract

> Historical A24 product contract. Later decisions use the precedence stated
> in [the A26 contract](A26_PRODUCT_CONTRACT.md). See the [README](../README.md)
> for currently supported behavior; this record is not current acceptance.

Status: frozen for implementation on Friday, July 17, 2026.

This document supersedes the A23 operator-dashboard interaction model for the
product Demo. Existing lifecycle, candidate, apply, undo, relay, and PostgreSQL
capabilities remain internal infrastructure; users interact with Projects,
Prototypes, Pages, Generations, Drafts, Keep, Revert, and History.

## 1. Product promise

A user describes an intent, chooses `Mobile App`, `Web App`, or `Custom`, and
enters an infinite creation workspace. One Project owns one infinite Canvas.
The Canvas can contain multiple editable Prototypes, and every App or Web
Prototype owns an independent interactive Page tree. Software diagrams are
native editable nodes and edges, not screenshots.

The first release must make this product direction obvious without exposing
task, attempt, candidate, provider, database, or relay terminology.

## 2. Entry experience

The entry surface is a minimal light interface with:

- one self-growing intent field;
- three explicit presets: `Mobile App`, `Web App`, and `Custom`;
- one Create action;
- lightweight example prompts only when they reduce empty-state uncertainty.

`Custom` is a free output-type selection path. Its first release selector must
include Software Diagram, Blank Canvas, and custom format/size choices. It may
also let the user return to Mobile App or Web App.

The user may type before choosing a preset. The product may recommend a preset,
but Create requires an explicit selected value and never overwrites a manual
choice.

Create must produce visible feedback within 100 ms and a usable workspace shell
with a stable placeholder within 300 ms. Network Project creation and model work
must not block entry into the workspace.

## 3. Canonical product model

- **Project**: one durable user workspace.
- **Canvas**: the Project's infinite spatial surface.
- **Prototype**: a top-level versioned artifact placed on the Canvas.
- **Page**: an ordered screen/document inside one App or Web Prototype.
- **Node**: a typed editable object inside a Page or Diagram.
- **Variant**: a sibling Prototype created for spatial comparison.
- **Version**: the revision history of one Prototype.
- **Generation**: the user-visible execution derived from an internal task and
  attempt.
- **Draft**: a generated Prototype or Version visible for editing/comparison but
  not yet kept as the canonical Board revision.
- **Keep**: accept a Draft through the existing apply boundary.
- **Revert**: discard an unkept Draft or create an undo transaction after Keep.

The Board stores top-level Prototype placement and pinned artifact revisions.
Page and Node IDs live inside the artifact document and are not expanded into
large Board transactions.

## 4. Workspace information architecture

The workspace uses three persistent regions:

1. a minimal header;
2. a left mode rail plus contextual drawer;
3. the remaining area as the infinite Canvas.

The header contains Project name, Undo, Redo, Preview, Export, and a truthful
save/sync indicator. Share stays hidden until a real permissioned link exists.

The left drawer defaults to Prompt plus conversation history. The rail provides:

- Prompt / conversation;
- Tools;
- Prototypes;
- Assets;
- Layers;
- Properties;
- History.

Prompt remains accessible in every mode. Its scope chip is always visible and
can target Canvas, Prototype, Page, Selection, or Generate here. Generate here is
a new-Prototype scope with a spatial anchor, not a separate domain level.

## 5. Infinite Canvas interaction

The first release must support:

- pan and wheel/pinch zoom;
- zoom out, zoom in, and percentage input;
- Fit All and Fit Selection;
- locate current Generation and current selection;
- multi-select, copy/paste, duplicate, delete;
- align, distribute, group/ungroup, and Prototype lock;
- weak snap guidance and collision-aware automatic placement.

The default visual direction is a warm light interface, a neutral light-gray
Canvas, weak dot grid, dark text, and one restrained accent. Prototype spacing is
at least 96 px; Pages inside one Prototype use at least 32 px spacing. Variants
default to horizontal placement; unrelated new Prototypes default below the
current group unless Generate here supplies an anchor.

Single click selects a Prototype for spatial movement and comparison. Double
click or Enter enters internal editing. Escape returns to Prototype-level focus.
Internal editing shows a Canvas / Prototype / Page breadcrumb.

## 6. App and Web Prototype contract

Mobile and Web output must be structured, editable, interactive multi-page
Prototypes. Screenshots may be cached previews but are never canonical state.

The minimum editable hierarchy is:

- Prototype;
- Page;
- layout container;
- primitive or typed component node;
- text;
- image or icon.

The first release supports declarative page navigation and safe local component
interactions. Preview runs in an isolated modal or full-screen sandbox so edit
gestures cannot conflict with runtime clicks. Arbitrary JavaScript, top
navigation, popups, same-origin access, and default external network access are
not allowed.

Mobile defaults to 390 x 844. Web defaults to 1440 x 1024. These are templates,
not schema limits; the contextual Properties surface can change presets or use a
custom size.

## 7. Diagram contract

Software Diagram is a native structured artifact with editable nodes and edges.
The first release includes Architecture, Flowchart, and Sequence presets.
Sequence diagrams use typed lifeline and ordering constraints rather than being
treated as unconstrained generic connectors.

The Connector tool is shared at the gesture level but writes typed payloads:

- UI navigation or interaction edge;
- Diagram edge;
- optional Canvas annotation edge.

The Diagram flow must support node creation/deletion, text editing, connecting,
alignment, distribution, local prompt edits, and valid SVG and PNG export.

## 8. Generation, Draft, Keep, and undo

The first Generation creates one complete multi-page Draft Prototype. The user
may then request two sibling Variants for comparison.

Internal infrastructure maps to the product as follows:

| Internal | Product |
| --- | --- |
| Task + Attempt | Generation |
| Candidate set/revision | Draft Prototype or Draft Version |
| Candidate preview | Draft projection on the Canvas |
| Candidate apply | Keep |
| Undo transaction | Revert after Keep |

A pending Generation owns a stable ID and placeholder. Undo while pending means
Cancel and remove the untouched placeholder. A cancelled token rejects late
results. If the user has already added content to the placeholder, cancellation
stops Generation but preserves the edited Draft.

Failed Generations preserve location and prompt and expose Retry, Edit prompt,
and Delete. Partial success keeps validated editable content and marks it
Incomplete. Offline generation requests stay explicitly queued for manual retry;
the first release does not silently run them later.

## 9. Persistence and recovery

Jeremy's acceptance Demo requires PostgreSQL canonical persistence. Browser
storage is limited to non-canonical preferences such as viewport, drawer mode,
and an unsent prompt draft.

Refresh and service restart recovery must preserve:

- Project intent;
- Prototype placement;
- Page and Node documents;
- artifact versions;
- Draft or Kept state;
- terminal Generation state;
- Keep and undo/redo lineage.

A Generation interrupted by service restart is restored as Interrupted with a
Retry action unless the provider exposes a proven idempotent resume contract. It
must never silently rerun.

## 10. Deterministic Demo generator

The Demo may use a deterministic structured generator instead of a general LLM.
It must still execute the real empty-Canvas to artifact to Draft to Keep to
PostgreSQL flow. It cannot inject fixture UI directly into React state.

The generator must publish its supported prompt families and visibly identify
itself as a Demo generator. The first set covers:

- one multi-page Mobile App template family;
- one multi-page Web App template family;
- Architecture, Flowchart, and Sequence Diagram families;
- bounded text, style, layout, navigation, and node/edge modifications.

## 11. Client-runtime port

The client integrates through a product-facing adapter. Endpoint naming may vary,
but the operations and response semantics are fixed:

- create or load Project workspace;
- read the Canvas with placements and pinned artifact revisions;
- submit a Generation with explicit scope and spatial anchor;
- read Generation status and conversation entries;
- read Draft artifact documents;
- Keep or discard an unkept Draft;
- submit direct-edit transactions;
- undo and redo canonical transactions;
- read Prototype version history;
- export a Diagram revision as SVG or PNG.

The adapter converts lifecycle and candidate errors into product states. Client
components must not depend on lifecycle response shapes or candidate IDs.

## 12. Renderer gate

The preferred first implementation is a DOM transform surface for App/Web
content with an SVG interaction/connector layer. It must be measured with 10
Prototypes and 500 selectable nodes.

The gate is:

- continuous pan/zoom close to 60 fps on the Demo machine;
- selection feedback under 50 ms;
- 10% to 400% zoom;
- readable text and working IME editing;
- reliable double-click focus and keyboard escape;
- connector hit-testing and dragging.

Konva is adopted only if this spike fails the interaction/performance gate and a
measured Konva spike passes it. The product does not choose a bitmap renderer
merely because the surface is called a Canvas.

## 13. Acceptance flows

### Mobile

Enter an intent, create a multi-page interactive Mobile Prototype, edit text and
a component, prompt-edit the current Page, generate sibling Variants, preview
page navigation, Keep, refresh, restart the service, and recover the same state.

### Web

Create a multi-page Web Prototype, place another Prototype, edit a selected
container through Properties, prompt-edit Selection or Prototype scope, compare
Variants, Preview, Undo/Redo, refresh, and recover after restart.

### Diagram

Choose Custom and Software Diagram, generate a native Architecture, Flowchart,
or Sequence Diagram, add/delete nodes, edit labels, connect, align/distribute,
prompt-edit a selection, export valid SVG and PNG, refresh, and recover after
restart.

Acceptance evidence includes uncut recordings, key screenshots, exported files,
refresh and service-restart recovery, PostgreSQL evidence, the 10/500 renderer
measurement, Create timing, focused tests, full verification, and real-PostgreSQL
acceptance tests.

## 14. Explicit non-goals

- production code generation, deployment, or arbitrary imports;
- arbitrary prompt understanding;
- real-time multi-user collaboration and permissioned sharing;
- complete design-system/component-variant support;
- plugins and third-party asset search;
- complex animation and professional vector-path editing;
- automatic responsive breakpoint generation;
- Figma or Sketch import;
- Azure deployment for this acceptance cycle;
- ERD and mind-map presets in the first release.
