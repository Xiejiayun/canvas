import {
  createHash,
  createPublicKey,
  randomBytes,
  randomUUID,
  verify as verifySignature,
} from "node:crypto";

import type { FastifyInstance } from "fastify";
import {
  hashProjectApiTokenSecret,
  isProjectApiTokenSecret,
  type GoogleAuthStore,
  type ProductRequestIdentity,
  type ProjectApiTokenAuthenticationPort,
} from "@societas/product-runtime";

export type { ProductRequestIdentity } from "@societas/product-runtime";

const GOOGLE_AUTHORIZATION_ENDPOINT = "https://accounts.google.com/o/oauth2/v2/auth";
const GOOGLE_TOKEN_ENDPOINT = "https://oauth2.googleapis.com/token";
const GOOGLE_JWKS_ENDPOINT = "https://www.googleapis.com/oauth2/v3/certs";
const GOOGLE_USERINFO_ENDPOINT = "https://openidconnect.googleapis.com/v1/userinfo";
const SESSION_COOKIE = "canvas_session";
const STATE_COOKIE = "canvas_oauth_state";
const LOGIN_ATTEMPT_TTL_MS = 10 * 60 * 1_000;
const JWT_CLOCK_TOLERANCE_SECONDS = 60;
const DEFAULT_SESSION_CACHE_TTL_MS = 5_000;
const DEFAULT_SESSION_CACHE_MAX_ENTRIES = 1_000;
const DEFAULT_TOKEN_CACHE_TTL_MS = 30_000;
const DEFAULT_TOKEN_CACHE_MAX_ENTRIES = 1_000;

export interface PublicAuthConfig {
  googleEnabled: boolean;
  developmentAuth: boolean;
  accessRestricted: boolean;
}

interface VerifiedGoogleIdentity {
  googleSubject: string;
  email: string;
  displayName: string;
}

interface GoogleTokenExchange {
  idToken: string;
}

interface CompletedLogin {
  identity: ProductRequestIdentity;
  returnTo: string;
  sessionCookie: string;
  clearStateCookie: string;
}

export interface GoogleAuthServiceOptions {
  store: GoogleAuthStore;
  apiTokens?: ProjectApiTokenAuthenticationPort;
  googleEnabled: boolean;
  clientId?: string;
  clientSecret?: string;
  redirectUri?: string;
  allowedEmails: readonly string[];
  allowedDomains: readonly string[];
  sessionTtlMs: number;
  cookieSecure: boolean;
  developmentAuth: boolean;
  developmentActorId: string;
  sessionCacheTtlMs?: number;
  sessionCacheMaxEntries?: number;
  tokenCacheTtlMs?: number;
  tokenCacheMaxEntries?: number;
  fetchImpl?: typeof fetch;
  now?: () => Date;
  exchangeCode?: (input: {
    code: string;
    codeVerifier: string;
    clientId: string;
    clientSecret: string;
    redirectUri: string;
  }) => Promise<GoogleTokenExchange>;
  verifyIdToken?: (token: string, clientId: string, nonce: string, now: Date) => Promise<VerifiedGoogleIdentity>;
}

export interface ProductAuthService {
  publicConfig(): PublicAuthConfig;
  authenticate(cookieHeader: string | undefined): Promise<ProductRequestIdentity | undefined>;
  authenticateApiToken(authorizationHeader: string | undefined): Promise<ProductRequestIdentity | undefined>;
  authenticateGoogleAccessToken?(authorizationHeader: string | undefined): Promise<ProductRequestIdentity | undefined>;
  beginGoogleLogin(returnTo?: string): Promise<{ authorizationUrl: string; stateCookie: string }>;
  completeGoogleLogin(query: unknown, cookieHeader: string | undefined): Promise<CompletedLogin>;
  logout(cookieHeader: string | undefined): Promise<string>;
  clearStateCookie(): string;
}

function object(value: unknown, label: string): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error(`${label} must be an object`);
  }
  return value as Record<string, unknown>;
}

