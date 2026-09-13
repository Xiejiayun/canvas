import { afterEach, describe, expect, it, vi } from "vitest";
import { GitHubCopilotConnectionService, GitHubCopilotOAuthError, type GitHubCopilotConnectionStorePort, type GitHubCopilotIntegration, type PublicGitHubCopilotConnection } from "@societas/product-runtime";

import { createProductServer, type ProductHttpBoundaryOptions, type ProductServerOptions } from "./app";
import type { ProductAuthService, ProductRequestIdentity } from "./google-auth";

const GOOGLE: ProductRequestIdentity = { actorId: "canvas-account-1", email: "canvas@example.test", displayName: "Canvas User", authMethod: "google" };
const CONNECTION: PublicGitHubCopilotConnection = {
  version: 3, authorized: true, selected: true, githubUser: { id: "123", login: "github-user" }, model: "model-1", timeoutMs: 180_000,
};
const DRAFT = { model: "model-1", timeoutMs: 180_000 };
const AUTHORIZATION_URL = "https://github.com/login/oauth/authorize?client_id=public-client-id&state=opaque-state";
const STATE_COOKIE = "canvas_copilot_state=opaque-browser-token; Path=/api/auth/github-copilot; HttpOnly; SameSite=Lax; Max-Age=600; Secure";
const CLEAR_COOKIE = "canvas_copilot_state=; Path=/api/auth/github-copilot; HttpOnly; SameSite=Lax; Max-Age=0; Secure";
const PRIVATE_ERROR = "GitHub rejected token ghp_example_private_token and client_secret=example-private-secret";
const servers: Awaited<ReturnType<typeof createProductServer>>[] = [];

afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => server.close()));
});

function authService(identity: ProductRequestIdentity | undefined): ProductAuthService {
  return {
    publicConfig: () => ({ googleEnabled: true, developmentAuth: false, accessRestricted: false }),
    authenticate: vi.fn(async () => identity),
    authenticateApiToken: vi.fn(async () => undefined),
    beginGoogleLogin: async () => { throw new Error("unused"); },
    completeGoogleLogin: async () => { throw new Error("unused"); },
    logout: async () => "",
    clearStateCookie: () => "",
  };
}

function integration() {
  return {
    oauth: {
      start: vi.fn<GitHubCopilotIntegration["oauth"]["start"]>().mockResolvedValue({ authorizationUrl: AUTHORIZATION_URL, stateCookie: STATE_COOKIE }),
      complete: vi.fn<GitHubCopilotIntegration["oauth"]["complete"]>().mockResolvedValue(undefined),
      clearStateCookie: vi.fn<GitHubCopilotIntegration["oauth"]["clearStateCookie"]>().mockReturnValue(CLEAR_COOKIE),
    },
    connections: {
      status: vi.fn<GitHubCopilotIntegration["connections"]["status"]>().mockResolvedValue(CONNECTION),
      listModels: vi.fn<GitHubCopilotIntegration["connections"]["listModels"]>().mockResolvedValue([{ id: "model-1", name: "Model One" }]),
      test: vi.fn<GitHubCopilotIntegration["connections"]["test"]>().mockResolvedValue({ ok: true, models: ["model-1"], model: "model-1", message: "Verified" }),
      save: vi.fn<GitHubCopilotIntegration["connections"]["save"]>().mockResolvedValue(CONNECTION),
      disconnect: vi.fn<GitHubCopilotIntegration["connections"]["disconnect"]>().mockResolvedValue(undefined),
      deactivate: vi.fn<GitHubCopilotIntegration["connections"]["deactivate"]>().mockResolvedValue(undefined),
    },
  } satisfies GitHubCopilotIntegration;
}

async function server(options: ProductServerOptions = {}) {
  const app = await createProductServer({ serveStatic: false, auth: authService(GOOGLE), ...options });
  servers.push(app);
  return app;
}

const PRODUCTION_BOUNDARY: ProductHttpBoundaryOptions = {
  production: true,
  publicOrigin: "https://canvas.example.test",
  trustProxyHops: 1,
  headersTimeoutMs: 15_000,
  requestTimeoutMs: 330_000,
  handlerExecutionTimeoutMs: 300_000,
  keepAliveTimeoutMs: 5_000,
  maxHeadersCount: 64,
  maxRequestsPerSocket: 100,
  rateLimit: { windowMs: 60_000, authMax: 30, readMax: 600, writeMax: 120, maxEntries: 10_000 },
};

