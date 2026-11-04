# Canvas native Poster editor

This package embeds the pinned Poster editor as ordinary React components. It
does not create another React root or use the UniDocs View/Host runtime.

## Host integration

`PosterEditor` accepts `content`, `revisionId`, `placementId`, optional
`initialDraft`, `readOnly` and `active`, plus these project-authorized ports:

- `resolveResource(reference)` reads a resource bound to the current project.
- `stageResource(request)` stages verified bytes and returns a Canvas resource
  reference. Uploading does not commit a revision.
- `onSave(content, {baseRevisionId, placementId, editSequence})` performs the
  host's atomic revision CAS and Placement pin update. It must return the real
  `{revisionId}`. This runs only for Save/Ctrl+S or an explicit Agent handoff.
- `onDraftChange(content, {draft, dirty, baseRevisionId, placementId,
  editSequence, resourceState, cleared?})` journals a recoverable draft after a logical editing
  operation (350 ms debounce). Persist `draft` and pass it back as `initialDraft`.
  Persist the envelope even when `content` is null: `resourceState: 'local-only'`
  means new resources exist in its ZIP but have no staged Canvas references.
  Journaling never uploads resources and works while staging is offline or denied.
  When all references exist, `resourceState: 'complete'` supplies optional preview
  `content`; it is not a formal version. Save alone stages new original bytes.
  Reopen can hydrate formal resources from the retained ZIP without a network
  read, only when their IDs, byte lengths and SHA-256 match references already
  present in the host-provided authorized `content`. Other references use the
  host reader; the archive cannot introduce new resource access.
- Optional `download`, `onSelectionChange`, `onDirtyChange`, `onComment` and
  `onError` integrate Canvas's download, selection and status surfaces.

Set `showSaveAction={false}` when the host supplies the version-save button.
This only removes the duplicate toolbar action; Ctrl+S and the ref's `save()`
still use the same authorized save port. Native **导出当前内容** exports the
editor's current content, including unsaved changes, without saving a version.
Canvas's separate **导出已保存版本** action exports its pinned saved revision.

The React ref exposes `save`, `flushDraft`, synchronous `captureDraft`, and
`canClose`. Before switching or closing, the host must respect `canClose()` and
await `flushDraft()`. IME/rich-text/path transactions must finish or be explicitly
cancelled first. `captureDraft()` is the synchronous pagehide escape path; when
an original draft is unreadable it throws rather than replacing that original.
During loading it returns the original envelope; close during initialization does
not write a new draft before the original has finished restoring.
The host must retain the original envelope on all failures and enforce its own
storage quota and monotonic write/session ordering. Base64 can be up to 4/3 of
the existing 8 MiB compressed draft budget. History is capped at 30 operations.

One session belongs to one Placement. Remount to explicitly reset or discard a
conflicted session. New revision props do not replace a dirty draft; a matching
save acknowledgment only advances the saved base. If A is saved while the user
edits B, A becomes formal and B remains recoverable with the advanced base.
Only the newest asynchronous revision request can publish. If `initialDraft`
is explicitly supplied with `readOnly`, its recoverable content is displayed and
captured without writing it; immutable history views should omit `initialDraft`.

`PosterPreview` takes `content`, `revisionId`, `placementId`, `resolveResource`,
optional `pageId` and `width`. It uses the actual renderer without registering
editing commands. Preview identity includes revision and Placement; immutable
font, image and layout caches can be shared through their original leases.

`exportPosterContent(content, resolveResource, options)` renders captured saved
content directly, without opening an editor/draft or triggering a download.
It returns bytes, media type, page count and raster/SVG dimensions. Options select
PNG/JPEG/SVG with a page ID (raster multiplier 1 or 2), or PDF with ordered page
IDs and quality 0.1–1. PDF uses screen defaults and preserves structured
`PosterExportReviewRequiredError` codes `needs_confirmation` and `needs_batches`.
Raster text rejection uses `PosterTextExportError` (`poster_text_invalid`) with
bounded page/element findings and measured wrapped heights, so generation can
repair the specific frames while preserving the original copy. Export still
rejects overflow and missing glyphs. This is a reviewed adaptation in the source
manifest; the byte-exact upstream renderer remains retained.
An optional AbortSignal cancels supported engine work; the host must also close
its isolated browser context when cancelling an entire server render.

The root is marked `nodrag nopan nowheel` and `data-keyboard-owner="poster"`
when active. Board-level capture handlers must respect that ownership. CSS is
scoped under `.canvas-poster-editor`; the target browser must support CSS
`@scope`. The editor requires a bounded nonzero container height (minimum 480px).

## Retained features and explicit boundaries

The package retains native editable multi-page templates, layers and transforms,
grouping, drawing/Bezier paths, rich text and IME, uploaded fonts/images, component
libraries, charts/tables, bulk creation, page resizing and migration previews.
PNG/JPEG/SVG/PDF/`.poster` use the original engines and budget/cancel behavior.
PDF uses RGB; v4 text becomes paths, unsupported effects rasterize as reported.
CMYK, PDF/X and ICC conversion are not provided.

Canvas drafts/recovery files have a distinct `canvas.poster.*` format and real
string revision IDs. Native `.poster` and cross-document clipboard formats are
preserved. The old UniDocs recovery RPC/merge UI and bootstrap files are excluded;
the pure domain merge remains in poster-core for the host's future conflict flow.
There is no second version service or claim of real-time intra-poster collaboration.

Original builtin fonts, photos and WASM come from poster-core's fixed static
asset exports. Byte length and SHA-256 are checked before use. Glyph coverage is
generated from those exact font bytes using fontkit 2.0.4. No document-controlled
URL or system-font fallback replaces a failed asset. Shared caches retain the
upstream accounting limits; these are not total browser/GPU memory limits.

## Provenance and checks

Baseline: [Xiejiayun/poster](https://github.com/Xiejiayun/poster/tree/8627c60533f3f093eb3e5f4409a0fa9f902db9ac).
`provenance/source-manifest.json` records every original source hash and adapted
hash. `provenance/upstream` retains byte-exact originals, so every adaptation is
reversible and inspectable without another checkout. MIT licensing and original
asset notices remain in this package and poster-core. The upstream dirty M7 work
is not included.

Adaptations change imports, string revision identity, host persistence, static
asset loading, event/CSS scope and ordinary React entry/lifecycle. Eight lint
cleanup sites remove unused destructuring/imports and preserve PDF cleanup errors
alongside the original render error. The package uses the upstream strict typing
baseline with `noUncheckedIndexedAccess: false`; Canvas-owned public ports remain
strictly typed.

Run the workspace `artifacts:prepare` first, then
`pnpm --filter @societas/poster-editor typecheck`, `test`, and `verify:source`.
The editor build emits JavaScript, declarations and CSS; the package entry imports
its CSS automatically. Product consumes the declarations without inheriting the
upstream source compilation unit. Browser smoke exercises this compiled entry.
Regenerate verified static catalogs with
`node scripts/build-asset-catalog.mjs`. `pnpm --filter @societas/poster-editor test:browser`
uses Canvas's exact Playwright 1.61.1 and an installed Chromium; an optional repository path selects an existing
Playwright runner without changing that repository. The test host is explicitly
isolated from production authorization and writes outputs to
`output/poster-editor-browser`.

Browser smoke covers six real template pages, second-page Chinese rich-text/IME,
builtin font change, formal save/reopen, independent placements, keyboard ownership,
offline image recovery and online save, close during loading, native-file import
and all five export formats. Production acceptance additionally needs
the actual Canvas server authorization/CAS/draft retention integration, network
failure/revocation paths, user-font upload and navigation/unload guards.
