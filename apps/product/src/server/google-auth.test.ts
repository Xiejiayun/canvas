import { createHash, generateKeyPairSync, sign } from "node:crypto";

import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { hashProjectApiTokenSecret, mintProjectApiTokenSecret } from "@societas/product-runtime";
import type {
  GoogleAuthIdentity,
  GoogleAuthLoginAttempt,
  GoogleAuthSession,
  GoogleAuthStore,
} from "@societas/product-runtime";

import { warmProductServer } from "../test/warm-product-server";
import { createProductServer, type ProductApiHandlers } from "./app";
import { createGoogleAuthService } from "./google-auth";

const NOW = new Date("2026-08-01T02:00:00.000Z");

function digest(value: string): string {
  return `sha256:${createHash("sha256").update(value).digest("hex")}`;
}

function cookieValue(header: string, name: string): string {
  const match = new RegExp(`(?:^|; )${name}=([^;]+)`, "u").exec(header);
  if (match?.[1] === undefined) throw new Error(`Missing ${name} cookie`);
  return match[1];
}

class MemoryGoogleAuthStore implements GoogleAuthStore {
  readonly attempts = new Map<string, GoogleAuthLoginAttempt>();
  readonly identities = new Map<string, GoogleAuthIdentity>();
  readonly sessions = new Map<string, { actorId: string; expiresAt: string }>();
  lastConsumed?: GoogleAuthLoginAttempt;

  async createLoginAttempt(attempt: GoogleAuthLoginAttempt) {
    this.attempts.set(attempt.stateHash, structuredClone(attempt));
  }

  async consumeLoginAttempt(stateHash: string, now: string) {
    const attempt = this.attempts.get(stateHash);
    if (attempt === undefined || attempt.expiresAt <= now) return undefined;
    this.attempts.delete(stateHash);
    this.lastConsumed = structuredClone(attempt);
    return structuredClone(attempt);
  }

  async upsertIdentity(input: GoogleAuthIdentity) {
    const existing = this.identities.get(input.googleSubject);
    const identity = { ...input, actorId: existing?.actorId ?? input.actorId };
    this.identities.set(input.googleSubject, identity);
    return structuredClone(identity);
  }

  async createSession(input: { tokenHash: string; actorId: string; expiresAt: string }) {
    this.sessions.set(input.tokenHash, { actorId: input.actorId, expiresAt: input.expiresAt });
  }

  async getSession(tokenHash: string, now: string): Promise<GoogleAuthSession | undefined> {
    const session = this.sessions.get(tokenHash);
    if (session === undefined || session.expiresAt <= now) return undefined;
    const identity = [...this.identities.values()].find((candidate) => candidate.actorId === session.actorId);
    return identity === undefined ? undefined : { ...structuredClone(identity), expiresAt: session.expiresAt };
  }

  async revokeSession(tokenHash: string) {
    this.sessions.delete(tokenHash);
  }
}

function service(store: MemoryGoogleAuthStore, overrides: Partial<Parameters<typeof createGoogleAuthService>[0]> = {}) {
  return createGoogleAuthService({
    store,
    googleEnabled: true,
    clientId: "canvas.apps.googleusercontent.com",
    clientSecret: "google-secret",
    redirectUri: "https://canvas.example.com/api/auth/google/callback",
    allowedEmails: ["owner@example.com"],
    allowedDomains: [],
    sessionTtlMs: 7 * 24 * 60 * 60 * 1_000,
    cookieSecure: true,
    developmentAuth: false,
    developmentActorId: "human-demo",
    now: () => new Date(NOW),
    exchangeCode: async () => ({ idToken: "id-token" }),
    verifyIdToken: async () => ({
      googleSubject: "google-subject-1",
      email: "owner@example.com",
      displayName: "Canvas Owner",
    }),
    ...overrides,
  });
}

function beginState(started: Awaited<ReturnType<ReturnType<typeof service>["beginGoogleLogin"]>>) {
  const state = cookieValue(started.stateCookie, "canvas_oauth_state");
  return { state, cookie: `canvas_oauth_state=${state}` };
}

const servers: Awaited<ReturnType<typeof createProductServer>>[] = [];

afterEach(async () => {
  await Promise.all(servers.splice(0).map(async (server) => server.close()));
});

