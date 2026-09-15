# HTML App quality and release

The user approved improving the complete HTML App experience, creating a pull request targeting main, and deploying the verified result. This specification records that authorized work.

## Outcome

Improve the general prompts and generation pipeline across varied visual styles and two deliverable purposes. Page design requires concrete content, copy, composition and visual review for every page. Interactive prototypes additionally require working local journeys and consistent states. Both need deliberate visual direction, legible typography, suitable imagery and responsive layouts. The system classifies purpose from the request and permits an explicit user override. The same canonical files and purpose survive editing, persistence, previews and downloads.

This work builds on native HTML Apps and existing visual content editing. It preserves account isolation, the offline App sandbox, source identity and existing diagram/node documents. A client-side App must accurately represent local actions; it must not claim a real payment, booking or backend write occurred.

## Design

1. Replace abstract aesthetic instructions with a concrete design process: resolve design/prototype purpose, determine the audience and primary task, choose a fitting visual language, plan each design page's content and composition, then author and inspect its actual rendering. No style enum, house palette, font pairing or shared dashboard shell is mandatory. Explicit purpose overrides take priority; edits preserve an existing purpose, with legacy HTML edits defaulting to prototype. New Auto requests are classified by the model.
2. Supply licensed portable typography and visual assets without requiring model-generated base64, runtime CDNs or network access. Materialized assets become canonical source files and ship in exports with their license notices. Existing edits preserve unaffected source.
   The user's supplied iOS screenshot is one reference-input example, not a universal target or a bespoke design to perfect. Add genuine image inputs from composer uploads/paste and existing Image workflows. A design reference guides the model; a page asset is embedded as actual raster content in portable source. Project images are resolved from authorized immutable revisions; independent local sessions use bounded validated image inputs. Initial generation and screenshot review see the supplied reference pixels.
3. Add an isolated HTML inspection endpoint to the existing browser runner, implemented for both supported Chromium and production Firefox. Inspect the exact canonical rendered HTML at a specified viewport, return screenshots and factual DOM/runtime findings, and optionally execute bounded click/fill/press probes. Network and parent credential access remain blocked.
4. Give the generation model those screenshots. Copilot receives binary image tool results; compatible Responses/Chat providers receive image inputs during refinement. Review product fit/content density, design expression, visual craft, purpose-specific completeness and technical validity separately. Design controls may be static; prototype controls require working behavior, including intermediate states, reopen/return and derived-view consistency. Final submission must match reviewed source across every HTML page at desktop/mobile widths. A source change invalidates older evidence.
5. Fix reproduced resource and editing/preview defects that impair real App quality. Preserve static/dynamic resource parity and explain failures in the actual UI.
6. Run real model generation through the product with durable PostgreSQL, then edit, save, Keep, reload, restore and reopen exports. Evaluate representative briefs in addition to contract tests and inspect the resulting desktop/mobile screenshots.

## Inspection contract

`HtmlAppInspector.inspect({ inspectionId, html, htmlContentHash, viewport: { width, height }, probes?, signal? })` returns source-linked screenshots, findings, probe outcomes and renderer version. Probes accept selectors and explicit click/fill/press actions, never arbitrary JavaScript or a URL. Report concrete runtime errors, horizontal overflow, broken images and basic accessible naming problems; warnings must remain distinguishable from blocking failures. Screenshot review is performed by the model and by release acceptance, not inferred from an empty findings array.

## Acceptance and evidence

- Both generation providers use the design instructions and real screenshot feedback when the production inspector is configured. Generation failures and unavailable review capability are explicit.
- HTML submission cannot reuse review evidence after canonical files change. Review covers every generated HTML entrypoint at desktop and mobile widths.
- Real browser tests cover runtime faults, overflow, inaccessible controls, probe behavior, cancellation, network isolation and request/response provenance; production Firefox is included.
- Real generation demonstrates multiple visual directions for the same task/content, plus an unconstrained different-domain brief. Review screenshots and report visual distinctions, content-density tradeoffs and strict failures honestly. Improve shared prompts/review from findings; do not hand-edit samples to make acceptance green.
- Real design-mode generation automatically selects design, plans concrete content for multiple pages, retains every planned entrypoint and reviews every page at desktop/mobile widths. Explicit switching to prototype changes the behavior contract and preserves canonical identity. Verify static design controls do not trigger mandatory prototype interactions.
- Reference image and page-asset inputs reach actual model requests and canonical exports. Preserve the existing diagnostic example's findings; there is no requirement to perfect that one visual style.
- Local Desktop models also receive genuine isolated screenshots through a hidden Electron window with no application preload, persistent session, visible window or host credential access. Verify native operation and cancellation on the actual Electron runtime.
- The real product create/edit/save/Keep/reload/history/export flow passes using an isolated real database and real model inference. Source/replay tests are labeled separately.
- Repository `pnpm verify`, relevant PostgreSQL contracts, final diff review, container/runtime checks and GitHub PR CI pass for the delivered commit.
- Create a PR with base main. Deploy the reviewed commit through the existing image-digest/template-preserving procedure, retaining a rollback template. Verify ready revision, traffic, health/readiness, authentication and real changed behavior on the deployed version.
- Record source commit, checks, representative screenshots, release image digests and revision in a Chinese evidence report. Do not include credentials or claim blanket commercial certification from a narrow test.
