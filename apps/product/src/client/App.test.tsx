import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { App } from "./App";

describe("A24 product client", () => {
  it("renders the minimal intent entry by default", () => {
    const markup = renderToStaticMarkup(<App />);

    expect(markup).toContain("What do you want to create?");
    expect(markup).toContain("Mobile App");
    expect(markup).toContain("Web App");
    expect(markup).toContain("Custom");
  });

  it("renders the deterministic renderer workspace from the query switch", () => {
    const originalWindow = globalThis.window;
    Object.defineProperty(globalThis, "window", {
      configurable: true,
      value: { location: { search: "?rendererSpike=1" } },
    });

    try {
      const markup = renderToStaticMarkup(<App />);
      expect(markup).toContain("A24 renderer gate · 10 prototypes / 500 objects");
      expect(markup).toContain('aria-label="Infinite prototype canvas"');
      expect(markup).toContain("Architecture");
      expect(markup).toContain("10 prototypes · 500 objects");
    } finally {
      Object.defineProperty(globalThis, "window", { configurable: true, value: originalWindow });
    }
  });
});
