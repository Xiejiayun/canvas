import { GenerationFailure } from "./generation-failure.js";
import type { HtmlAppInspector } from "./html-app-inspector.js";
import type { PrototypeGenerationProvider } from "./prototype-generation-provider.js";

export function assertHtmlAppInspectionAvailable(inspector: HtmlAppInspector | undefined, nativeHtml: boolean): void {
  if (nativeHtml && inspector === undefined) throw new GenerationFailure("generation_visual_review_unavailable");
}

/** Published generation hosts require review; standalone providers may still be used in isolation. */
export function inspectedHtmlGenerationProvider(provider: PrototypeGenerationProvider, inspector: HtmlAppInspector | undefined): PrototypeGenerationProvider {
  return { id: provider.id, async generate(input) {
    const nativeHtml = input.artifactEdit?.document.kind === "html" || (input.artifactEdit === undefined && (input.kind === "web" || input.kind === "mobile"));
    assertHtmlAppInspectionAvailable(inspector, nativeHtml);
    return provider.generate(input);
  } };
}
