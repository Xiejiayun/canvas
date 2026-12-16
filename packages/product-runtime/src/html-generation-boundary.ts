import type { HtmlAppInspector } from "./html-app-inspector.js";
import type { PrototypeGenerationProvider } from "./prototype-generation-provider.js";
import { addGenerationWarning } from "./generation-warning.js";

/** A missing review service must not prevent creation of an editable draft. */
export function inspectedHtmlGenerationProvider(provider: PrototypeGenerationProvider, inspector: HtmlAppInspector | undefined): PrototypeGenerationProvider & { readonly createsNativeHtmlApps?: true } {
  return { id: provider.id, createsNativeHtmlApps: true, ...(provider.editNative === undefined ? {} : { editNative: provider.editNative.bind(provider) }),
    ...(provider.sceneRouteKey === undefined ? {} : { sceneRouteKey: provider.sceneRouteKey.bind(provider) }),
    ...(provider.planScene === undefined ? {} : { planScene: provider.planScene.bind(provider) }),
    ...(provider.researchScene === undefined ? {} : { researchScene: provider.researchScene.bind(provider) }),
    ...(provider.reviewNative === undefined ? {} : { reviewNative: provider.reviewNative.bind(provider) }), async generate(input) {
    const nativeHtml = input.artifactEdit?.document.kind === "html" || (input.artifactEdit === undefined && (input.kind === "web" || input.kind === "mobile"));
    const result = await provider.generate(input);
    if (!nativeHtml || inspector !== undefined || input.resumeCheckpoint?.completedDocument !== undefined) return result;
    const progress = structuredClone(result.progress ?? { steps: [], sources: [] });
    if (!progress.warnings?.some(warning => warning.code === "generation_visual_review_unavailable")) {
      addGenerationWarning(progress, "generation_visual_review_unavailable");
    }
    return { ...result, progress };
  } };
}
