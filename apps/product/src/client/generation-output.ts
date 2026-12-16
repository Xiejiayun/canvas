import { isDiagramType } from "@societas/prototype-artifacts/light";
import type { GenerationOutputChoice } from "./GenerationPurposeControl";
import type { GenerationRequest } from "./model";

/** A deliberate output choice takes precedence over prompt keywords. */
export function generationOutputSelection(output: GenerationOutputChoice, automaticKind: NonNullable<GenerationRequest["artifactKind"]>): { kind: NonNullable<GenerationRequest["artifactKind"]>; purpose?: "design" | "prototype" } {
  if (output === "auto") return { kind: automaticKind };
  if (output === "diagram") return { kind: isDiagramType(automaticKind) ? automaticKind : "diagram" };
  if (output === "poster" || output === "scene") return { kind: output };
  return { kind: automaticKind === "mobile" ? "mobile" : "web", purpose: output };
}
