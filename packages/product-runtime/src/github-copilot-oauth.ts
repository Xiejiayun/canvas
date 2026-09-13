import { createHash, randomBytes } from "node:crypto";
import { readFile } from "node:fs/promises";
import type { GitHubCopilotOAuthAttemptStorePort } from "@societas/persistence-postgres";
import type { GitHubCopilotConfig } from "./config.js";
import type { GitHubCopilotConnectionService, GitHubCopilotCredential } from "./github-copilot-connection.js";

const STATE_COOKIE = "canvas_copilot_state";
const CALLBACK_PATH = "/api/auth/github-copilot";
const ATTEMPT_TTL_MS = 600_000;

export interface GitHubCopilotIntegration {
  oauth: Pick<GitHubCopilotOAuthService, "start" | "complete" | "clearStateCookie">;
  connections: Pick<GitHubCopilotConnectionService, "status" | "listModels" | "test" | "save" | "disconnect" | "deactivate">;
}

export class GitHubCopilotOAuthError extends Error {
  constructor(readonly code: "access_denied" | "invalid_state" | "authorization_failed") {
    super(`GitHub Copilot authorization failed (${code}).`);
  }
}

function hash(value: string): string { return createHash("sha256").update(value).digest("hex"); }

function credentialString(value: unknown): string {
  if (typeof value !== "string" || value.trim() === "" || value.length > 16_384) throw new GitHubCopilotOAuthError("authorization_failed");
  return value;
}

function expiry(value: unknown, now: Date): string | undefined {
  if (value === undefined) return undefined;
  if (!Number.isSafeInteger(value) || (value as number) <= 0 || (value as number) > 366 * 86_400) throw new GitHubCopilotOAuthError("authorization_failed");
  return new Date(now.getTime() + (value as number) * 1_000).toISOString();
}

export class GitHubCopilotOAuthClient {
  constructor(
    readonly config: Pick<GitHubCopilotConfig, "clientId" | "redirectUri"> & { clientSecret: string },
    private readonly fetchImpl: typeof fetch = fetch,
    private readonly now: () => Date = () => new Date(),
  ) {}

  static async create(config: GitHubCopilotConfig): Promise<GitHubCopilotOAuthClient> {
    const clientSecret = config.clientSecret ?? (config.clientSecretFile === undefined ? "" : (await readFile(config.clientSecretFile, "utf8")).trim());
    if (!clientSecret || clientSecret.length > 8_192) throw new Error("GitHub Copilot client secret is missing or invalid.");
    return new GitHubCopilotOAuthClient({ clientId: config.clientId, redirectUri: config.redirectUri, clientSecret });
  }

  async #json(url: string, init: RequestInit): Promise<Record<string, unknown>> {
    try {
      const response = await this.fetchImpl(url, { ...init, redirect: "error", signal: AbortSignal.timeout(15_000) });
      if (!response.ok) throw new GitHubCopilotOAuthError("authorization_failed");
      const text = await response.text();
      if (text.length > 65_536) throw new GitHubCopilotOAuthError("authorization_failed");
      const result: unknown = JSON.parse(text);
      if (typeof result !== "object" || result === null || Array.isArray(result) || "error" in result) throw new GitHubCopilotOAuthError("authorization_failed");
      return result as Record<string, unknown>;
    } catch { throw new GitHubCopilotOAuthError("authorization_failed"); }
  }

  async #token(parameters: Record<string, string>): Promise<GitHubCopilotCredential> {
    const result = await this.#json("https://github.com/login/oauth/access_token", {
      method: "POST",
      headers: { accept: "application/json", "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ client_id: this.config.clientId, client_secret: this.config.clientSecret, ...parameters }).toString(),
    });
    if (typeof result["token_type"] !== "string" || result["token_type"].toLowerCase() !== "bearer") throw new GitHubCopilotOAuthError("authorization_failed");
    const expiresAt = expiry(result["expires_in"], this.now());
    const refreshToken = result["refresh_token"] === undefined ? undefined : credentialString(result["refresh_token"]);
    const refreshTokenExpiresAt = expiry(result["refresh_token_expires_in"], this.now());
    return {
      accessToken: credentialString(result["access_token"]),
      ...(expiresAt === undefined ? {} : { expiresAt }),
      ...(refreshToken === undefined ? {} : { refreshToken }),
      ...(refreshTokenExpiresAt === undefined ? {} : { refreshTokenExpiresAt }),
    };
  }

  async exchangeCode(code: string, codeVerifier: string): Promise<{ githubUser: { id: string; login: string }; credential: GitHubCopilotCredential }> {
    const credential = await this.#token({ code, code_verifier: codeVerifier, redirect_uri: this.config.redirectUri });
    const user = await this.#json("https://api.github.com/user", {
      headers: { accept: "application/vnd.github+json", authorization: `Bearer ${credential.accessToken}`, "x-github-api-version": "2022-11-28" },
    });
    if (!Number.isSafeInteger(user["id"]) || (user["id"] as number) < 1 || typeof user["login"] !== "string" || !/^[A-Za-z0-9_-]{1,100}$/u.test(user["login"])) {
      throw new GitHubCopilotOAuthError("authorization_failed");
    }
    return { githubUser: { id: String(user["id"]), login: user["login"] }, credential };
  }

  async refreshCredential(credential: GitHubCopilotCredential): Promise<GitHubCopilotCredential> {
    if (!credential.refreshToken) throw new GitHubCopilotOAuthError("authorization_failed");
    const refreshed = await this.#token({ grant_type: "refresh_token", refresh_token: credential.refreshToken });
    return {
      ...refreshed,
      refreshToken: refreshed.refreshToken ?? credential.refreshToken,
      ...(refreshed.refreshTokenExpiresAt === undefined && credential.refreshTokenExpiresAt !== undefined
        ? { refreshTokenExpiresAt: credential.refreshTokenExpiresAt } : {}),
    };
  }
}