function bounded(value: unknown, label: string, maximum: number): string {
  if (typeof value !== "string" || value.length === 0 || value.length > maximum) {
    throw new Error(`${label} is invalid`);
  }
  return value;
}

function token(bytes = 32): string {
  return randomBytes(bytes).toString("base64url");
}

function hashToken(value: string): string {
  return `sha256:${createHash("sha256").update(value).digest("hex")}`;
}

function addMilliseconds(value: Date, milliseconds: number): Date {
  return new Date(value.getTime() + milliseconds);
}

function localReturnTo(value: string | undefined): string {
  if (
    value === undefined
    || value.length === 0
    || value.length > 1_024
    || !value.startsWith("/")
    || value.startsWith("//")
    || value.includes("\\")
    || [...value].some((character) => {
      const codePoint = character.codePointAt(0)!;
      return codePoint < 32 || codePoint === 127;
    })
  ) return "/";
  return value;
}

function cookieValue(cookieHeader: string | undefined, name: string): string | undefined {
  if (cookieHeader === undefined) return undefined;
  for (const part of cookieHeader.split(";")) {
    const separator = part.indexOf("=");
    if (separator < 0 || part.slice(0, separator).trim() !== name) continue;
    const value = part.slice(separator + 1).trim();
    if (/^[A-Za-z0-9_-]{20,256}$/u.test(value)) return value;
  }
  return undefined;
}

function serializeCookie(name: string, value: string, options: {
  maxAgeSeconds: number;
  secure: boolean;
  sameSite: "Lax" | "Strict";
}): string {
  return [
    `${name}=${value}`,
    "Path=/",
    "HttpOnly",
    `SameSite=${options.sameSite}`,
    options.secure ? "Secure" : "",
    `Max-Age=${options.maxAgeSeconds}`,
  ].filter(Boolean).join("; ");
}

function expiredCookie(name: string, secure: boolean): string {
  return [
    `${name}=`,
    "Path=/",
    "HttpOnly",
    "SameSite=Lax",
    secure ? "Secure" : "",
    "Max-Age=0",
  ].filter(Boolean).join("; ");
}

function emailDomain(email: string): string {
  return email.slice(email.lastIndexOf("@") + 1).toLowerCase();
}

function decodeJwtSegment(segment: string, label: string): Record<string, unknown> {
  if (!/^[A-Za-z0-9_-]+$/u.test(segment) || segment.length > 16_384) {
    throw new Error(`Google ID token ${label} is malformed`);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(segment, "base64url").toString("utf8")) as unknown;
  } catch {
    throw new Error(`Google ID token ${label} is malformed`);
  }
  return object(parsed, `Google ID token ${label}`);
}

class GoogleIdTokenVerifier {
  readonly #fetch: typeof fetch;
  #keys = new Map<string, Record<string, unknown>>();
  #expiresAt = 0;

  constructor(fetchImpl: typeof fetch) {
    this.#fetch = fetchImpl;
  }

