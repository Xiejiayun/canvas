import type { UiExperience, UiPresentation } from "./contracts.js";

/** Resolve a validated artifact's explicit style overrides without changing legacy fields. */
export function resolveUiPresentation(presentation: UiPresentation | undefined, experience?: UiExperience): UiPresentation {
  const resolved: UiPresentation = { ...presentation };
  for (const key of ["background", "color", "borderColor", "fontFamily"] as const) {
    const value = resolved[key];
    if (value?.startsWith("token:")) {
      const tokenName = value.slice(6);
      const token = experience?.tokens[tokenName];
      if (experience === undefined || !Object.hasOwn(experience.tokens, tokenName) || typeof token !== "string" || token.startsWith("token:")) {
        throw new TypeError(`presentation.${key}: token ${tokenName} must be a resolved string`);
      }
      resolved[key] = token;
    }
  }
  return resolved;
}
