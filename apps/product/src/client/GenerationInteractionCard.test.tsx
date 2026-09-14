import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { GenerationInteractionCard } from "./GenerationInteractionCard";

const permission = { id: "permission-1", kind: "permission" as const, toolName: "write_file", description: "Save the generated artifact" };

describe("generation interaction lifetime", () => {
  it("keeps responses and cancellation available without an expiry", () => {
    const markup = renderToStaticMarkup(<GenerationInteractionCard interaction={permission} onRespond={async () => undefined} />);
    expect(markup).toContain("Waiting for your response.");
    expect(markup).toContain("Approve once");
    expect(markup).toContain("Reject");
    expect(markup).toContain("Cancel generation");
    expect(markup).not.toContain("disabled");
    expect(markup).not.toContain("Invalid Date");
  });

  it("still disables expired requests from older servers", () => {
    const markup = renderToStaticMarkup(<GenerationInteractionCard interaction={{ ...permission, expiresAt: "2000-01-01T00:00:00Z" }} onRespond={async () => undefined} />);
    expect(markup).toContain("This request has expired.");
    expect(markup).toMatch(/disabled=""[^>]*>Approve once/);
    expect(markup).toMatch(/disabled=""[^>]*>Cancel generation/);
  });
});
