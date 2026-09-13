import assert from "node:assert/strict";
import { tmpdir } from "node:os";
import test from "node:test";
import { createSessionPoolShellTools, getSessionPoolIdentityToken } from "../src/copilot-session-pool-tools.js";

test("session endpoint selection cannot redirect privileged requests to arbitrary URLs", () => {
  const options = { directory: tmpdir(), signal: new AbortController().signal };
  for (const endpoint of ["http://pool.azurecontainerapps.io", "https://example.com", "https://user:password@pool.azurecontainerapps.io", "https://pool.azurecontainerapps.io/custom", "https://pool.azurecontainerapps.io?identifier=other"]) {
    assert.throws(() => createSessionPoolShellTools(options, { endpoint }), /HTTPS management origin/u);
  }
  assert.throws(() => createSessionPoolShellTools(options, { endpoint: "" }), /endpoint is required/u);
});

test("managed identity requests use the Dynamic Sessions audience and selected Product identity", async () => {
  const clientId = "11111111-2222-3333-4444-555555555555";
  let calls = 0;
  const request: typeof fetch = async (input, options) => {
    calls++;
    const url = new URL(String(input));
    assert.equal(url.origin, "http://127.0.0.1:4000");
    assert.equal(url.searchParams.get("resource"), "https://dynamicsessions.io");
    assert.equal(url.searchParams.get("api-version"), "2019-08-01");
    assert.equal(url.searchParams.get("client_id"), clientId);
    assert.equal(new Headers(options?.headers).get("X-IDENTITY-HEADER"), "platform-identity-header");
    assert.equal(options?.redirect, "error");
    return new Response(JSON.stringify({ access_token: "fake-session-executor-token" }), { status: 200 });
  };
  assert.equal(await getSessionPoolIdentityToken({ IDENTITY_ENDPOINT: "http://127.0.0.1:4000/msi/token", IDENTITY_HEADER: "platform-identity-header", CANVAS_COPILOT_MANAGED_IDENTITY_CLIENT_ID: clientId }, request), "fake-session-executor-token");
  assert.equal(calls, 1);
  await assert.rejects(getSessionPoolIdentityToken({ IDENTITY_ENDPOINT: "https://example.com/token", IDENTITY_HEADER: "secret" }, request), /endpoint is invalid/u);
  assert.equal(calls, 1);
});
