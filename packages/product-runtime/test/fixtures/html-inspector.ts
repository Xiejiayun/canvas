import type { HtmlAppInspector, HtmlAppInspection } from "../../src/html-app-inspector.js";

/** Protocol-shaped fixture only; real browser acceptance is run separately. */
export function htmlInspectorFixture(onInspect?: (input: Parameters<HtmlAppInspector["inspect"]>[0]) => void): HtmlAppInspector {
  return { async inspect(input) {
    onInspect?.(input);
    const count = input.probes?.length ?? 0;
    const screenshots: HtmlAppInspection["screenshots"] = Array.from({ length: count + 1 }, (_, index) => ({
      label: index === 0 ? "initial" : index === count ? "after-probes" : `after-probe-${index}` as HtmlAppInspection["screenshots"][number]["label"],
      mediaType: "image/png", base64: "cG5n", bytes: 3, sha256: `sha256:${"1".repeat(64)}`, ...input.viewport,
    }));
    return { schemaVersion: 1, inspectionId: input.inspectionId, htmlContentHash: input.htmlContentHash, viewport: input.viewport,
      screenshots,
      interactiveControls: 1, findings: [], probes: (input.probes ?? []).map(probe => ({ type: probe.type, selector: probe.selector, ...(probe.expect === undefined ? {} : { expect: probe.expect }), status: "passed" })), rendererVersion: "unit-fixture" };
  } };
}
