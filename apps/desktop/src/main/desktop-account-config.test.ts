import { describe, expect, it } from "vitest";

import { normalizeCanvasAccountOrigin, validateGoogleClientId } from "./desktop-account-config";

describe("desktop account configuration", () => {
  it.each([
    [" https://canvas.example.com/ ", "https://canvas.example.com"],
    ["https://canvas.example.com:8443", "https://canvas.example.com:8443"],
    ["http://localhost:3000/", "http://localhost:3000"],
    ["http://127.0.0.1:3000", "http://127.0.0.1:3000"],
    ["http://[::1]:3000", "http://[::1]:3000"],
  ])("normalizes allowed account origin %s", (input, expected) => {
    expect(normalizeCanvasAccountOrigin(input)).toBe(expected);
  });

  it.each(["", "canvas.example.com", "http://canvas.example.com", "https://user:password@canvas.example.com", "https://canvas.example.com/path", "https://canvas.example.com?query=yes", "https://canvas.example.com#fragment"])("rejects unsupported account origin %s", (input) => {
    expect(() => normalizeCanvasAccountOrigin(input)).toThrow(/Canvas account server/u);
  });

  it("normalizes the public Google desktop client ID and rejects malformed configuration", () => {
    expect(validateGoogleClientId(" desktop-client.apps.googleusercontent.com ")).toBe("desktop-client.apps.googleusercontent.com");
    for (const value of [undefined, "", "not-a-google-client", `${"a".repeat(300)}.apps.googleusercontent.com`]) {
      expect(() => validateGoogleClientId(value)).toThrow(/Google OAuth/u);
    }
  });
});
