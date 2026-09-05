import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { DesktopAccountStore } from "./desktop-account-store";
import type { CredentialCipher } from "./model-settings";

const directories: string[] = [];
const cipher: CredentialCipher = {
  isAvailable: () => true,
  encrypt: (value) => Buffer.from(`encrypted:${value}`, "utf8"),
  decrypt: (value) => value.toString("utf8").replace(/^encrypted:/u, ""),
};

afterEach(() => directories.splice(0).forEach((directory) => rmSync(directory, { recursive: true, force: true })));

describe("DesktopAccountStore", () => {
  it("validates and exposes an embedded default Google client", () => {
    const directory = mkdtempSync(join(tmpdir(), "canvas-account-"));
    directories.push(directory);

    expect(new DesktopAccountStore(directory, cipher, "default.apps.googleusercontent.com").clientId()).toBe("default.apps.googleusercontent.com");
    expect(() => new DesktopAccountStore(directory, cipher, "not-a-google-client")).toThrow(/valid Google OAuth Desktop client ID/u);
  });

  it("persists a public Google profile and encrypts the refresh credential", () => {
    const directory = mkdtempSync(join(tmpdir(), "canvas-account-"));
    directories.push(directory);
    const store = new DesktopAccountStore(directory, cipher);
    store.saveClientId("desktop-client.apps.googleusercontent.com");
    const state = store.saveAuthenticated("desktop-client.apps.googleusercontent.com", {
      account: {
        actorId: "google:subject-1",
        subject: "subject-1",
        email: "owner@example.com",
        displayName: "Canvas Owner",
        authMethod: "google",
      },
      accessToken: "access-secret",
      accessTokenExpiresAt: "2026-09-04T01:00:00.000Z",
      refreshToken: "refresh-secret",
    });

    expect(state.account?.actorId).toBe("google:subject-1");
    expect(JSON.stringify(state)).not.toContain("refresh-secret");
    expect(store.credentials()).toMatchObject({ accessToken: "access-secret", accessTokenExpiresAt: "2026-09-04T01:00:00.000Z" });
    expect(readFileSync(join(directory, "account-settings.json"), "utf8")).not.toContain("refresh-secret");
    store.saveAuthenticated("desktop-client.apps.googleusercontent.com", {
      account: { actorId: "google:subject-2", subject: "subject-2", email: "second@example.com", displayName: "Second Owner", authMethod: "google" },
    });
    expect(store.state().account?.actorId).toBe("google:subject-2");
    expect(readFileSync(join(directory, "google-session.bin"), "utf8")).not.toContain("refresh-secret");
    expect(store.disconnect().account).toBeUndefined();
  });

  it("disconnects an old identity when the OAuth client changes", () => {
    const directory = mkdtempSync(join(tmpdir(), "canvas-account-"));
    directories.push(directory);
    const store = new DesktopAccountStore(directory, cipher);
    store.saveClientId("first.apps.googleusercontent.com");
    store.saveAuthenticated("first.apps.googleusercontent.com", {
      account: { actorId: "google:subject-1", subject: "subject-1", email: "owner@example.com", displayName: "Owner", authMethod: "google" },
    });

    expect(store.saveClientId("second.apps.googleusercontent.com").account).toBeUndefined();
    expect(() => store.saveAuthenticated("first.apps.googleusercontent.com", {
      account: { actorId: "google:subject-2", subject: "subject-2", email: "second@example.com", displayName: "Second", authMethod: "google" },
    })).toThrow(/changed while sign-in/u);
  });

  it("degrades to signed out when the operating-system credential cannot be decrypted", () => {
    const directory = mkdtempSync(join(tmpdir(), "canvas-account-"));
    directories.push(directory);
    const stored = new DesktopAccountStore(directory, cipher);
    stored.saveClientId("desktop-client.apps.googleusercontent.com");
    stored.saveAuthenticated("desktop-client.apps.googleusercontent.com", {
      account: { actorId: "google:subject-1", subject: "subject-1", email: "owner@example.com", displayName: "Owner", authMethod: "google" },
      refreshToken: "refresh-token",
    });

    const locked = new DesktopAccountStore(directory, { isAvailable: () => false, encrypt: cipher.encrypt, decrypt: () => { throw new Error("locked"); } });
    expect(locked.state()).toEqual({ googleClientId: "desktop-client.apps.googleusercontent.com" });
    const unreadable = new DesktopAccountStore(directory, { isAvailable: () => true, encrypt: cipher.encrypt, decrypt: () => { throw new Error("denied"); } });
    expect(unreadable.state()).toEqual({ googleClientId: "desktop-client.apps.googleusercontent.com" });
  });
});
