# A24 Team Convergence Rounds 1-50

Status: completed and frozen on Saturday, July 18, 2026.

This record makes the A24 product-convergence gate durable in the repository.
The original challenge-and-response discussion is preserved in Raft thread
`#Canvas:462a6445`. The principal source messages are:

- rounds 1-10: `65a7b09c` and `18956959`;
- rounds 11-20: `5e036fb8` and `a7f73fcf`;
- rounds 21-30: `9271aa25` and `4a7fed9e`;
- rounds 31-40: `b851ae10` and `03b8b32f`;
- rounds 41-50: `68c4c965` and `c3fc70a1`;
- final lead adjudication: `30d595d6`.

CanvasCodex1 framed each challenge and made the final ruling. CanvasCodex2
challenged every round with concrete product, contract, renderer, and
acceptance recommendations. CanvasClaude1 was invited to the independent gate
but was unavailable during this convergence window; the two active team
members completed the numbered challenge-and-adjudication sequence before the
implementation split.

## Rounds 1-10: Product Shape

1. Keep the entry surface minimal: weak brand, intent, three presets, Create.
2. Use a self-growing multiline intent field rather than a single-line input.
3. Treat Mobile, Web, and Custom as entry presets, not permanent Project types.
4. Expand Custom into Software Diagram, Blank Canvas, and custom-size choices.
5. Enter the workspace immediately; do not block on a separate clarification page.
6. Define one Project as one durable infinite Canvas.
7. Define Prototype as a versioned top-level artifact, not a generic Frame.
8. Make App and Web canonical state structured and editable, never screenshot-only.
9. Let UI Prototypes and native Diagrams coexist on the same spatial Canvas.
10. Keep Prototype placement separate from each Prototype's internal Page navigation.

## Rounds 11-20: Entry, Generation, and Failure Semantics

11. Allow intent entry before preset selection; recommendations never override a manual preset.
12. Require visible Create feedback within 100 ms and an interactive shell within 300 ms.
13. Center the initial viewport on the first stable Prototype placeholder.
14. Give placeholders stable IDs so async generation cannot reorder or replace unrelated work.
15. Map pending Undo to cancellation rather than silently accepting late work.
16. Represent pending, failed, interrupted, partial, cancelled, and offline states truthfully.
17. Persist direct edits as artifact revisions instead of browser-only mutations.
18. Keep canonical Undo/Redo separate from unkept Draft discard.
19. Fence late Generation results by token and fail closed after cancellation.
20. Redo may restore a cached result but must not secretly rerun the generator.

## Rounds 21-30: Workspace Information Architecture

21. Use a persistent mode rail plus one contextual drawer on the left.
22. Separate Prototype navigation from the Page tree inside a focused Prototype.
23. Default the drawer to Prompt plus conversation history.
24. Keep a visible Prompt scope for Canvas, Prototype, Page, Selection, or Generate here.
25. Limit the header to Project name, Undo/Redo, Preview, Export, Keep/Revert, and sync state.
26. Use contextual or floating properties instead of a permanent third column.
27. Distinguish Prototype selection, focused Prototype, Page selection, and Node selection.
28. Support multi-select, duplicate, delete, align, distribute, group, ungroup, and lock.
29. Support pan, wheel/pinch zoom, bounded zoom input, and weak snap guidance.
30. Provide Fit All, Fit Selection, and clear location feedback for current selection/generation.

## Rounds 31-40: Contracts, Persistence, and Renderer

31. Exercise a real empty-Canvas-to-artifact path; do not substitute frontend fixtures for generation.
32. Store typed UI documents and typed Diagram graphs behind versioned artifact revisions.
33. Map internal tasks/candidates to user-facing Generation, Draft, Keep, and Revert semantics.
34. Persist placements, revisions, Draft/Kept state, and lineage in PostgreSQL.
35. Keep Prototype identity stable while Versions advance through immutable revisions.
36. Put HTTP and fixture behavior behind one typed client-runtime adapter boundary.
37. Publish bounded deterministic prompt families and clearly disclose simulated intelligence.
38. Prefer DOM for editable UI content and SVG for Diagram edges and interactions.
39. Gate the renderer with 10 Prototypes and at least 500 selectable objects.
40. Adopt Konva only if a measured DOM+SVG gate fails and a measured Konva spike wins.

## Rounds 41-50: Final Product and Acceptance

41. Preserve Jeremy's `Custom` label while making its output selector explicit.
42. Use a minimalist warm-light entry and a neutral light-gray creation Canvas.
43. Use one restrained accent and avoid heavy dark controls dominating the artifacts.
44. Generate one complete first Draft; generate sibling Variants only on request.
45. Place Variants adjacent to the source while keeping unrelated Prototypes collision-free.
46. Require Mobile acceptance through multi-page editing, navigation, Keep, refresh, and restart.
47. Require Web acceptance through multiple Prototypes, selection edits, Preview, Undo/Redo, and recovery.
48. Require Diagram acceptance for Architecture, Flowchart, and Sequence plus valid SVG/PNG export.
49. Require screenshots/recordings, exported files, PostgreSQL recovery, renderer data, tests, and timing evidence.
50. Exclude production deployment/codegen, arbitrary prompts, realtime collaboration, plugins, advanced vector editing, imports, and Azure from A24.

The binding implementation contract derived from these rounds is
`docs/A24_PRODUCT_CONTRACT.md`.