const MUTATIONS = [
  { method: "POST", url: "/api/auth/github-copilot/start", payload: {} },
  { method: "POST", url: "/api/account/github-copilot/test", payload: { connection: DRAFT } },
  { method: "PUT", url: "/api/account/github-copilot", payload: { expectedVersion: 2, connection: DRAFT } },
  { method: "DELETE", url: "/api/account/github-copilot", payload: { expectedVersion: 3 } },
  { method: "POST", url: "/api/account/github-copilot/deactivate", payload: {} },
] as const;

describe("GitHub Copilot HTTP routes", () => {
  it("reports disabled integration without a runtime and rejects authorization attempts", async () => {
    const app = await server();
    const status = await app.inject({ method: "GET", url: "/api/account/github-copilot" });
    expect(status.statusCode).toBe(200);
    expect(status.json()).toEqual({ enabled: false, connection: { version: 0, authorized: false, selected: false, model: "", timeoutMs: 180_000 } });
    expect(status.headers["cache-control"]).toBe("no-store");
    const start = await app.inject(MUTATIONS[0]);
    expect(start.statusCode).toBe(503);
    expect(start.json().error.code).toBe("not_configured");
    const callback = await app.inject({ method: "GET", url: "/api/auth/github-copilot/callback?code=unused" });
    expect(callback.statusCode).toBe(302);
    expect(callback.headers.location).toBe("/?copilotError=not_configured");
  });

  it.each([undefined, "development", "api_token", "service"] as const)("requires a Google Canvas session instead of %s identity", async (authMethod) => {
    const services = integration();
    const auth = authService(authMethod === undefined ? undefined : { ...GOOGLE, authMethod });
    const app = await server({ auth, githubCopilot: services });
    for (const request of [{ method: "GET" as const, url: "/api/account/github-copilot" }, ...MUTATIONS]) {
      const response = await app.inject({ ...request, headers: { authorization: "Bearer unrelated-api-token" } });
      expect(response.statusCode).toBe(401);
      expect(response.json().error.code).toBe("authentication_required");
    }
    const callback = await app.inject({ method: "GET", url: "/api/auth/github-copilot/callback?code=unused" });
    expect(callback.headers.location).toBe("/?copilotError=session_expired");
    expect(callback.headers["set-cookie"]).toBe(CLEAR_COOKIE);
    expect(services.oauth.start).not.toHaveBeenCalled();
    expect(services.oauth.complete).not.toHaveBeenCalled();
    expect(services.connections.status).not.toHaveBeenCalled();
    expect(auth.authenticateApiToken).not.toHaveBeenCalled();
  });

  it("enforces the production origin on every mutation, including requests carrying bearer headers", async () => {
    const services = integration();
    const app = await server({ githubCopilot: services, httpBoundary: PRODUCTION_BOUNDARY });
    for (const request of MUTATIONS) {
      for (const headers of [{}, { origin: "https://attacker.example" }, { authorization: "Bearer unrelated-api-token" }]) {
        const response = await app.inject({ ...request, headers });
        expect(response.statusCode).toBe(403);
        expect(response.json().error.code).toBe("origin_not_allowed");
      }
    }
    expect(services.oauth.start).not.toHaveBeenCalled();
    expect(services.connections.save).not.toHaveBeenCalled();
    const allowed = await app.inject({ ...MUTATIONS[0], headers: { origin: PRODUCTION_BOUNDARY.publicOrigin! } });
    expect(allowed.statusCode).toBe(200);
    expect(services.oauth.start).toHaveBeenCalledWith(GOOGLE.actorId);
  });

  it("starts OAuth for the authenticated actor and returns only the authorization URL plus a protected state cookie", async () => {
    const services = integration();
    const auth = authService(GOOGLE);
    const app = await server({ auth, githubCopilot: services });
    const response = await app.inject({ ...MUTATIONS[0], headers: { cookie: "canvas_session=browser-session" } });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ authorizationUrl: AUTHORIZATION_URL });
    expect(response.headers["set-cookie"]).toBe(STATE_COOKIE);
    expect(response.headers["set-cookie"]).toContain("HttpOnly");
    expect(response.headers["cache-control"]).toBe("no-store");
    expect(auth.authenticate).toHaveBeenCalledWith("canvas_session=browser-session");
    expect(services.oauth.start).toHaveBeenCalledWith(GOOGLE.actorId);
    expect(response.body).not.toMatch(/secret|accessToken|refreshToken|stateCookie/u);
  });

  it("completes OAuth using the current Canvas identity and clears the state cookie before redirecting", async () => {
    const services = integration();
    const current = { ...GOOGLE, actorId: "current-canvas-account" };
    const app = await server({ auth: authService(current), githubCopilot: services });
    const cookie = "canvas_session=current-session; canvas_copilot_state=browser-token";
    const response = await app.inject({ method: "GET", url: "/api/auth/github-copilot/callback?code=github-code&state=attempt-state", headers: { cookie } });
    expect(services.oauth.complete).toHaveBeenCalledWith(current.actorId, { code: "github-code", state: "attempt-state" }, cookie);
    expect(response.statusCode).toBe(302);
    expect(response.headers.location).toBe("/?copilot=connected");
    expect(response.headers["set-cookie"]).toBe(CLEAR_COOKIE);
    expect(response.headers["cache-control"]).toBe("no-store");
    expect(response.headers["referrer-policy"]).toBe("no-referrer");
    expect(response.body).toBe("");
  });

  it.each(["access_denied", "invalid_state", "authorization_failed"] as const)("redirects OAuth %s errors without echoing codes or descriptions", async (code) => {
    const services = integration();
    services.oauth.complete.mockRejectedValue(new GitHubCopilotOAuthError(code));
    const app = await server({ githubCopilot: services });
    const response = await app.inject({ method: "GET", url: `/api/auth/github-copilot/callback?code=private-oauth-code&error_description=${encodeURIComponent(PRIVATE_ERROR)}` });
    expect(response.statusCode).toBe(302);
    expect(response.headers.location).toBe(`/?copilotError=${code}`);
    expect(response.headers["set-cookie"]).toBe(CLEAR_COOKIE);
    expect(JSON.stringify(response.headers) + response.body).not.toContain("private-oauth-code");
    expect(JSON.stringify(response.headers) + response.body).not.toContain(PRIVATE_ERROR);
  });

  it("keeps status, models, generation probes, saves, disconnects and deactivation scoped to the Canvas actor", async () => {
    const services = integration();
    const app = await server({ githubCopilot: services });
    const status = await app.inject({ method: "GET", url: "/api/account/github-copilot" });
    expect(status.json()).toEqual({ enabled: true, connection: CONNECTION });
    expect(services.connections.status).toHaveBeenCalledWith(GOOGLE.actorId);
    const models = await app.inject({ method: "GET", url: "/api/account/github-copilot/models" });
    expect(models.json()).toEqual({ models: [{ id: "model-1", name: "Model One" }] });
    expect(services.connections.listModels).toHaveBeenCalledWith(GOOGLE.actorId);
    const probe = await app.inject(MUTATIONS[1]);
    expect(probe.json()).toMatchObject({ ok: true, models: ["model-1"], message: "Verified" });
    expect(services.connections.test).toHaveBeenCalledWith(GOOGLE.actorId, DRAFT);
    const save = await app.inject(MUTATIONS[2]);
    expect(save.statusCode).toBe(200);
    expect(save.json()).toEqual({ enabled: true, connection: CONNECTION });
    expect(services.connections.save).toHaveBeenCalledWith(GOOGLE.actorId, 2, DRAFT);
    const disconnect = await app.inject(MUTATIONS[3]);
    expect(disconnect.statusCode).toBe(204);
    expect(disconnect.body).toBe("");
    expect(services.connections.disconnect).toHaveBeenCalledWith(GOOGLE.actorId, 3);
    const deactivate = await app.inject(MUTATIONS[4]);
    expect(deactivate.statusCode).toBe(204);
    expect(deactivate.body).toBe("");
    expect(services.connections.deactivate).toHaveBeenCalledWith(GOOGLE.actorId);
  });

  it("reports optimistic version conflicts and rejects invalid version values", async () => {
    const services = integration();
    services.connections.save.mockRejectedValue(Object.assign(new Error(PRIVATE_ERROR), { code: "conflicting_record" }));
    services.connections.disconnect.mockRejectedValue(Object.assign(new Error(PRIVATE_ERROR), { code: "conflicting_record" }));
    const app = await server({ githubCopilot: services });
    for (const request of [MUTATIONS[2], MUTATIONS[3]]) {
      const conflict = await app.inject(request);
      expect(conflict.statusCode).toBe(409);
      expect(conflict.json().error.code).toBe("connection_changed");
      expect(conflict.body).not.toContain(PRIVATE_ERROR);
      for (const expectedVersion of [-1, 1.5, "2", null]) {
        const invalid = await app.inject({ ...request, payload: { ...request.payload, expectedVersion } });
        expect(invalid.statusCode).toBe(400);
      }
    }
    expect(services.connections.save).toHaveBeenCalledTimes(1);
    expect(services.connections.disconnect).toHaveBeenCalledTimes(1);
  });

  it("rejects unknown credential and identity fields in every mutation envelope", async () => {
    const services = integration();
    const app = await server({ githubCopilot: services });
    for (const request of MUTATIONS) {
      const response = await app.inject({ ...request, payload: { ...request.payload, actorId: "other-account", accessToken: "untrusted-token" } });
      expect(response.statusCode).toBe(400);
      expect(response.body).not.toContain("untrusted-token");
    }
    expect(services.oauth.start).not.toHaveBeenCalled();
    expect(services.connections.test).not.toHaveBeenCalled();
    expect(services.connections.save).not.toHaveBeenCalled();
    expect(services.connections.disconnect).not.toHaveBeenCalled();
    expect(services.connections.deactivate).not.toHaveBeenCalled();
  });

  it("rejects nested credential fields through the real connection validator before store or SDK access", async () => {
    const store: GitHubCopilotConnectionStorePort = {
      get: vi.fn<GitHubCopilotConnectionStorePort["get"]>().mockResolvedValue(undefined),
      connect: vi.fn<GitHubCopilotConnectionStorePort["connect"]>().mockRejectedValue(new Error("unused")),
      saveSettings: vi.fn<GitHubCopilotConnectionStorePort["saveSettings"]>().mockRejectedValue(new Error("unused")),
      replaceCredential: vi.fn<GitHubCopilotConnectionStorePort["replaceCredential"]>().mockResolvedValue(false),
      disconnect: vi.fn<GitHubCopilotConnectionStorePort["disconnect"]>().mockResolvedValue(undefined),
      deactivate: vi.fn<GitHubCopilotConnectionStorePort["deactivate"]>().mockResolvedValue(undefined),
    };
    const services = integration();
    const connections = new GitHubCopilotConnectionService(store, { tenantId: "tenant-1" });
    const app = await server({ githubCopilot: { oauth: services.oauth, connections } });
    for (const request of [MUTATIONS[1], MUTATIONS[2]]) {
      for (const field of ["accessToken", "clientSecret", "apiKey", "actorId"]) {
        const response = await app.inject({ ...request, payload: { ...request.payload, connection: { ...DRAFT, [field]: "untrusted-private-value" } } });
        expect(response.statusCode).toBe(400);
        expect(response.body).not.toContain("untrusted-private-value");
      }
    }
    expect(store.get).not.toHaveBeenCalled();
    expect(store.saveSettings).not.toHaveBeenCalled();
  });

  it.each([Error, TypeError])("redacts unexpected %s messages across every service route", async (ErrorClass) => {
    const services = integration();
    const error = new ErrorClass(PRIVATE_ERROR);
    services.connections.status.mockRejectedValue(error);
    services.connections.listModels.mockRejectedValue(error);
    services.connections.test.mockRejectedValue(error);
    services.connections.save.mockRejectedValue(error);
    services.connections.disconnect.mockRejectedValue(error);
    services.connections.deactivate.mockRejectedValue(error);
    services.oauth.start.mockRejectedValue(error);
    services.oauth.complete.mockRejectedValue(error);
    const app = await server({ githubCopilot: services });
    for (const request of [{ method: "GET" as const, url: "/api/account/github-copilot" }, { method: "GET" as const, url: "/api/account/github-copilot/models" }, ...MUTATIONS]) {
      const response = await app.inject(request);
      expect(response.statusCode).toBeGreaterThanOrEqual(400);
      expect(response.body).not.toContain("ghp_example_private_token");
      expect(response.body).not.toContain("example-private-secret");
      expect(response.body).not.toContain(PRIVATE_ERROR);
    }
    const callback = await app.inject({ method: "GET", url: "/api/auth/github-copilot/callback?code=unused" });
    expect(callback.statusCode).toBe(302);
    expect(callback.headers.location).toBe("/?copilotError=authorization_failed");
    expect(callback.body).not.toContain(PRIVATE_ERROR);
  });

  it("redacts authentication errors on status, mutations and callbacks", async () => {
    const services = integration();
    const auth = authService(GOOGLE);
    vi.mocked(auth.authenticate).mockRejectedValue(new Error(PRIVATE_ERROR));
    const app = await server({ auth, githubCopilot: services });
    for (const request of [{ method: "GET" as const, url: "/api/account/github-copilot" }, ...MUTATIONS]) {
      const response = await app.inject(request);
      expect(response.statusCode).toBeGreaterThanOrEqual(400);
      expect(response.body).not.toContain(PRIVATE_ERROR);
      expect(response.body).not.toContain("ghp_example_private_token");
    }
    const callback = await app.inject({ method: "GET", url: "/api/auth/github-copilot/callback?code=unused" });
    expect(callback.statusCode).toBe(302);
    expect(callback.headers.location).toBe("/?copilotError=authorization_failed");
    expect(callback.headers["set-cookie"]).toBe(CLEAR_COOKIE);
    expect(callback.body).not.toContain(PRIVATE_ERROR);
    expect(services.oauth.complete).not.toHaveBeenCalled();
    expect(services.connections.status).not.toHaveBeenCalled();
  });
});