describe("Google authentication", () => {
  beforeAll(warmProductServer);

  it("authenticates only a closed Project Bearer token without accepting it as a cookie", async () => {
    const store = new MemoryGoogleAuthStore();
    const secret = mintProjectApiTokenSecret(() => Buffer.alloc(32, 5));
    const authenticateToken = vi.fn(async () => ({
      projectId: "project-1",
      tokenId: "token-1",
      scope: "read" as const,
      actorId: "actor-1",
      email: "owner@example.com",
      displayName: "Canvas Owner",
      expiresAt: "2026-09-01T00:00:00.000Z",
    }));
    const auth = service(store, { apiTokens: { authenticateToken } });
    await expect(auth.authenticateApiToken(`Bearer ${secret}`)).resolves.toEqual({
      actorId: "actor-1",
      email: "owner@example.com",
      displayName: "Canvas Owner",
      authMethod: "api_token",
      apiTokenId: "token-1",
      apiTokenProjectId: "project-1",
      apiTokenScope: "read",
    });
    expect(authenticateToken).toHaveBeenCalledWith(hashProjectApiTokenSecret(secret), NOW.toISOString());
    await expect(auth.authenticateApiToken(`Basic ${secret}`)).resolves.toBeUndefined();
    await expect(auth.authenticateApiToken("Bearer canvas_pat_short")).resolves.toBeUndefined();
    await expect(auth.authenticate(`canvas_session=${secret}`)).resolves.toBeUndefined();
  });

  it("creates one-time state, nonce, and PKCE before redirecting to Google", async () => {
    const store = new MemoryGoogleAuthStore();
    const auth = service(store);
    const started = await auth.beginGoogleLogin("/workflows");
    const { state } = beginState(started);
    const url = new URL(started.authorizationUrl);

    expect(url.origin + url.pathname).toBe("https://accounts.google.com/o/oauth2/v2/auth");
    expect(url.searchParams.get("state")).toBe(state);
    expect(url.searchParams.get("nonce")).toBeTruthy();
    expect(url.searchParams.get("code_challenge_method")).toBe("S256");
    expect(url.searchParams.get("scope")).toBe("openid email profile");
    expect(store.attempts.get(digest(state))?.returnTo).toBe("/workflows");
    expect(started.stateCookie).toContain("HttpOnly");
    expect(started.stateCookie).toContain("SameSite=Lax");
    expect(started.stateCookie).toContain("Secure");
  });

  it("exchanges the code once, persists a stable actor, authenticates the session, and revokes logout", async () => {
    const store = new MemoryGoogleAuthStore();
    const exchangeCode = vi.fn(async () => ({ idToken: "id-token" }));
    const auth = service(store, { exchangeCode });
    const started = await auth.beginGoogleLogin("//evil.example/path");
    const { state, cookie } = beginState(started);
    const completed = await auth.completeGoogleLogin({ code: "google-code", state }, cookie);

    expect(completed.returnTo).toBe("/");
    expect(exchangeCode).toHaveBeenCalledWith(expect.objectContaining({
      code: "google-code",
      clientId: "canvas.apps.googleusercontent.com",
      clientSecret: "google-secret",
      codeVerifier: store.lastConsumed?.pkceVerifier,
    }));
    const sessionToken = cookieValue(completed.sessionCookie, "canvas_session");
    expect(store.sessions.has(digest(sessionToken))).toBe(true);
    expect(await auth.authenticate(`canvas_session=${sessionToken}`)).toEqual(completed.identity);
    await expect(auth.completeGoogleLogin({ code: "google-code", state }, cookie)).rejects.toThrow(/already used/u);

    const secondStarted = await auth.beginGoogleLogin();
    const second = beginState(secondStarted);
    const secondCompleted = await auth.completeGoogleLogin({ code: "second-code", state: second.state }, second.cookie);
    expect(secondCompleted.identity.actorId).toBe(completed.identity.actorId);

    const expired = await auth.logout(`canvas_session=${sessionToken}`);
    expect(expired).toContain("Max-Age=0");
    expect(await auth.authenticate(`canvas_session=${sessionToken}`)).toBeUndefined();
  });

  it("rejects state mismatch and accounts outside the configured access policy", async () => {
    const store = new MemoryGoogleAuthStore();
    const exchangeCode = vi.fn(async () => ({ idToken: "id-token" }));
    const auth = service(store, {
      exchangeCode,
      verifyIdToken: async () => ({
        googleSubject: "google-subject-2",
        email: "outsider@example.net",
        displayName: "Outsider",
      }),
    });
    const started = await auth.beginGoogleLogin();
    const { state, cookie } = beginState(started);
    await expect(auth.completeGoogleLogin({ code: "code", state }, "canvas_oauth_state=different-state-token-1234567890")).rejects.toThrow(/did not match/u);
    expect(exchangeCode).not.toHaveBeenCalled();
    await expect(auth.completeGoogleLogin({ code: "code", state }, cookie)).rejects.toThrow(/not allowed/u);
    expect(store.sessions.size).toBe(0);
  });

  it("verifies a Google RS256 ID token before accepting its claims", async () => {
    const store = new MemoryGoogleAuthStore();
    const { publicKey, privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
    const jwk = publicKey.export({ format: "jwk" });
    const fetchImpl = vi.fn(async () => new Response(JSON.stringify({
      keys: [{ ...jwk, kid: "google-key-1", alg: "RS256", use: "sig" }],
    })));
    const auth = service(store, {
      allowedEmails: [],
      allowedDomains: ["example.com"],
      fetchImpl,
      exchangeCode: async () => {
        const nonce = store.lastConsumed?.nonce;
        if (nonce === undefined) throw new Error("missing nonce");
        const header = Buffer.from(JSON.stringify({ alg: "RS256", typ: "JWT", kid: "google-key-1" })).toString("base64url");
        const claims = Buffer.from(JSON.stringify({
          iss: "https://accounts.google.com",
          aud: "canvas.apps.googleusercontent.com",
          sub: "google-subject-signed",
          email: "verified@example.com",
          email_verified: true,
          name: "Verified User",
          nonce,
          iat: Math.floor(NOW.getTime() / 1_000),
          exp: Math.floor(NOW.getTime() / 1_000) + 3_600,
        })).toString("base64url");
        const signature = sign("RSA-SHA256", Buffer.from(`${header}.${claims}`), privateKey).toString("base64url");
        return { idToken: `${header}.${claims}.${signature}` };
      },
      verifyIdToken: undefined,
    });
    const started = await auth.beginGoogleLogin();
    const callback = beginState(started);
    const completed = await auth.completeGoogleLogin({ code: "signed-code", state: callback.state }, callback.cookie);
    expect(completed.identity.email).toBe("verified@example.com");
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it("protects product APIs and passes the authenticated principal to runtime handlers", async () => {
    const store = new MemoryGoogleAuthStore();
    const auth = service(store);
    const handler = vi.fn(async () => ({ statusCode: 200, body: { ok: true } }));
    const handlers: ProductApiHandlers = {
      workspace: handler,
      workflowGraph: handler,
      workflowRun: handler,
      workflowSchedule: handler,
      boardCommand: handler,
      candidateApply: handler,
      undoRedo: handler,
      presence: handler,
      agentLifecycle: handler,
    };
    const server = await createProductServer({ apiHandlers: handlers, auth, serveStatic: false });
    servers.push(server);

    expect((await server.inject({ method: "GET", url: "/api/projects/project-1/workspace" })).statusCode).toBe(401);
    const started = await auth.beginGoogleLogin();
    const callback = beginState(started);
    const completed = await auth.completeGoogleLogin({ code: "code", state: callback.state }, callback.cookie);
    const sessionToken = cookieValue(completed.sessionCookie, "canvas_session");
    const response = await server.inject({
      method: "GET",
      url: "/api/projects/project-1/workspace",
      headers: { cookie: `canvas_session=${sessionToken}` },
    });
    expect(response.statusCode).toBe(200);
    expect(handler).toHaveBeenLastCalledWith(
      { method: "GET", path: "/api/projects/project-1/workspace" },
      completed.identity,
      expect.any(AbortSignal),
    );
  });

  it("accepts a verified Google access token only on account model routes", async () => {
    const store = new MemoryGoogleAuthStore();
    const auth = service(store, {
      fetchImpl: vi.fn(async (input, init) => {
        expect(String(input)).toBe("https://openidconnect.googleapis.com/v1/userinfo");
        expect(new Headers(init?.headers).get("authorization")).toBe("Bearer desktop-google-access");
        return new Response(JSON.stringify({
          sub: "desktop-subject",
          email: "owner@example.com",
          email_verified: true,
          name: "Desktop Owner",
        }), { status: 200 });
      }) as typeof fetch,
    });
    const handler = vi.fn(async () => ({ statusCode: 200, body: { ok: true } }));
    const handlers: ProductApiHandlers = {
      workspace: handler,
      workflowGraph: handler,
      workflowRun: handler,
      workflowSchedule: handler,
      boardCommand: handler,
      candidateApply: handler,
      undoRedo: handler,
      presence: handler,
      agentLifecycle: handler,
    };
    const server = await createProductServer({ apiHandlers: handlers, auth, serveStatic: false });
    servers.push(server);

    const account = await server.inject({
      method: "GET",
      url: "/api/account/model-connection",
      headers: { authorization: "Bearer desktop-google-access" },
    });
    expect(account.statusCode).toBe(200);
    const identity = store.identities.get("desktop-subject");
    expect(identity).toBeDefined();
    expect(handler).toHaveBeenLastCalledWith(
      { method: "GET", path: "/api/account/model-connection" },
      { actorId: identity!.actorId, email: "owner@example.com", displayName: "Desktop Owner", authMethod: "google" },
      expect.any(AbortSignal),
    );
    expect((await server.inject({
      method: "GET",
      url: "/api/projects/project-1/workspace",
      headers: { authorization: "Bearer desktop-google-access" },
    })).statusCode).toBe(401);
  });

  it.each(["web-first", "desktop-first"] as const)("resolves browser and native Google login to one canonical actor (%s)", async (order) => {
    const store = new MemoryGoogleAuthStore();
    const profiles = new Map([
      ["Bearer first-google-access", { sub: "google-subject-1", email: "owner@example.com", email_verified: true, name: "Canvas Owner" }],
      ["Bearer second-google-access", { sub: "google-subject-2", email: "second@example.com", email_verified: true, name: "Second Owner" }],
    ]);
    const auth = service(store, {
      allowedEmails: ["owner@example.com", "second@example.com"],
      fetchImpl: vi.fn(async (input, init) => {
        expect(String(input)).toBe("https://openidconnect.googleapis.com/v1/userinfo");
        const profile = profiles.get(new Headers(init?.headers).get("authorization") ?? "");
        return profile === undefined ? new Response(null, { status: 401 }) : Response.json(profile);
      }) as typeof fetch,
    });
    const webLogin = async () => {
      const started = beginState(await auth.beginGoogleLogin());
      return auth.completeGoogleLogin({ code: "web-code", state: started.state }, started.cookie);
    };
    const firstBearer = order === "desktop-first" ? await auth.authenticateGoogleAccessToken!("Bearer first-google-access") : undefined;
    const web = await webLogin();
    const native = firstBearer ?? await auth.authenticateGoogleAccessToken!("Bearer first-google-access");
    expect(native).toEqual(web.identity);
    expect(native!.actorId).not.toBe("google:google-subject-1");
    expect(native!.actorId).toBe(store.identities.get("google-subject-1")?.actorId);
    const sessionToken = cookieValue(web.sessionCookie, "canvas_session");
    expect(await auth.authenticate(`canvas_session=${sessionToken}`)).toEqual(native);

    const other = await auth.authenticateGoogleAccessToken!("Bearer second-google-access");
    expect(other?.actorId).toBe(store.identities.get("google-subject-2")?.actorId);
    expect(other?.actorId).not.toBe(native!.actorId);
    expect(await auth.authenticateGoogleAccessToken!("Bearer second-google-access")).toEqual(other);
    expect(await auth.authenticateGoogleAccessToken!("Bearer first-google-access")).toEqual(native);
    expect(store.identities.size).toBe(2);
    expect(store.sessions.size).toBe(1);
  });

  it("does not create canonical identities for unverified, disallowed, or invalid Google bearer credentials", async () => {
    const store = new MemoryGoogleAuthStore();
    const upsert = vi.spyOn(store, "upsertIdentity");
    const fetchImpl = vi.fn(async () => Response.json({ sub: "subject", email: "owner@example.com", email_verified: false }));
    const auth = service(store, { fetchImpl: fetchImpl as typeof fetch });
    for (const profile of [
      { sub: "subject", email: "owner@example.com", email_verified: false },
      { sub: "subject", email: "not-allowed@example.net", email_verified: true },
      { sub: "", email: "owner@example.com", email_verified: true },
    ]) {
      fetchImpl.mockResolvedValueOnce(Response.json(profile));
      expect(await auth.authenticateGoogleAccessToken!("Bearer invalid-profile")).toBeUndefined();
    }
    expect(upsert).not.toHaveBeenCalled();
    const calls = fetchImpl.mock.calls.length;
    expect(await auth.authenticateGoogleAccessToken!("Basic invalid")).toBeUndefined();
    expect(await auth.authenticateGoogleAccessToken!(`Bearer ${mintProjectApiTokenSecret(() => Buffer.alloc(32, 8))}`)).toBeUndefined();
    expect(fetchImpl).toHaveBeenCalledTimes(calls);
    expect(store.identities.size).toBe(0);
  });

  it("caches API tokens and Google access tokens within TTL without invalidating other users' cookie sessions", async () => {
    let currentTimeMs = NOW.getTime();
    const store = new MemoryGoogleAuthStore();
    const getSessionSpy = vi.spyOn(store, "getSession");
    const secret = mintProjectApiTokenSecret(() => Buffer.alloc(32, 9));
    const authenticateToken = vi.fn(async () => ({
      projectId: "project-1",
      tokenId: "token-cache-1",
      scope: "read" as const,
      actorId: "actor-pat",
      email: "pat@example.com",
      displayName: "PAT User",
      expiresAt: new Date(currentTimeMs + 120_000).toISOString(),
    }));
    const fetchImpl = vi.fn(async () => Response.json({
      sub: "bearer-subject",
      email: "owner@example.com",
      email_verified: true,
      name: "Bearer Owner",
    }));
    const auth = service(store, {
      apiTokens: { authenticateToken },
      fetchImpl: fetchImpl as typeof fetch,
      now: () => new Date(currentTimeMs),
      tokenCacheTtlMs: 30_000,
      sessionCacheTtlMs: 60_000,
    });

    // Establish a cookie session and warm its cache.
    const started = await auth.beginGoogleLogin();
    const state = beginState(started);
    const completed = await auth.completeGoogleLogin({ code: "web-code", state: state.state }, state.cookie);
    const sessionToken = cookieValue(completed.sessionCookie, "canvas_session");
    expect(await auth.authenticate(`canvas_session=${sessionToken}`)).toEqual(completed.identity);
    expect(getSessionSpy).toHaveBeenCalledTimes(0);

    // Bearer Google access token lookup is cached for tokenCacheTtlMs and does NOT invalidate cookie sessions.
    const bearerFirst = await auth.authenticateGoogleAccessToken!("Bearer cached-google-token");
    const bearerSecond = await auth.authenticateGoogleAccessToken!("Bearer cached-google-token");
    expect(bearerFirst).toBeDefined();
    expect(bearerSecond).toEqual(bearerFirst);
    expect(fetchImpl).toHaveBeenCalledTimes(1);

    // Cookie session cache remains intact (no DB lookup triggered by bearer auth).
    expect(await auth.authenticate(`canvas_session=${sessionToken}`)).toEqual(completed.identity);
    expect(getSessionSpy).toHaveBeenCalledTimes(0);

    // API token lookup is also cached within TTL.
    const patFirst = await auth.authenticateApiToken(`Bearer ${secret}`);
    const patSecond = await auth.authenticateApiToken(`Bearer ${secret}`);
    expect(patFirst).toEqual(patSecond);
    expect(authenticateToken).toHaveBeenCalledTimes(1);

    // After TTL elapses, both token caches expire and re-query.
    currentTimeMs += 31_000;
    await auth.authenticateGoogleAccessToken!("Bearer cached-google-token");
    await auth.authenticateApiToken(`Bearer ${secret}`);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    expect(authenticateToken).toHaveBeenCalledTimes(2);
  });
});
