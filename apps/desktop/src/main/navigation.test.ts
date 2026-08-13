import { describe, expect, it } from "vitest";

import { isExternalUrl } from "./navigation";

describe("desktop external navigation policy", () => {
  it.each([
    "https://example.com/docs",
    "mailto:hello@example.com",
  ])("allows explicit system-browser destinations: %s", (url) => {
    expect(isExternalUrl(url)).toBe(true);
  });

  it.each([
    "http://example.com",
    "file:///C:/Users/example/secrets.txt",
    "javascript:alert(1)",
    "https://user:password@example.com",
    "not a URL",
  ])("rejects unsafe or application-owned destinations: %s", (url) => {
    expect(isExternalUrl(url)).toBe(false);
  });
});
