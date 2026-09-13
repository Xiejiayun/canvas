import assert from "node:assert/strict";
import { test } from "node:test";
import { parseProductRuntimeConfig } from "../src/config.js";

const base = {
  DATABASE_URL: "postgres://canvas:canvas@localhost:5432/canvas",
  GOOGLE_CLIENT_ID: "test.apps.googleusercontent.com", GOOGLE_CLIENT_SECRET: "google-test-secret",
  GOOGLE_REDIRECT_URI: "http://127.0.0.1:3000/api/auth/google/callback", PRODUCT_PUBLIC_ORIGIN: "http://127.0.0.1:3000",
  MODEL_CONNECTION_ENCRYPTION_KEY_FILE: "./test-key",
};
const copilot = { GITHUB_COPILOT_CLIENT_ID: "test-client", GITHUB_COPILOT_CLIENT_SECRET: "test-secret", GITHUB_COPILOT_REDIRECT_URI: "http://127.0.0.1:3000/api/auth/github-copilot/callback" };

test("existing deployments keep Copilot disabled without app configuration", () => {
  assert.equal(parseProductRuntimeConfig(base).githubCopilot, undefined);
});
test("Copilot config accepts exactly one secret source on the Canvas origin", () => {
  assert.deepEqual(parseProductRuntimeConfig({ ...base, ...copilot }).githubCopilot, { clientId: "test-client", clientSecret: "test-secret", redirectUri: copilot.GITHUB_COPILOT_REDIRECT_URI });
  const config = parseProductRuntimeConfig({ ...base, ...copilot, GITHUB_COPILOT_CLIENT_SECRET: undefined, GITHUB_COPILOT_CLIENT_SECRET_FILE: "/run/secrets/copilot" });
  assert.equal(config.githubCopilot?.clientSecretFile, "/run/secrets/copilot");
  assert.equal(config.githubCopilot?.clientSecret, undefined);
});
test("partial configuration and duplicate secret sources fail closed", () => {
  for (const key of Object.keys(copilot)) {
    assert.throws(() => parseProductRuntimeConfig({ ...base, ...copilot, [key]: undefined }), /GitHub Copilot requires/u);
  }
  assert.throws(() => parseProductRuntimeConfig({ ...base, ...copilot, GITHUB_COPILOT_CLIENT_SECRET_FILE: "/secret" }), /exactly one/u);
});
test("Copilot rejects cross-origin, unencrypted remote, query, credential and wrong-path redirects", () => {
  for (const uri of ["https://other.example/api/auth/github-copilot/callback", "http://example.com/api/auth/github-copilot/callback", `${copilot.GITHUB_COPILOT_REDIRECT_URI}?token=secret`, "http://user:pass@127.0.0.1:3000/api/auth/github-copilot/callback", "http://127.0.0.1:3000/api/auth/google/callback", "not-a-url"]) {
    assert.throws(() => parseProductRuntimeConfig({ ...base, ...copilot, GITHUB_COPILOT_REDIRECT_URI: uri }), /Copilot|GITHUB_COPILOT/u);
  }
});
test("Copilot requires Canvas authentication and encrypted account storage", () => {
  assert.throws(() => parseProductRuntimeConfig({ ...base, ...copilot, MODEL_CONNECTION_ENCRYPTION_KEY_FILE: undefined }), /requires Canvas/u);
  assert.throws(() => parseProductRuntimeConfig({ ...base, ...copilot, GOOGLE_CLIENT_ID: undefined, GOOGLE_CLIENT_SECRET: undefined, GOOGLE_REDIRECT_URI: undefined }), /requires Canvas/u);
});