  async #refresh(now: Date): Promise<void> {
    const response = await this.#fetch(GOOGLE_JWKS_ENDPOINT, {
      headers: { accept: "application/json" },
      signal: AbortSignal.timeout(10_000),
    });
    if (!response.ok) throw new Error(`Google signing keys failed with HTTP ${response.status}`);
    const raw = await response.text();
    if (raw.length > 128_000) throw new Error("Google signing key response is too large");
    const body = object(JSON.parse(raw) as unknown, "Google signing key response");
    if (!Array.isArray(body["keys"]) || body["keys"].length === 0 || body["keys"].length > 20) {
      throw new Error("Google signing key response is invalid");
    }
    const keys = new Map<string, Record<string, unknown>>();
    for (const rawKey of body["keys"]) {
      const key = object(rawKey, "Google signing key");
      const kid = bounded(key["kid"], "Google signing key id", 256);
      if (
        key["kty"] !== "RSA"
        || (key["alg"] !== undefined && key["alg"] !== "RS256")
        || (key["use"] !== undefined && key["use"] !== "sig")
      ) continue;
      keys.set(kid, key);
    }
    if (keys.size === 0) throw new Error("Google returned no usable signing key");
    this.#keys = keys;
    this.#expiresAt = now.getTime() + 60 * 60 * 1_000;
  }

  async verify(jwt: string, clientId: string, nonce: string, now: Date): Promise<VerifiedGoogleIdentity> {
    if (jwt.length > 32_000) throw new Error("Google ID token is too large");
    const parts = jwt.split(".");
    if (parts.length !== 3) throw new Error("Google ID token is malformed");
    const header = decodeJwtSegment(parts[0]!, "header");
    const claims = decodeJwtSegment(parts[1]!, "claims");
    const kid = bounded(header["kid"], "Google ID token key id", 256);
    if (header["alg"] !== "RS256" || (header["typ"] !== undefined && header["typ"] !== "JWT")) {
      throw new Error("Google ID token algorithm is invalid");
    }
    if (this.#expiresAt <= now.getTime() || !this.#keys.has(kid)) await this.#refresh(now);
    const jwk = this.#keys.get(kid);
    if (jwk === undefined) throw new Error("Google ID token signing key is unknown");
    let signature: Buffer;
    try {
      if (!/^[A-Za-z0-9_-]+$/u.test(parts[2]!) || parts[2]!.length > 8_192) {
        throw new Error("invalid signature encoding");
      }
      signature = Buffer.from(parts[2]!, "base64url");
    } catch {
      throw new Error("Google ID token signature is malformed");
    }
    if (!verifySignature(
      "RSA-SHA256",
      Buffer.from(`${parts[0]}.${parts[1]}`, "ascii"),
      createPublicKey({ key: jwk, format: "jwk" } as Parameters<typeof createPublicKey>[0]),
      signature,
    )) throw new Error("Google ID token signature is invalid");

    const nowSeconds = Math.floor(now.getTime() / 1_000);
    const expiresAt = claims["exp"];
    const issuedAt = claims["iat"];
    if (
      (claims["iss"] !== "https://accounts.google.com" && claims["iss"] !== "accounts.google.com")
      || claims["aud"] !== clientId
      || claims["nonce"] !== nonce
      || !Number.isSafeInteger(expiresAt)
      || (expiresAt as number) <= nowSeconds - JWT_CLOCK_TOLERANCE_SECONDS
      || !Number.isSafeInteger(issuedAt)
      || (issuedAt as number) > nowSeconds + JWT_CLOCK_TOLERANCE_SECONDS
      || (expiresAt as number) - (issuedAt as number) > 2 * 60 * 60
      || (claims["nbf"] !== undefined && (!Number.isSafeInteger(claims["nbf"]) || (claims["nbf"] as number) > nowSeconds + JWT_CLOCK_TOLERANCE_SECONDS))
      || claims["email_verified"] !== true
    ) throw new Error("Google ID token claims are invalid");
    const googleSubject = bounded(claims["sub"], "Google subject", 255);
    const email = bounded(claims["email"], "Google email", 320).trim().toLowerCase();
    if (!/^[^@\s]+@[^@\s]+$/u.test(email)) throw new Error("Google email is invalid");
    const rawName = typeof claims["name"] === "string" ? claims["name"].trim() : "";
    const displayName = (rawName.length === 0 ? email.slice(0, email.indexOf("@")) : rawName).slice(0, 160);
    if (displayName.length === 0) throw new Error("Google display name is invalid");
    return { googleSubject, email, displayName };
  }
}

class BoundedSessionCache {
  readonly #entries = new Map<string, { identity: ProductRequestIdentity; expiresAtMs: number }>();
  readonly #ttlMs: number;
  readonly #maxEntries: number;

  constructor(ttlMs: number, maxEntries: number) {
    this.#ttlMs = Math.max(0, ttlMs);
    this.#maxEntries = Math.max(0, maxEntries);
  }

