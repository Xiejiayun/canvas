import { describe, expect, it } from "vitest";

import { parseCreatedProjectApiToken, parseProjectApiTokens } from "./project-api-tokens";

const token = {
  projectId: "project-1",
  tokenId: "token-1",
  name: "CI",
  scope: "read",
  status: "active",
  createdBy: "owner-1",
  createdAt: "2026-08-02T03:00:00.000Z",
  expiresAt: "2026-09-01T03:00:00.000Z",
};

describe("Project API token client contract", () => {
  it("accepts closed metadata and the one-time create secret", () => {
    expect(parseProjectApiTokens({ apiTokens: [token] })).toEqual([token]);
    const secret = `canvas_pat_${"a".repeat(43)}`;
    expect(parseCreatedProjectApiToken({ apiToken: token, secret })).toEqual({ apiToken: token, secret });
  });

  it("rejects secret or hash leakage in token lists and incoherent revocation", () => {
    expect(() => parseProjectApiTokens({ apiTokens: [{ ...token, tokenHash: `sha256:${"a".repeat(64)}` }] })).toThrow(/unsupported/u);
    expect(() => parseProjectApiTokens({ apiTokens: [{ ...token, secret: "private" }] })).toThrow(/unsupported/u);
    expect(() => parseProjectApiTokens({ apiTokens: [{ ...token, status: "revoked" }] })).toThrow(/revocation/u);
    expect(() => parseProjectApiTokens({ apiTokens: [token, token] })).toThrow(/duplicate/u);
  });
});
