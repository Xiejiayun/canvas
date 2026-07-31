import { createRef } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { App } from "./App";
import { CanvasAssistant } from "./WorkspaceShell";
import { createInitialWorkspaceState, workspaceReducer } from "./workspace-state";

describe("A25 product client", () => {
  it("renders session history beside the search-style prompt", () => {
    const markup = renderToStaticMarkup(<App />);

    expect(markup).toContain("History");
    expect(markup).toContain("What do you want to make?");
    expect(markup).toContain('aria-label="Creation prompt"');
    expect(markup).toContain("Enter");
    expect(markup).toContain("Examples");
    expect(markup).toContain("Payment architecture");
    expect(markup).not.toContain("Creative intelligence online");
    expect(markup).not.toContain("Start with a signal");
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

  it("keeps Canvas Chat visible with Codex-style generation progress", () => {
    const state = workspaceReducer(createInitialWorkspaceState(), { type: "generationStarted", placeholderId: "pending", anchor: { x: 0, y: 0 }, label: "Generating Diagram" });
    const markup = renderToStaticMarkup(<CanvasAssistant state={state} dispatch={() => undefined} onPrompt={() => undefined} onGenerateVariants={() => undefined} inputRef={createRef<HTMLTextAreaElement>()} />);

    expect(markup).toContain("Canvas Chat");
    expect(markup).toContain("Working");
    expect(markup).toContain("0 of 4 steps");
    expect(markup).toContain("Understanding the request");
    expect(markup).toContain("Ask Canvas to create or change something");
    expect(markup).not.toContain("Build with Canvas");
  });
});
