# Commercial design media: implementation and evidence

Canvas now supplies a curated catalog of 32 DiceBear CC0 avatar SVGs and six original Open Peeps CC0 illustrations to native HTML generation. The model selects literal paths; the host includes only the selected SVGs and their dedicated notices. Existing Lucide and typography resources keep their current behavior. No production image API, runtime DiceBear dependency or React build step is added.

The interactive [four-library showcase](../../examples/design-library-showcase.html) was committed separately to main in d9120ae.

## Source and license provenance

- DiceBear core 9.4.3; Notionists, Open Peeps, Initials and Identicon styles 9.4.2, used only at build time.
- Eight deterministic specimens per style. Initials metadata names the actual fixed letters and intended names so every provider can choose them correctly.
- Six unchanged SVG files from the official Open Peeps site.
- Original sources, seed/options, upstream code/style licenses, CC0 legal code and SHA-256 records: [media source directory](../../../packages/product-runtime/assets/html-design/media/).
- The generator verifies hashes, deterministic output and a narrow static SVG grammar; it rejects scripts, events, external resources and encoded paint URLs.

## Real model generation and edit

On 2026-09-15, the authenticated GitHub Copilot provider using gpt-5.6-sol generated a Chinese community prototype. It chose six Notionists avatars, one original Open Peeps illustration and existing Lucide bookmark icons. It then changed only the requested welcome-title copy.

| Phase | Source files | Source bytes | Selected new media | Dedicated media notices | Render/flow checks |
|---|---:|---:|---:|---:|---:|
| Generated | 17 | 344,518 | 7 | 2 | 4/4 |
| Edited | 17 | 344,524 | 7 | 2 | 4/4 |

Each phase exercised both the standalone sandboxed HTML export and the original-source ZIP at 1280px and 390px. Checks covered the empty-favorites state, favorite/count synchronization, saved-only filtering, removal while filtering, and restoring all six members. Images decoded with visible drawing pixels, with no external resource requests, runtime errors, unnamed controls or horizontal overflow in these tested views.

Only index.html changed during the edit. All 14 existing canvas-assets files, including SVGs, typography, icons and license notices, remained byte-identical. Every ZIP source entry matched its canonical file.

The generated document hash was 751d45498e72824dddab8f7563f9adc7eaedbfb88a5cf0f730776099bd22797d; the edited document hash was 8b124da9faea9e3ddc950e4634089c57a42292795427fad6beef56165aac9d47.

### Rendered review

The desktop and mobile screenshots were visually reviewed in addition to automated checks. The selected hand-drawn avatar style remains consistent across the six members; the original illustration retains its character and fits the editorial welcome section. Member content reflows to one column on mobile. The edit changes the title while preserving the composition, media and member content.

This is evidence for one real generated-and-edited scenario and the separately rendered catalog, not a general design-quality benchmark or full production UI/persistence acceptance. The welcome section intentionally uses a spacious editorial composition.

![Generated desktop welcome](generated-desktop.png)

![Generated desktop member list](generated-members.png)

![Generated mobile member list](generated-mobile.png)

![Edited title with unchanged artwork and layout](edited-desktop.png)

## Browser and regression coverage

The catalog test renders all 38 assets through Chromium and Firefox, both original source and sandboxed HTML, at desktop/mobile widths. It checks actual pixels and a literal alternate-avatar interaction, not just SVG syntax.

![Actual catalog render through the original-source path](catalog-render.png)

Focused regressions cover source budgets, exact ZIP bytes, untouched authored SVGs, legacy notices, protected family notices, missing names, custom assets, Responses/Chat planning, Copilot catalog discovery and source-preserving edits. Script references use their actual HTML consumers, with module-relative new URL behavior and import-cycle handling.

Verification commands:

    node scripts/generate_html_design_media.mjs --check
    pnpm --filter @societas/product-runtime exec tsx --test test/html-design-media-data.test.ts test/html-design-media.test.ts test/html-design-media-integration.test.ts test/html-design-media.browser.test.ts
    pnpm --filter @societas/prototype-artifacts exec tsx --test test/html-script-references.test.ts
    pnpm exec tsx scripts/verify_html_design_media_live.ts --preflight
    pnpm exec tsx scripts/verify_html_design_media_live.ts
    pnpm verify

Set HTML_ASSET_BROWSER_ENGINE=firefox to repeat the browser case in Firefox. The live script saves sanitized progress, inspections, source, ZIPs, hashes and screenshots under ignored output/commercial-design-assets/live. Its --verify-existing mode rechecks saved real outputs without another model call.

## Review corrections

Independent review found and prompted corrections for custom-media compatibility, script/document URL bases and family-notice replacement. The final parser-based collector reuses the renderer package's existing Acorn/parse5 dependencies instead of guessing a script's page from its directory. Initials mappings were also added to both shared model guidance and the detailed Copilot catalog.

The earlier docs-only main CI failed because a Desktop test predated the UI UX Pro Max license addition. That failure also existed on its parent main commit. The expectation was corrected without dropping the notice; the later main CI-pipeline update includes the same correction.
