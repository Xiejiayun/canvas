import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { App } from "./App";

describe("App", () => {
  it("renders the product scaffold status", () => {
    const markup = renderToStaticMarkup(<App />);

    expect(markup).toContain("Societas Canvas");
    expect(markup).toContain("Phase 0 scaffold online");
  });
});
