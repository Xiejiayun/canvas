import assert from "node:assert/strict";
import { describe, expect, it } from "vitest";

import { DesktopGoogleOAuthService } from "./desktop-google-oauth";

describe("DesktopGoogleOAuthService", () => {
  it("completes system-browser loopback PKCE without a client secret", async () => {
    let tokenBody = "";
    let callbackBody = "";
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
        callbackBody = await (await fetch(redirect)).text();
      },
      fetchImpl: (async (input, init) => {
        if (String(input).endsWith("/token")) {
          tokenBody = String(init?.body);
          return new Response(JSON.stringify({ access_token: "access-token", refresh_token: "refresh-token", expires_in: 3600 }), { status: 200 });
        }
        assert.equal(new Headers(init?.headers).get("authorization"), "Bearer access-token");
        return new Response(JSON.stringify({ sub: "subject-1", email: "Owner@Example.com", email_verified: true, name: "Canvas Owner" }), { status: 200 });
      }) as typeof fetch,
      timeoutMs: 5_000,
      now: () => new Date("2026-09-04T00:00:00.000Z"),
    });

    const result = await service.signIn("desktop-client.apps.googleusercontent.com");

    const fields = new URLSearchParams(tokenBody);
    expect(fields.get("client_id")).toBe("desktop-client.apps.googleusercontent.com");
    expect(fields.get("code_verifier")).toBeTruthy();
    expect(fields.has("client_secret")).toBe(false);
    expect(callbackBody).toContain("Authorization received");
    expect(result).toMatchObject({
      account: { actorId: "google:subject-1", email: "owner@example.com", displayName: "Canvas Owner" },
      accessToken: "access-token",
      accessTokenExpiresAt: "2026-09-04T01:00:00.000Z",
      refreshToken: "refresh-token",
    });
  });

  it.each([
    { callback: "cancel", expectedPage: "Sign-in canceled", expectedError: /was canceled/u, expectedStatus: 200 },
    { callback: "invalid-state", expectedPage: "Sign-in could not be verified", expectedError: /state did not match/u, expectedStatus: 400 },
  ])("shows a specific browser result for $callback", async ({ callback, expectedPage, expectedError, expectedStatus }) => {
    let callbackBody = "";
    let callbackStatus = 0;
    let callbackPolicy = "";
    const service = new DesktopGoogleOAuthService({
      authorizationEndpoint: "https://accounts.example.test/authorize",
      openExternal: async (rawUrl) => {
        const authorization = new URL(rawUrl);
        const redirect = new URL(authorization.searchParams.get("redirect_uri")!);
        redirect.searchParams.set("state", callback === "invalid-state" ? "unexpected-state" : authorization.searchParams.get("state")!);
        if (callback === "cancel") redirect.searchParams.set("error", "access_denied");
        else redirect.searchParams.set("code", "unused-code");
        const response = await fetch(redirect);
        callbackStatus = response.status;
        callbackPolicy = response.headers.get("content-security-policy") ?? "";
        callbackBody = await response.text();
      },
      timeoutMs: 5_000,
    });

    await expect(service.signIn("desktop-client.apps.googleusercontent.com")).rejects.toThrow(expectedError);
    expect(callbackStatus).toBe(expectedStatus);
    expect(callbackPolicy).toContain("frame-ancestors 'none'");
    expect(callbackBody).toContain(expectedPage);
  });
});
