import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import test from "node:test";

test("development App generation loads without database, Copilot or native generation modules", () => {
  // A fresh process makes the import boundary observable even when other tests loaded the full runtime.
  const result = spawnSync(process.execPath, ["--import", "tsx", "--input-type=module", "-e", `
    import assert from "node:assert/strict";
    import { registerHooks } from "node:module";
    registerHooks({ resolve(specifier, context, nextResolve) {
      if (["pg", "@github/copilot-sdk", "@societas/persistence-postgres"].includes(specifier)
        || /(?:^|\\/)(?:postgres-runtime|native-artifact-generation)\\.(?:js|ts)$/.test(specifier)) {
        throw new Error("Unexpected server/native dependency: " + specifier);
      }
      return nextResolve(specifier, context);
    } });
    const api = await import("@societas/product-runtime/development-generation");
    assert.equal(typeof api.OpenAiPrototypeGenerationProvider, "function");
    assert.equal(typeof api.HttpHtmlAppInspector, "function");
    assert.equal(typeof api.probeModelConnection, "function");
    assert.equal(api.normalizeModelConnectionDraft({ protocol: "openai-responses", baseUrl: "http://127.0.0.1:12345/v1", model: "fixture", timeoutMs: 30000 }, { requireModel: true, allowLoopbackHttp: true }).model, "fixture");
    let calls = 0;
    for (const kind of ["web", "mobile", "diagram"]) {
      const input = { kind, prototypeId: "development", intent: "Preserve the request", now: "2026-11-03T00:00:00.000Z" };
      const expected = { document: { kind }, providerId: "controlled-routing-fixture" };
      const provider = { id: "controlled-routing-fixture", async generate(actual) { assert.deepEqual(actual, input); calls++; return expected; } };
      assert.equal(await api.generateRequestedArtifact(provider, input), expected);
    }
    assert.equal(calls, 3);
    for (const kind of ["poster", "scene"]) {
      await assert.rejects(api.generateRequestedArtifact({ id: "unused", async generate() { assert.fail("Native edits cannot call App generation"); } }, { kind, artifactEdit: {} }), /native editing workflow/);
    }
  `], { cwd: new URL("../", import.meta.url), encoding: "utf8", windowsHide: true, timeout: 30_000 });
  assert.equal(result.error, undefined);
  assert.equal(result.status, 0, result.stderr || result.stdout);
});
