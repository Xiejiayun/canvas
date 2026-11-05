import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { ModelSettingsStore, normalizeModelSettings, type CredentialCipher } from "./model-settings";

const directories: string[] = [];
const cipher: CredentialCipher = {
  isAvailable: () => true,
  encrypt: (value) => Buffer.from(`encrypted:${value}`, "utf8"),
  decrypt: (value) => value.toString("utf8").replace(/^encrypted:/u, ""),
};

function store(): { directory: string; value: ModelSettingsStore } {
  const directory = mkdtempSync(join(tmpdir(), "canvas-model-settings-"));
  directories.push(directory);
  return { directory, value: new ModelSettingsStore(directory, cipher) };
}

afterEach(() => directories.splice(0).forEach((directory) => rmSync(directory, { force: true, recursive: true })));

describe("ModelSettingsStore", () => {
  it("retains a non-secret revision across restart and invalidates credential and source changes", () => {
    const { directory, value } = store();
    const draft = { protocol: "openai-responses", baseUrl: "https://models.example.com/v1", model: "model", timeoutMs: 30_000 };
    value.save({ ...draft, apiKey: "original-fixture-secret" });
    const original = value.generationRevision();
    expect(new ModelSettingsStore(directory, cipher).generationRevision()).toBe(original);
    expect(original).not.toContain("fixture");
    value.save({ ...draft, apiKey: "replacement-fixture-secret" });
    const replaced = value.generationRevision();
    expect(replaced).not.toBe(original);
    value.setAccountSource(true);
    const account = value.generationRevision();
    expect(account).not.toBe(replaced);
    value.setAccountSource(true);
    expect(value.generationRevision()).toBe(account);
    value.setAccountSource(true, "github-copilot");
    const copilot = value.generationRevision();
    expect(copilot).not.toBe(account);
    value.setAccountSource(false);
    expect(value.generationRevision()).not.toBe(copilot);
    expect(value.resolve().apiKey).toBe("replacement-fixture-secret");
  });

  it("defaults to an unconfigured provider-neutral connection", () => {
    expect(store().value.get()).toEqual({
      protocol: "openai-responses",
      baseUrl: "",
      model: "",
      timeoutMs: 180_000,
      hasApiKey: false,
    });
  });

  it("encrypts credentials separately and never returns the API key", () => {
    const { directory, value } = store();
    const saved = value.save({
      protocol: "openai-responses",
      baseUrl: "https://models.example.com/v1/",
      model: "canvas-model",
      timeoutMs: 90_000,
      apiKey: "super-secret-key",
    });

    expect(saved).toMatchObject({ baseUrl: "https://models.example.com/v1", hasApiKey: true });
    expect(JSON.stringify(saved)).not.toContain("super-secret-key");
    expect(readFileSync(join(directory, "model-settings.json"), "utf8")).not.toContain("super-secret-key");
    expect(value.resolve().apiKey).toBe("super-secret-key");
    expect(value.save({ ...saved, model: "canvas-model-v2" }).model).toBe("canvas-model-v2");
    expect(value.save({ ...saved, baseUrl: "https://other.example.com/v1" }).hasApiKey).toBe(false);
  });

  it("rejects remote plaintext HTTP before a credential can be sent", () => {
    expect(() => normalizeModelSettings({
      protocol: "openai-chat-completions",
      baseUrl: "http://models.example.com/v1",
      model: "unsafe",
      timeoutMs: 30_000,
    })).toThrow(/HTTPS or loopback HTTP/u);
  });

  it("keeps a saved key manageable while the operating-system credential store is locked", () => {
    const { directory, value } = store();
    value.save({
      protocol: "openai-responses",
      baseUrl: "https://models.example.com/v1",
      model: "canvas-model",
      timeoutMs: 90_000,
      apiKey: "super-secret-key",
    });
    const locked = new ModelSettingsStore(directory, {
      isAvailable: () => false,
      encrypt: cipher.encrypt,
      decrypt: () => { throw new Error("locked"); },
    });

    expect(locked.get().hasApiKey).toBe(true);
    expect(locked.save({ ...locked.get(), model: "canvas-model-v2" })).toMatchObject({ model: "canvas-model-v2", hasApiKey: true });
    expect(() => locked.resolve()).toThrow(/saved model API key is unavailable/u);
    expect(locked.save({ ...locked.get(), clearApiKey: true }).hasApiKey).toBe(false);
  });

  it("reports a credential decryption failure without blocking settings recovery", () => {
    const { directory, value } = store();
    value.save({
      protocol: "openai-responses",
      baseUrl: "https://models.example.com/v1",
      model: "canvas-model",
      timeoutMs: 90_000,
      apiKey: "super-secret-key",
    });
    const unreadable = new ModelSettingsStore(directory, {
      isAvailable: () => true,
      encrypt: cipher.encrypt,
      decrypt: () => { throw new Error("denied"); },
    });

    expect(unreadable.get().hasApiKey).toBe(true);
    expect(() => unreadable.resolve()).toThrow(/could not be decrypted/u);
    expect(unreadable.save({ ...unreadable.get(), clearApiKey: true }).hasApiKey).toBe(false);
  });

  it("persists account-source selection without deleting encrypted local fallback settings", () => {
    const { value } = store();
    value.save({
      protocol: "openai-responses",
      baseUrl: "https://models.example.com/v1",
      model: "canvas-model",
      timeoutMs: 90_000,
      apiKey: "super-secret-key",
    });
    value.setAccountSource(true);
    expect(value.usesAccountSource()).toBe(true);
    expect(value.resolve().apiKey).toBe("super-secret-key");
    value.save({ ...value.get(), model: "local-model" });
    expect(value.usesAccountSource()).toBe(false);
  });
});
