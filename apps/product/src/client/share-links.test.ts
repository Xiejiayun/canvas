import { describe, expect, it } from "vitest";

import { parseProjectShareLinks, parseSharedLink } from "./share-links";

const LINK = {
  linkId: "link-1",
  projectId: "project-1",
  path: "/share/link-1",
  target: { kind: "artifact_revision", artifactId: "artifact-1", revisionId: "revision-2", revisionNumber: 2, label: "Checkout" },
  audience: "project_members",
  capabilities: ["view"],
  status: "active",
  createdBy: { actorId: "owner-1", displayName: "Owner One" },
  createdAt: "2026-08-01T09:00:00.000Z",
  expiresAt: "2026-08-08T09:00:00.000Z",
};

describe("share-link client contract", () => {
  it("decodes the explicit audience, capability, target, and expiry projection", () => {
    expect(parseProjectShareLinks({ shareLinks: [LINK] })).toEqual([LINK]);
  });

  it("requires active links to carry a preview and inactive links to omit it", () => {
    expect(parseSharedLink({ shareLink: LINK, preview: { kind: "artifact_revision" } }).preview).toEqual({ kind: "artifact_revision" });
    expect(parseSharedLink({ shareLink: { ...LINK, status: "expired" } }).preview).toBeUndefined();
    expect(() => parseSharedLink({ shareLink: LINK })).toThrow(/preview is incoherent/u);
    expect(() => parseSharedLink({ shareLink: { ...LINK, status: "expired" }, preview: {} })).toThrow(/preview is incoherent/u);
  });

  it("fails closed on edit capability, hidden fields, and incoherent revocation", () => {
    expect(() => parseProjectShareLinks({ shareLinks: [{ ...LINK, capabilities: ["view", "edit"] }] })).toThrow(/capabilities/u);
    expect(() => parseProjectShareLinks({ shareLinks: [{ ...LINK, secret: "leak" }] })).toThrow(/not closed/u);
    expect(() => parseProjectShareLinks({ shareLinks: [{ ...LINK, status: "revoked" }] })).toThrow(/revocation is incoherent/u);
  });
});