  get(tokenHash: string, nowMs: number): ProductRequestIdentity | undefined {
    if (this.#ttlMs === 0 || this.#maxEntries === 0) return undefined;
    const entry = this.#entries.get(tokenHash);
    if (entry === undefined) return undefined;
    if (entry.expiresAtMs <= nowMs) {
      this.#entries.delete(tokenHash);
      return undefined;
    }
    this.#entries.delete(tokenHash);
    this.#entries.set(tokenHash, entry);
    return { ...entry.identity };
  }

  set(tokenHash: string, identity: ProductRequestIdentity, sessionExpiresAtIso: string, nowMs: number): void {
    if (this.#ttlMs === 0 || this.#maxEntries === 0) return;
    const sessionExpiresAtMs = Date.parse(sessionExpiresAtIso);
    if (!Number.isFinite(sessionExpiresAtMs)) return;
    const expiresAtMs = Math.min(nowMs + this.#ttlMs, sessionExpiresAtMs);
    if (expiresAtMs <= nowMs) {
      this.#entries.delete(tokenHash);
      return;
    }
    if (this.#entries.has(tokenHash)) {
      this.#entries.delete(tokenHash);
    } else if (this.#entries.size >= this.#maxEntries) {
      const oldestKey = this.#entries.keys().next().value;
      if (oldestKey !== undefined) this.#entries.delete(oldestKey);
    }
    this.#entries.set(tokenHash, { identity: { ...identity }, expiresAtMs });
  }

  delete(tokenHash: string): void {
    this.#entries.delete(tokenHash);
  }

  deleteByActorId(actorId: string): void {
    for (const [tokenHash, entry] of this.#entries) {
      if (entry.identity.actorId === actorId) this.#entries.delete(tokenHash);
    }
  }
}

export function createGoogleAuthService(options: GoogleAuthServiceOptions): ProductAuthService {
  const fetchImpl = options.fetchImpl ?? fetch;
  const now = options.now ?? (() => new Date());
  const sessionCache = new BoundedSessionCache(
    options.sessionCacheTtlMs ?? DEFAULT_SESSION_CACHE_TTL_MS,
    options.sessionCacheMaxEntries ?? DEFAULT_SESSION_CACHE_MAX_ENTRIES,
  );
  const apiTokenCache = new BoundedSessionCache(
    options.tokenCacheTtlMs ?? DEFAULT_TOKEN_CACHE_TTL_MS,
    options.tokenCacheMaxEntries ?? DEFAULT_TOKEN_CACHE_MAX_ENTRIES,
  );
  const googleAccessTokenCache = new BoundedSessionCache(
    options.tokenCacheTtlMs ?? DEFAULT_TOKEN_CACHE_TTL_MS,
    options.tokenCacheMaxEntries ?? DEFAULT_TOKEN_CACHE_MAX_ENTRIES,
  );
  const revocationEpochs = new Map<string, number>();
  let authMutationEpoch = 0;
  const verifier = new GoogleIdTokenVerifier(fetchImpl);
  const exchangeCode = options.exchangeCode ?? (async (input): Promise<GoogleTokenExchange> => {
    const response = await fetchImpl(GOOGLE_TOKEN_ENDPOINT, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
      body: new URLSearchParams({
        grant_type: "authorization_code",
        code: input.code,
        client_id: input.clientId,
        client_secret: input.clientSecret,
        redirect_uri: input.redirectUri,
        code_verifier: input.codeVerifier,
      }),
      signal: AbortSignal.timeout(15_000),
    });
    const raw = await response.text();
    if (raw.length > 128_000) throw new Error("Google token response is too large");
    if (!response.ok) throw new Error(`Google token exchange failed with HTTP ${response.status}`);
    const body = object(JSON.parse(raw) as unknown, "Google token response");
    return { idToken: bounded(body["id_token"], "Google ID token", 32_000) };
  });
  const verifyIdToken = options.verifyIdToken
    ?? ((jwt, clientId, nonce, at) => verifier.verify(jwt, clientId, nonce, at));
  const enabled = options.googleEnabled
    && options.clientId !== undefined
    && options.clientSecret !== undefined
    && options.redirectUri !== undefined;
  const restricted = options.allowedEmails.length > 0 || options.allowedDomains.length > 0;

  const requireGoogleConfig = () => {
    if (!enabled) throw new Error("Google authentication is not configured");
    return {
      clientId: options.clientId!,
      clientSecret: options.clientSecret!,
      redirectUri: options.redirectUri!,
    };
  };

  return {
    publicConfig() {
      return {
        googleEnabled: enabled,
        developmentAuth: options.developmentAuth,
        accessRestricted: restricted,
      };
    },

    async authenticate(cookieHeader) {
      if (options.developmentAuth) {
        return {
          actorId: options.developmentActorId,
          email: `${options.developmentActorId}@local.invalid`,
          displayName: "Local developer",
          authMethod: "development",
        };
      }
      const sessionToken = cookieValue(cookieHeader, SESSION_COOKIE);
      if (sessionToken === undefined) return undefined;
      const tokenHash = hashToken(sessionToken);
      const at = now();
      const nowMs = at.getTime();
      const cached = sessionCache.get(tokenHash, nowMs);
      if (cached !== undefined) return cached;
      const lookupEpoch = authMutationEpoch;
      const tokenEpoch = revocationEpochs.get(tokenHash) ?? 0;
      const session = await options.store.getSession(tokenHash, at.toISOString());
      if (session === undefined) {
        sessionCache.delete(tokenHash);
        return undefined;
      }
      const identity: ProductRequestIdentity = {
        actorId: session.actorId,
        email: session.email,
        displayName: session.displayName,
        authMethod: "google",
      };
      if (lookupEpoch === authMutationEpoch && (revocationEpochs.get(tokenHash) ?? 0) === tokenEpoch) {
        sessionCache.set(tokenHash, identity, session.expiresAt, nowMs);
      }
      return identity;
    },

    async authenticateApiToken(authorizationHeader) {
      const match = /^Bearer ([^\s]+)$/u.exec(authorizationHeader ?? "");
      const secret = match?.[1];
      if (secret === undefined || !isProjectApiTokenSecret(secret)) return undefined;
      const tokenHash = hashProjectApiTokenSecret(secret);
      const at = now();
      const nowMs = at.getTime();
      const cached = apiTokenCache.get(tokenHash, nowMs);
      if (cached !== undefined) return cached;
      const principal = await options.apiTokens?.authenticateToken(
        tokenHash,
        at.toISOString(),
      );
      if (principal === undefined) {
        apiTokenCache.delete(tokenHash);
        return undefined;
      }
      const identity: ProductRequestIdentity = {
        actorId: principal.actorId,
        email: principal.email,
        displayName: principal.displayName,
        authMethod: "api_token",
        apiTokenId: principal.tokenId,
        apiTokenProjectId: principal.projectId,
        apiTokenScope: principal.scope,
      };
      apiTokenCache.set(tokenHash, identity, principal.expiresAt, nowMs);
      return identity;
    },

    async authenticateGoogleAccessToken(authorizationHeader) {
      const match = /^Bearer ([^\s]+)$/u.exec(authorizationHeader ?? "");
      const accessToken = match?.[1];
      if (accessToken === undefined || accessToken.length > 8_192 || isProjectApiTokenSecret(accessToken)) return undefined;
      const tokenHash = hashToken(accessToken);
      const at = now();
      const nowMs = at.getTime();
      const cached = googleAccessTokenCache.get(tokenHash, nowMs);
      if (cached !== undefined) return cached;
      const response = await fetchImpl(GOOGLE_USERINFO_ENDPOINT, {
        headers: { authorization: `Bearer ${accessToken}`, accept: "application/json" },
        signal: AbortSignal.timeout(10_000),
      });
      if (!response.ok) return undefined;
      const raw = await response.text();
      if (raw.length > 64_000) return undefined;
      let profile: Record<string, unknown>;
      try {
        profile = object(JSON.parse(raw) as unknown, "Google user-info response");
      } catch {
        return undefined;
      }
      if (profile["email_verified"] !== true) return undefined;
      const subject = typeof profile["sub"] === "string" ? profile["sub"] : "";
      const email = typeof profile["email"] === "string" ? profile["email"].trim().toLowerCase() : "";
      const rawName = typeof profile["name"] === "string" ? profile["name"].trim() : "";
      if (subject === "" || subject.length > 255 || !/^[^@\s]+@[^@\s]+$/u.test(email)) return undefined;
      if (restricted && !options.allowedEmails.includes(email) && !options.allowedDomains.includes(emailDomain(email))) return undefined;
      const identity = await options.store.upsertIdentity({
        actorId: `google:${randomUUID()}`,
        googleSubject: subject,
        email,
        displayName: (rawName || email.slice(0, email.indexOf("@"))).slice(0, 160),
        loginAt: at.toISOString(),
      });
      const resolved: ProductRequestIdentity = {
        actorId: identity.actorId,
        email: identity.email,
        displayName: identity.displayName,
        authMethod: "google",
      };
      const cacheExpiresAt = addMilliseconds(at, options.tokenCacheTtlMs ?? DEFAULT_TOKEN_CACHE_TTL_MS).toISOString();
      googleAccessTokenCache.set(tokenHash, resolved, cacheExpiresAt, nowMs);
      return resolved;
    },

    async beginGoogleLogin(returnTo) {
      const config = requireGoogleConfig();
      const at = now();
      const state = token();
      const nonce = token();
      const pkceVerifier = token(48);
      const pkceChallenge = createHash("sha256").update(pkceVerifier).digest("base64url");
      await options.store.createLoginAttempt({
        stateHash: hashToken(state),
        pkceVerifier,
        nonce,
        returnTo: localReturnTo(returnTo),
        createdAt: at.toISOString(),
        expiresAt: addMilliseconds(at, LOGIN_ATTEMPT_TTL_MS).toISOString(),
      });
      const authorizationUrl = new URL(GOOGLE_AUTHORIZATION_ENDPOINT);
      authorizationUrl.search = new URLSearchParams({
        client_id: config.clientId,
        redirect_uri: config.redirectUri,
        response_type: "code",
        scope: "openid email profile",
        state,
        nonce,
        code_challenge: pkceChallenge,
        code_challenge_method: "S256",
        prompt: "select_account",
      }).toString();
      return {
        authorizationUrl: authorizationUrl.toString(),
        stateCookie: serializeCookie(STATE_COOKIE, state, {
          maxAgeSeconds: LOGIN_ATTEMPT_TTL_MS / 1_000,
          secure: options.cookieSecure,
          sameSite: "Lax",
        }),
      };
    },

    async completeGoogleLogin(query, cookieHeader) {
      const config = requireGoogleConfig();
      const values = object(query, "Google callback query");
      if (values["error"] !== undefined) throw new Error("Google authorization was denied");
      const state = bounded(values["state"], "Google callback state", 256);
      const stateCookie = cookieValue(cookieHeader, STATE_COOKIE);
      if (stateCookie === undefined || stateCookie !== state) throw new Error("Google callback state did not match");
      const attempt = await options.store.consumeLoginAttempt(hashToken(state), now().toISOString());
      if (attempt === undefined) throw new Error("Google login attempt is missing, expired, or already used");
      const code = bounded(values["code"], "Google authorization code", 4_096);
      const exchanged = await exchangeCode({
        code,
        codeVerifier: attempt.pkceVerifier,
        clientId: config.clientId,
        clientSecret: config.clientSecret,
        redirectUri: config.redirectUri,
      });
      const google = await verifyIdToken(exchanged.idToken, config.clientId, attempt.nonce, now());
      const normalizedEmail = google.email.toLowerCase();
      if (
        restricted
        && !options.allowedEmails.includes(normalizedEmail)
        && !options.allowedDomains.includes(emailDomain(normalizedEmail))
      ) throw new Error("This Google account is not allowed to access Canvas");
      const loggedInAt = now();
      const identity = await options.store.upsertIdentity({
        actorId: `google:${randomUUID()}`,
        googleSubject: google.googleSubject,
        email: normalizedEmail,
        displayName: google.displayName,
        loginAt: loggedInAt.toISOString(),
      });
      authMutationEpoch += 1;
      sessionCache.deleteByActorId(identity.actorId);
      const sessionToken = token();
      const tokenHash = hashToken(sessionToken);
      const sessionExpiresAt = addMilliseconds(loggedInAt, options.sessionTtlMs).toISOString();
      await options.store.createSession({
        tokenHash,
        actorId: identity.actorId,
        createdAt: loggedInAt.toISOString(),
        expiresAt: sessionExpiresAt,
      });
      const principal: ProductRequestIdentity = {
        actorId: identity.actorId,
        email: identity.email,
        displayName: identity.displayName,
        authMethod: "google",
      };
      sessionCache.set(tokenHash, principal, sessionExpiresAt, loggedInAt.getTime());
      return {
        identity: principal,
        returnTo: attempt.returnTo,
        sessionCookie: serializeCookie(SESSION_COOKIE, sessionToken, {
          maxAgeSeconds: Math.floor(options.sessionTtlMs / 1_000),
          secure: options.cookieSecure,
          sameSite: "Lax",
        }),
        clearStateCookie: expiredCookie(STATE_COOKIE, options.cookieSecure),
      };
    },

    async logout(cookieHeader) {
      const sessionToken = cookieValue(cookieHeader, SESSION_COOKIE);
      if (sessionToken !== undefined) {
        const tokenHash = hashToken(sessionToken);
        authMutationEpoch += 1;
        revocationEpochs.set(tokenHash, (revocationEpochs.get(tokenHash) ?? 0) + 1);
        if (revocationEpochs.size > 4_096) revocationEpochs.clear();
        sessionCache.delete(tokenHash);
        await options.store.revokeSession(tokenHash);
        sessionCache.delete(tokenHash);
      }
      return expiredCookie(SESSION_COOKIE, options.cookieSecure);
    },

    clearStateCookie() {
      return expiredCookie(STATE_COOKIE, options.cookieSecure);
    },
  };
}

export function registerGoogleAuthRoutes(app: FastifyInstance, auth: ProductAuthService): void {
  app.get("/api/auth/config", async (_request, reply) => reply
    .header("cache-control", "no-store")
    .send(auth.publicConfig()));

  app.get("/api/auth/me", async (request, reply) => {
    const identity = await auth.authenticate(request.headers.cookie);
    reply.header("cache-control", "no-store");
    return identity === undefined
      ? reply.code(401).send({ error: "authentication_required" })
      : reply.code(200).send({ user: identity });
  });

  app.get("/api/auth/google/start", async (request, reply) => {
    try {
      const query = object(request.query, "Google login query");
      const started = await auth.beginGoogleLogin(
        typeof query["returnTo"] === "string" ? query["returnTo"] : undefined,
      );
      return reply
        .header("cache-control", "no-store")
        .header("referrer-policy", "no-referrer")
        .header("set-cookie", started.stateCookie)
        .code(302)
        .header("location", started.authorizationUrl)
        .send();
    } catch (error) {
      request.log.warn({ err: error }, "Google login could not start");
      return reply.code(503).send({ error: "google_auth_unavailable" });
    }
  });

  app.get("/api/auth/google/callback", async (request, reply) => {
    try {
      const completed = await auth.completeGoogleLogin(request.query, request.headers.cookie);
      return reply
        .header("cache-control", "no-store")
        .header("referrer-policy", "no-referrer")
        .header("set-cookie", [completed.clearStateCookie, completed.sessionCookie])
        .code(302)
        .header("location", completed.returnTo)
        .send();
    } catch (error) {
      request.log.warn({ err: error }, "Google login failed");
      return reply
        .header("cache-control", "no-store")
        .header("set-cookie", auth.clearStateCookie())
        .code(302)
        .header("location", "/?authError=google_login_failed")
        .send();
    }
  });

  app.post("/api/auth/logout", async (request, reply) => reply
    .header("cache-control", "no-store")
    .header("set-cookie", await auth.logout(request.headers.cookie))
    .code(204)
    .send());
}
