import { isNativeGenerationKind, type NativeGenerationKind } from "@societas/editable-artifact-contracts/metadata";
import type { PrototypeGenerationInput, PrototypeGenerationProvider } from "./prototype-generation-provider.js";
import type { NativeGenerationInput } from "./native-artifact-generation.js";

export async function generateRequestedArtifact(provider: PrototypeGenerationProvider, input: Omit<PrototypeGenerationInput, "kind"> & { kind: PrototypeGenerationInput["kind"] | NativeGenerationKind }
  & Pick<NativeGenerationInput, "stageResource" | "readResource" | "readResourceBinding">) {
  if (isNativeGenerationKind(input.kind)) {
    if (input.artifactEdit !== undefined) throw new TypeError("Native documents use their native editing workflow.");
    const nativeInput = { ...input, kind: input.kind };
    // App and diagram requests do not need the native renderer or its persistence dependencies.
    const { generateNativeArtifact } = await import("./native-artifact-generation.js");
    return generateNativeArtifact(provider, nativeInput);
  }
  return provider.generate({ ...input, kind: input.kind });
}
