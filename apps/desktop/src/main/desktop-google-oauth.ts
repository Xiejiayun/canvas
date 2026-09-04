import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { createServer } from "node:http";

import type { AuthenticatedGoogleAccount, DesktopGoogleAccount } from "./desktop-account-store.js";

const GOOGLE_AUTHORIZATION_ENDPOINT = "https://accounts.google.com/o/oauth2/v2/auth";
const GOOGLE_TOKEN_ENDPOINT = "https://oauth2.googleapis.com/token";
const GOOGLE_USERINFO_ENDPOINT = "https://openidconnect.googleapis.com/v1/userinfo";

interface GoogleOAuthServiceOptions {
  openExternal(url: string): Promise<void>;
  fetchImpl?: typeof fetch;
  authorizationEndpoint?: string;
  tokenEndpoint?: string;
  userInfoEndpoint?: string;
  timeoutMs?: number;
  now?: () => Date;
}

function base64Url(value: Buffer): string {
  return value.toString("base64url");
}

function sameSecret(left: string, right: string): boolean {
  const leftBytes = Buffer.from(left);
  const rightBytes = Buffer.from(right);
  return leftBytes.length === rightBytes.length && timingSafeEqual(leftBytes, rightBytes);
}

function record(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined;
}

function callbackPage(title: string, message: string): string {
  return `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>${title}</title><style>body{font:16px system-ui;display:grid;place-items:center;min-height:100vh;margin:0;background:#f7f8fa;color:#172033}main{max-width:32rem;padding:2rem;text-align:center}h1{font-size:1.5rem;margin:0 0 .75rem}p{line-height:1.5;margin:0;color:#536074}</style><main><h1>${title}</h1><p>${message}</p></main></html>`;
}

export function googleAuthorizationUrl(input: {
  endpoint?: string;
  clientId: string;
  redirectUri: string;
  state: string;
  codeChallenge: string;
}): string {
  const url = new URL(input.endpoint ?? GOOGLE_AUTHORIZATION_ENDPOINT);
  url.search = new URLSearchParams({
    client_id: input.clientId,
    redirect_uri: input.redirectUri,
    response_type: "code",
    scope: "openid email profile",
    state: input.state,
    code_challenge: input.codeChallenge,
    code_challenge_method: "S256",
    access_type: "offline",
    prompt: "consent select_account",
  }).toString();
  return url.toString();
}

export class DesktopGoogleOAuthService {
  readonly #openExternal: (url: string) => Promise<void>;
  readonly #fetch: typeof fetch;
  readonly #authorizationEndpoint: string;
  readonly #tokenEndpoint: string;
  readonly #userInfoEndpoint: string;
  readonly #timeoutMs: number;
  readonly #now: () => Date;
  #active = false;

  constructor(options: GoogleOAuthServiceOptions) {
    this.#openExternal = options.openExternal;
    this.#fetch = options.fetchImpl ?? fetch;
    this.#authorizationEndpoint = options.authorizationEndpoint ?? GOOGLE_AUTHORIZATION_ENDPOINT;
    this.#tokenEndpoint = options.tokenEndpoint ?? GOOGLE_TOKEN_ENDPOINT;
    this.#userInfoEndpoint = options.userInfoEndpoint ?? GOOGLE_USERINFO_ENDPOINT;
    this.#timeoutMs = options.timeoutMs ?? 180_000;
    this.#now = options.now ?? (() => new Date());
  }

