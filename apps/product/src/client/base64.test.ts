import { afterEach, expect, it, vi } from "vitest";
import { decodeBase64, encodeBase64 } from "./base64";

afterEach(() => vi.unstubAllGlobals());

it.each(["default", "fallback"])("preserves byte views, padding and invalid input rejection with the %s codec", mode => {
  if (mode === "fallback") {
    class LegacyBytes extends Uint8Array {}
    Object.defineProperty(LegacyBytes, "fromBase64", { value: undefined });
    Object.defineProperty(LegacyBytes.prototype, "toBase64", { value: undefined });
    vi.stubGlobal("Uint8Array", LegacyBytes);
  }

  const source = Uint8Array.from({ length: 65_541 }, (_, index) => index % 256);
  for (const size of [0, 1, 2, 3, 16_383, 16_384, 16_385, 65_539]) {
    const view = source.subarray(1, size + 1);
    const encoded = Buffer.from(view).toString("base64");
    expect(encodeBase64(view)).toBe(encoded);
    expect(Buffer.from(decodeBase64(encoded)).equals(view)).toBe(true);
  }
  expect([...decodeBase64(" /w\n")]).toEqual([255]);
  for (const invalid of ["A", "AA=", "AA===", "AA==Z", "__==", "AA$="]) {
    expect(() => decodeBase64(invalid)).toThrow();
  }
});
