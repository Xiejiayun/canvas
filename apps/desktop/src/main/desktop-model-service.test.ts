import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { DesktopModelService } from "./desktop-model-service";
import { ModelSettingsStore, type CredentialCipher } from "./model-settings";

const directories: string[] = [];
const cipher: CredentialCipher = {
  isAvailable: () => true,
  encrypt: (value) => Buffer.from(value, "utf8"),
  decrypt: (value) => value.toString("utf8"),
};

afterEach(() => directories.splice(0).forEach((directory) => rmSync(directory, { force: true, recursive: true })));

describe("DesktopModelService", () => {
  it("discovers models from a keyless local endpoint", async () => {
    const directory = mkdtempSync(join(tmpdir(), "canvas-model-service-"));
    directories.push(directory);
    let authorization: string | null = "not-called";
    const service = new DesktopModelService(
      new ModelSettingsStore(directory, cipher),
      (async (_input, init) => {
        authorization = new Headers(init?.headers).get("authorization");
        return new Response(JSON.stringify({ data: [{ id: "model-b" }, { id: "model-a" }, { id: "model-a" }] }), { status: 200 });
      }) as typeof fetch,
    );

    const result = await service.testConnection({
      protocol: "openai-chat-completions",
      baseUrl: "http://127.0.0.1:11434/v1",
      model: "",
      timeoutMs: 30_000,
    });

    expect(authorization).toBeNull();
    expect(result.models).toEqual(["model-b", "model-a"]);
  });

  it("never reuses a stored key for a different endpoint", async () => {
    const directory = mkdtempSync(join(tmpdir(), "canvas-model-service-"));
    directories.push(directory);
    const settings = new ModelSettingsStore(directory, cipher);
    settings.save({
      protocol: "openai-responses",
      baseUrl: "https://trusted.example.com/v1",
      model: "trusted-model",
      timeoutMs: 30_000,
      apiKey: "trusted-secret",
    });
    let authorization: string | null = "not-called";
    const service = new DesktopModelService(settings, (async (_input, init) => {
      authorization = new Headers(init?.headers).get("authorization");
      return new Response(JSON.stringify({ data: [] }), { status: 200 });
    }) as typeof fetch);

    await service.testConnection({
      protocol: "openai-responses",
      baseUrl: "https://different.example.com/v1",
      model: "",
      timeoutMs: 30_000,
    });

    expect(authorization).toBeNull();
  });
});