  async signIn(clientId: string): Promise<AuthenticatedGoogleAccount> {
    if (this.#active) throw new Error("Google sign-in is already in progress.");
    this.#active = true;
    const state = base64Url(randomBytes(32));
    const verifier = base64Url(randomBytes(64));
    const challenge = base64Url(createHash("sha256").update(verifier).digest());
    const server = createServer();
    let listening = false;
    let callbackTimeout: NodeJS.Timeout | undefined;
    try {
      await new Promise<void>((resolve, reject) => {
        server.once("error", reject);
        server.listen(0, "127.0.0.1", () => resolve());
      });
      listening = true;
      const address = server.address();
      if (typeof address !== "object" || address === null) throw new Error("Google callback server did not bind.");
      const redirectUri = `http://127.0.0.1:${address.port}/oauth/callback`;
      const callback = new Promise<string>((resolve, reject) => {
        callbackTimeout = setTimeout(() => reject(new Error("Google sign-in timed out.")), this.#timeoutMs);
        server.on("request", (request, response) => {
          const url = new URL(request.url ?? "/", redirectUri);
          if (request.method !== "GET" || url.pathname !== "/oauth/callback") {
            response.writeHead(404).end("Not found");
            return;
          }
          const returnedState = url.searchParams.get("state") ?? "";
          const code = url.searchParams.get("code");
          const oauthError = url.searchParams.get("error");
          const validState = sameSecret(returnedState, state);
          const result = !validState
            ? { status: 400, title: "Sign-in could not be verified", message: "Return to Canvas and start Google sign-in again." }
            : oauthError === "access_denied"
              ? { status: 200, title: "Sign-in canceled", message: "No changes were made. You can close this window and return to Canvas." }
              : oauthError !== null
                ? { status: 400, title: "Sign-in could not be completed", message: "Return to Canvas to review the error and try again." }
                : code === null || code === ""
                  ? { status: 400, title: "Sign-in could not be completed", message: "Google returned no authorization code. Return to Canvas and try again." }
                  : { status: 200, title: "Authorization received", message: "Canvas is finishing sign-in. You can close this window." };
          response.writeHead(result.status, {
            "content-type": "text/html; charset=utf-8",
            "cache-control": "no-store",
            "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
            "referrer-policy": "no-referrer",
            "x-content-type-options": "nosniff",
          });
          response.end(callbackPage(result.title, result.message));
          if (callbackTimeout !== undefined) clearTimeout(callbackTimeout);
          if (!validState) reject(new Error("Google sign-in state did not match."));
          else if (oauthError === "access_denied") reject(new Error("Google sign-in was canceled."));
          else if (oauthError !== null) reject(new Error(`Google sign-in was not completed (${oauthError}).`));
          else if (code === null || code === "") reject(new Error("Google sign-in returned no authorization code."));
          else resolve(code);
        });
      });
      const [, authorization] = await Promise.all([
        this.#openExternal(googleAuthorizationUrl({ endpoint: this.#authorizationEndpoint, clientId, redirectUri, state, codeChallenge: challenge })),
        callback.then((code) => ({ code }), (error: unknown) => ({ error })),
      ]);
      if ("error" in authorization) throw authorization.error;
      const { code } = authorization;
      const tokenResponse = await this.#fetch(this.#tokenEndpoint, {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ client_id: clientId, code, code_verifier: verifier, grant_type: "authorization_code", redirect_uri: redirectUri }),
        signal: AbortSignal.timeout(30_000),
      });
      if (!tokenResponse.ok) throw new Error(`Google token exchange failed with HTTP ${tokenResponse.status}.`);
      const tokens = record(await tokenResponse.json());
      const accessToken = tokens?.["access_token"];
      const refreshToken = tokens?.["refresh_token"];
      const expiresIn = tokens?.["expires_in"];
      if (typeof accessToken !== "string" || accessToken === "") throw new Error("Google token exchange returned no access token.");
      if (!Number.isSafeInteger(expiresIn) || (expiresIn as number) < 60 || (expiresIn as number) > 86_400) {
        throw new Error("Google token exchange returned an invalid access-token lifetime.");
      }
      const userResponse = await this.#fetch(this.#userInfoEndpoint, {
        headers: { authorization: `Bearer ${accessToken}` },
        signal: AbortSignal.timeout(30_000),
      });
      if (!userResponse.ok) throw new Error(`Google profile request failed with HTTP ${userResponse.status}.`);
      const profile = record(await userResponse.json());
      if (
        profile === undefined
        || typeof profile["sub"] !== "string"
        || typeof profile["email"] !== "string"
        || profile["email_verified"] !== true
      ) throw new Error("Google account did not provide a verified identity.");
      const account: DesktopGoogleAccount = {
        actorId: `google:${profile["sub"]}`,
        subject: profile["sub"],
        email: profile["email"].toLowerCase(),
        displayName: typeof profile["name"] === "string" && profile["name"].trim() !== "" ? profile["name"].trim() : profile["email"],
        ...(typeof profile["picture"] === "string" ? { pictureUrl: profile["picture"] } : {}),
        authMethod: "google",
      };
      return {
        account,
        accessToken,
        accessTokenExpiresAt: new Date(this.#now().getTime() + (expiresIn as number) * 1_000).toISOString(),
        ...(typeof refreshToken === "string" && refreshToken !== "" ? { refreshToken } : {}),
      };
    } finally {
      this.#active = false;
      if (callbackTimeout !== undefined) clearTimeout(callbackTimeout);
      if (listening) await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  }

  async refreshAccessToken(clientId: string, refreshToken: string): Promise<{ accessToken: string; accessTokenExpiresAt: string }> {
    if (clientId.trim() === "" || refreshToken.trim() === "") throw new Error("Google refresh credentials are unavailable.");
    const response = await this.#fetch(this.#tokenEndpoint, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ client_id: clientId, refresh_token: refreshToken, grant_type: "refresh_token" }),
      signal: AbortSignal.timeout(30_000),
    });
    if (!response.ok) throw new Error(`Google token refresh failed with HTTP ${response.status}.`);
    const tokens = record(await response.json());
    const accessToken = tokens?.["access_token"];
    const expiresIn = tokens?.["expires_in"];
    if (typeof accessToken !== "string" || accessToken === "" || !Number.isSafeInteger(expiresIn) || (expiresIn as number) < 60 || (expiresIn as number) > 86_400) {
      throw new Error("Google token refresh returned invalid credentials.");
    }
    return {
      accessToken,
      accessTokenExpiresAt: new Date(this.#now().getTime() + (expiresIn as number) * 1_000).toISOString(),
    };
  }
}
