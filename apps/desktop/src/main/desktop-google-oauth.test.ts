import assert from "node:assert/strict";
import { describe, expect, it } from "vitest";

import { DesktopGoogleOAuthService } from "./desktop-google-oauth";

describe("DesktopGoogleOAuthService", () => {
  it("completes system-browser loopback PKCE without a client secret", async () => {
    let tokenBody = "";
    const service = new DesktopGoogleOAuthService({
      authorizationEndpoint: "https://accounts.example.test/authorize",
      tokenEndpoint: "https://accounts.example.test/token",
      userInfoEndpoint: "https://accounts.example.test/userinfo",
      openExternal: async (rawUrl) => {
        const authorization = new URL(rawUrl);
        expect(authorization.searchParams.get("code_challenge_method")).toBe("S256");
        expect(authorization.searchParams.get("code_challenge")).toBeTruthy();
        expect(authorization.searchParams.has("client_secret")).toBe(false);
        const redirect = new URL(authorization.searchParams.get("redirect_uri")!);
        redirect.searchParams.set("code", "google-code");
        redirect.searchParams.set("state", authorization.searchParams.get("state")!);
        await fetch(redirect);
      },
      fetchImpl: (async (input, init) => {
        if (String(input).endsWith("/token")) {
          tokenBody = String(init?.body);
          return new Response(JSON.stringify({ access_token: "access-token", refresh_token: "refresh-token" }), { status: 200 });
        }
        assert.equal(new Headers(init?.headers).get("authorization"), "Bearer access-token");
        return new Response(JSON.stringify({ sub: "subject-1", email: "Owner@Example.com", email_verified: true, name: "Canvas Owner" }), { status: 200 });
      }) as typeof fetch,
      timeoutMs: 5_000,
    });

    const result = await service.signIn("desktop-client.apps.googleusercontent.com");

    const fields = new URLSearchParams(tokenBody);
    expect(fields.get("client_id")).toBe("desktop-client.apps.googleusercontent.com");
    expect(fields.get("code_verifier")).toBeTruthy();
    expect(fields.has("client_secret")).toBe(false);
    expect(result).toMatchObject({
      account: { actorId: "google:subject-1", email: "owner@example.com", displayName: "Canvas Owner" },
      refreshToken: "refresh-token",
    });
  });
});
