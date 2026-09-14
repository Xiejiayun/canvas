import type { PrototypeGenerationProvider } from "./prototype-generation-provider.js";
import type { PrototypeSemanticEditInput, PrototypeSemanticEditProvider, PrototypeSemanticEditResult } from "./prototype-semantic-edit-provider.js";
import { validateScopedArtifactEdit } from "./scoped-artifact-edit.js";

/** Uses the selected account provider's existing tool/lifecycle path, then produces a reviewable document. */
export class AccountPrototypeSemanticEditProvider implements PrototypeSemanticEditProvider {
  readonly id = "account-model-connection";
  constructor(private readonly provider: PrototypeGenerationProvider) {}

  async edit(input: PrototypeSemanticEditInput): Promise<PrototypeSemanticEditResult> {
    if (input.document.kind === "blank") throw new Error("Blank artifacts do not expose editable semantic content.");
    const artifactEdit = {
      document: input.document, scope: input.scope, semanticObjectIds: input.semanticObjectIds,
      ...(input.pageId === undefined ? {} : { pageId: input.pageId }),
    };
    const result = await this.provider.generate({
      ...(input.purpose === undefined ? {} : { purpose: input.purpose }),
      ...(input.referenceImages === undefined ? {} : { referenceImages: input.referenceImages }),
      kind: input.document.kind === "ui" || input.document.kind === "html" ? input.document.preset : input.document.diagramType,
      prototypeId: input.document.prototypeId, intent: input.intent, now: input.now, artifactEdit,
      ...(input.modelId === undefined ? {} : { modelId: input.modelId }),
      ...(input.promptContext === undefined ? {} : { promptContext: input.promptContext }),
      ...(input.signal === undefined ? {} : { signal: input.signal }),
      ...(input.onProgress === undefined ? {} : { onProgress: input.onProgress }),
      ...(input.onInteraction === undefined ? {} : { onInteraction: input.onInteraction }),
    });
    return {
      document: validateScopedArtifactEdit(artifactEdit, result.document, input.now), providerId: result.providerId,
      previewRefs: input.scope === "prototype" ? [input.document.prototypeId] : input.scope === "page" ? [input.pageId!] : [...input.semanticObjectIds],
      summary: `Prepared ${input.scope} edits with ${result.providerId}; document and scope invariants passed.`,
    };
  }
}
