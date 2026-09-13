import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import type { CreateGitHubCopilotOAuthAttemptInput, GitHubCopilotOAuthAttempt, GitHubCopilotOAuthAttemptStorePort } from "@societas/persistence-postgres";
import { GitHubCopilotOAuthClient, GitHubCopilotOAuthService } from "../src/github-copilot-oauth.js";
import type { GitHubCopilotConnectionService } from "../src/github-copilot-connection.js";

const at = new Date("2026-09-13T08:00:00Z");
const config = { clientId: "test-client", clientSecret: "test-app-secret", redirectUri: "https://canvas.example/api/auth/github-copilot/callback" };

class Attempts implements GitHubCopilotOAuthAttemptStorePort {
  attempt: GitHubCopilotOAuthAttempt | undefined;
  async createAttempt(input: CreateGitHubCopilotOAuthAttemptInput) { this.attempt = { ...input, expectedAuthorizationId: null }; }
  async consumeAttempt(tenant: string, state: string, browser: string, actor: string, now: string) {
    const current = this.attempt;
    if (!current || current.tenantId !== tenant || current.stateHash !== state || current.browserTokenHash !== browser || current.actorId !== actor || current.expiresAt <= now) return undefined;
    this.attempt = undefined;
    return current;
  }
}

function fixture(fetchImpl: typeof fetch = async () => { throw new Error("unexpected HTTP request"); }) {
  const attempts = new Attempts();
  const connections: Pick<GitHubCopilotConnectionService, "status" | "connect"> = {
    status: async () => ({ version: 0, authorized: false, selected: false, model: "", timeoutMs: 180_000 }),
    connect: async () => { throw new Error("unexpected connect"); },
  };
  const client = new GitHubCopilotOAuthClient(config, fetchImpl, () => at);
  return { attempts, connections, client, service: new GitHubCopilotOAuthService(attempts, connections, client, "tenant", () => at) };
}

test("authorization URL uses PKCE and actor-bound one-use state without app credentials", async () => {
  const { service, attempts } = fixture();
  const started = await service.start("actor-1");
  const url = new URL(started.authorizationUrl);
  assert.equal(url.origin, "https://github.com");
  assert.equal(url.pathname, "/login/oauth/authorize");
  assert.equal(url.searchParams.get("scope"), "read:user");
  assert.equal(url.searchParams.get("redirect_uri"), config.redirectUri);
  assert.equal(url.searchParams.get("code_challenge_method"), "S256");
  assert.equal(url.searchParams.get("code_challenge"), createHash("sha256").update(attempts.attempt!.codeVerifier).digest("base64url"));
  assert.equal(attempts.attempt!.actorId, "actor-1");
  assert.equal(attempts.attempt!.expiresAt, "2026-09-13T08:10:00.000Z");
  assert.match(started.stateCookie, /HttpOnly; SameSite=Lax; Max-Age=600; Secure/u);
  assert.ok(!JSON.stringify(started).includes(config.clientSecret));
});

test("callback exchanges fixed-endpoint code, binds GitHub identity and rejects replay", async () => {
  let requestCount = 0;
  const { service, connections } = fixture(async (url, init) => {
    requestCount++;
    if (requestCount === 1) {
      assert.equal(url, "https://github.com/login/oauth/access_token");
      const sent = new URLSearchParams(String(init?.body));
      assert.equal(sent.get("client_secret"), config.clientSecret);
      assert.equal(sent.get("code"), "test-code");
      assert.ok(sent.get("code_verifier"));
      assert.equal(init?.redirect, "error");
      return Response.json({ access_token: "test-user-token", token_type: "bearer", expires_in: 3600, refresh_token: "test-refresh", refresh_token_expires_in: 7200 });
    }
    assert.equal(url, "https://api.github.com/user");
    assert.equal(new Headers(init?.headers).get("authorization"), "Bearer test-user-token");
    return Response.json({ id: 42, login: "ExampleUser" });
  });
  let connected = false;
  connections.connect = async (actor, input, version, authorizationId) => {
    assert.equal(actor, "actor-1"); assert.equal(version, 0); assert.equal(authorizationId, null);
    assert.deepEqual(input.githubUser, { id: "42", login: "ExampleUser" });
    assert.equal(input.credential.expiresAt, "2026-09-13T09:00:00.000Z");
    connected = true;
    return { version: 1, authorized: true, selected: false, model: "", timeoutMs: 180_000 };
  };
  const started = await service.start("actor-1");
  const query = { state: new URL(started.authorizationUrl).searchParams.get("state"), code: "test-code" };
  await service.complete("actor-1", query, started.stateCookie);
  assert.equal(connected, true);
  await assert.rejects(service.complete("actor-1", query, started.stateCookie), /invalid_state/u);
  assert.equal(requestCount, 2);
});

test("wrong actor, browser and expired state cannot exchange an authorization code", async () => {
  const { service, attempts } = fixture();
  const started = await service.start("actor-1");
  const query = { state: new URL(started.authorizationUrl).searchParams.get("state"), code: "test-code" };
  await assert.rejects(service.complete("actor-2", query, started.stateCookie), /invalid_state/u);
  await assert.rejects(service.complete("actor-1", query, undefined), /invalid_state/u);
  attempts.attempt!.expiresAt = at.toISOString();
  await assert.rejects(service.complete("actor-1", query, started.stateCookie), /invalid_state/u);
});

test("denial consumes state without reflecting GitHub descriptions", async () => {
  const { service, attempts } = fixture();
  const started = await service.start("actor-1");
  await assert.rejects(service.complete("actor-1", { state: new URL(started.authorizationUrl).searchParams.get("state"), error: "access_denied", error_description: "private-upstream-detail" }, started.stateCookie), /access_denied/u);
  assert.equal(attempts.attempt, undefined);
});

test("exchange failure bodies and transport exceptions never leak credentials", async () => {
  for (const fetchImpl of [async () => Response.json({ error: "test-app-secret" }, { status: 401 }), async () => { throw new TypeError("test-app-secret and test-user-token"); }]) {
    const { client } = fixture(fetchImpl);
    await assert.rejects(client.exchangeCode("test-code", "test-verifier"), (error: Error) => {
      assert.equal(error.message, "GitHub Copilot authorization failed (authorization_failed)."); return true;
    });
  }
});

test("refresh rotates credentials and permits non-expiring OAuth access tokens", async () => {
  const { client } = fixture(async (url, init) => {
    assert.equal(url, "https://github.com/login/oauth/access_token");
    const sent = new URLSearchParams(String(init?.body));
    assert.equal(sent.get("grant_type"), "refresh_token");
    assert.equal(sent.get("refresh_token"), "old-refresh");
    return Response.json({ access_token: "new-access", token_type: "bearer", refresh_token: "new-refresh" });
  });
  assert.deepEqual(await client.refreshCredential({ accessToken: "old-access", refreshToken: "old-refresh" }), { accessToken: "new-access", refreshToken: "new-refresh" });
});