export class GitHubCopilotOAuthService {
  constructor(
    private readonly attempts: GitHubCopilotOAuthAttemptStorePort,
    private readonly connections: Pick<GitHubCopilotConnectionService, "status" | "connect">,
    private readonly client: GitHubCopilotOAuthClient,
    private readonly tenantId: string,
    private readonly now: () => Date = () => new Date(),
  ) {}

  #cookie(value: string, maxAge: number): string {
    return `${STATE_COOKIE}=${value}; Path=${CALLBACK_PATH}; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${this.client.config.redirectUri.startsWith("https:") ? "; Secure" : ""}`;
  }

  clearStateCookie(): string { return this.#cookie("", 0); }

  async start(actorId: string): Promise<{ authorizationUrl: string; stateCookie: string }> {
    const state = randomBytes(32).toString("base64url");
    const browserToken = randomBytes(32).toString("base64url");
    const codeVerifier = randomBytes(32).toString("base64url");
    const connection = await this.connections.status(actorId);
    await this.attempts.createAttempt({
      tenantId: this.tenantId, actorId, stateHash: hash(state), browserTokenHash: hash(browserToken), codeVerifier,
      expectedVersion: connection.version, expiresAt: new Date(this.now().getTime() + ATTEMPT_TTL_MS).toISOString(),
    });
    const url = new URL("https://github.com/login/oauth/authorize");
    url.search = new URLSearchParams({
      client_id: this.client.config.clientId, redirect_uri: this.client.config.redirectUri, scope: "read:user",
      state, code_challenge: createHash("sha256").update(codeVerifier).digest("base64url"), code_challenge_method: "S256",
    }).toString();
    return { authorizationUrl: url.toString(), stateCookie: this.#cookie(browserToken, ATTEMPT_TTL_MS / 1_000) };
  }

  async complete(actorId: string, rawQuery: unknown, cookieHeader: string | undefined): Promise<void> {
    const query = typeof rawQuery === "object" && rawQuery !== null && !Array.isArray(rawQuery) ? rawQuery as Record<string, unknown> : {};
    const state = query["state"];
    const browserToken = cookieHeader?.split(";").map((part) => part.trim()).find((part) => part.startsWith(`${STATE_COOKIE}=`))?.slice(STATE_COOKIE.length + 1);
    if (typeof state !== "string" || !/^[A-Za-z0-9_-]{43}$/u.test(state) || browserToken === undefined || !/^[A-Za-z0-9_-]{43}$/u.test(browserToken)) throw new GitHubCopilotOAuthError("invalid_state");
    const attempt = await this.attempts.consumeAttempt(this.tenantId, hash(state), hash(browserToken), actorId, this.now().toISOString());
    if (attempt === undefined) throw new GitHubCopilotOAuthError("invalid_state");
    if (query["error"] !== undefined) throw new GitHubCopilotOAuthError(query["error"] === "access_denied" ? "access_denied" : "authorization_failed");
    const code = query["code"];
    if (typeof code !== "string" || code.length === 0 || code.length > 2_048) throw new GitHubCopilotOAuthError("authorization_failed");
    const connected = await this.client.exchangeCode(code, attempt.codeVerifier);
    await this.connections.connect(actorId, connected, attempt.expectedVersion, attempt.expectedAuthorizationId);
  }
}
