import { describe, expect, it } from "vitest";

import { prototypeIntent } from "../vite.config";

describe("development prototype generation input", () => {
  it("accepts complete editable artifact context without a character budget", () => {
    const value = `Update the theme\n\nCurrent editable artifact data:\n${"x".repeat(100_000)}`;

    expect(prototypeIntent(value)).toBe(value);
  });

  it("still rejects missing or blank intent", () => {
    expect(() => prototypeIntent(undefined)).toThrow(/non-empty string/u);
    expect(() => prototypeIntent("   ")).toThrow(/non-empty string/u);
  });
});
