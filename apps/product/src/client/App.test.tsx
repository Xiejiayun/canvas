import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { App } from "./App";

describe("A25 product client", () => {
  it("renders session history beside the search-style prompt", () => {
    const markup = renderToStaticMarkup(<App />);

    expect(markup).toContain("History");
    expect(markup).toContain("What do you want to make?");
    expect(markup).toContain('aria-label="Creation prompt"');
    expect(markup).toContain("Enter");
  });

  it("renders the deterministic renderer workspace from the query switch", () => {
    const originalWindow = globalThis.window;
    Object.defineProperty(globalThis, "window", {
      configurable: true,
      value: { location: { search: "?rendererSpike=1" } },
    });

    try {
      const markup = renderToStaticMarkup(<App />);
      expect(markup).toContain("Opening Canvas");
    } finally {
      Object.defineProperty(globalThis, "window", { configurable: true, value: originalWindow });
    }
  });
});
