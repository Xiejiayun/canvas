import { describe, expect, it } from "vitest";
import { Readable } from "node:stream";

import { prototypeIntent, readDevelopmentJson } from "../vite.config";
import { GENERATION_REQUEST_BODY_LIMIT } from "./generation-request-limits";

describe("development prototype generation input", () => {
  it("accepts complete editable artifact context without a character budget", () => {
    const value = `Update the theme\n\nCurrent editable artifact data:\n${"x".repeat(100_000)}`;

    expect(prototypeIntent(value)).toBe(value);
  });

  it("still rejects missing or blank intent", () => {
    expect(() => prototypeIntent(undefined)).toThrow(/non-empty string/u);
    expect(() => prototypeIntent("   ")).toThrow(/non-empty string/u);
  });

  it("reads generation JSON above the former image-only limit while retaining a bounded transport", async () => {
    const body = { context: "x".repeat(9 * 1024 * 1024) };
    const json = JSON.stringify(body);
    expect(await readDevelopmentJson(Readable.from([json.slice(0, 1_000_000), json.slice(1_000_000)]), GENERATION_REQUEST_BODY_LIMIT)).toEqual(body);
    await expect(readDevelopmentJson(Readable.from([json]), 8.5 * 1024 * 1024)).rejects.toThrow("too large");
    await expect(readDevelopmentJson(Readable.from(['{"context":"', "x".repeat(GENERATION_REQUEST_BODY_LIMIT), '"}']), GENERATION_REQUEST_BODY_LIMIT)).rejects.toThrow("too large");
  });
});
