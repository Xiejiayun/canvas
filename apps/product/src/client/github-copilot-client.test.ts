import { describe, expect, it, vi } from "vitest";

import { createGitHubCopilotClient, createGitHubCopilotRefresh, preserveGitHubCopilotSettingsIntent, readGitHubCopilotCallback, startGitHubCopilotAuthorization, type GitHubCopilotApi, type GitHubCopilotState } from "./github-copilot-client";

const CONNECTED: GitHubCopilotState = {
  enabled: true,
  connection: { version: 2, authorized: true, selected: true, githubUser: { id: "123", login: "canvas-user" }, model: "model-1", timeoutMs: 180_000 },
};

describe("GitHub Copilot browser client", () => {
  it("uses account-scoped requests without sending model credentials from the browser", async () => {
    const requests: Array<{ path: string; init?: RequestInit }> = [];
    const api = createGitHubCopilotClient((async (path, init) => {
      requests.push({ path: String(path), init });
      if (init?.method === "DELETE" || String(path).endsWith("/deactivate")) return new Response(null, { status: 204 });
      if (String(path).endsWith("/models")) return Response.json({ models: [{ id: "model-1", name: "Model One" }] });
      if (String(path).endsWith("/test")) return Response.json({ ok: true, models: ["model-1"], message: "Verified" });
      return Response.json(CONNECTED);
    }) as typeof fetch);

    expect(await api.getConnection()).toEqual(CONNECTED);
    expect(await api.getModels()).toEqual([{ id: "model-1", name: "Model One" }]);
    const draft = { model: "model-1", timeoutMs: 180_000 };
    expect(await api.testConnection(draft)).toEqual({ ok: true, models: ["model-1"], message: "Verified" });
    expect(await api.saveConnection(1, draft)).toEqual(CONNECTED);
    await api.disconnect(2);
    await api.deactivate();

    expect(requests.map(({ path, init }) => [path, init?.method, init?.body === undefined ? undefined : JSON.parse(String(init.body))])).toEqual([
      ["/api/account/github-copilot", "GET", undefined],
      ["/api/account/github-copilot/models", "GET", undefined],
      ["/api/account/github-copilot/test", "POST", { connection: draft }],
      ["/api/account/github-copilot", "PUT", { expectedVersion: 1, connection: draft }],
      ["/api/account/github-copilot", "DELETE", { expectedVersion: 2 }],
      ["/api/account/github-copilot/deactivate", "POST", {}],
    ]);
    expect(requests.every(({ init }) => init?.credentials === "same-origin" && init.cache === "no-store")).toBe(true);
    expect(JSON.stringify(requests)).not.toMatch(/apiKey|clientSecret|accessToken|githubToken/u);
  });

  it("starts authorization with a same-origin POST and accepts only the GitHub OAuth address", async () => {
    let request: { path: string; init?: RequestInit } | undefined;
    const authorizationUrl = "https://github.com/login/oauth/authorize?client_id=public-client&state=opaque-state";
    const api = createGitHubCopilotClient((async (path, init) => {
      request = { path: String(path), init };
      return Response.json({ authorizationUrl });
    }) as typeof fetch);
    expect(await api.startAuthorization()).toBe(authorizationUrl);
    expect(request).toMatchObject({ path: "/api/auth/github-copilot/start", init: { method: "POST", body: "{}", credentials: "same-origin", headers: { "content-type": "application/json" } } });

    for (const invalid of ["http://github.com/login/oauth/authorize", "https://github.com.attacker.invalid/login/oauth/authorize", "https://github.com/settings/profile", "https://user:password@github.com/login/oauth/authorize", "javascript:alert(1)"]) {
      const invalidApi = createGitHubCopilotClient((async () => Response.json({ authorizationUrl: invalid })) as typeof fetch);
      await expect(invalidApi.startAuthorization()).rejects.toThrow("invalid GitHub authorization address");
    }
  });

  it("surfaces actionable server errors and handles responses without JSON", async () => {
    const conflict = createGitHubCopilotClient((async () => Response.json({ error: { message: "The connection changed. Reload and try again." } }, { status: 409 })) as typeof fetch);
    await expect(conflict.saveConnection(1, { model: "model-1", timeoutMs: 180_000 })).rejects.toThrow("The connection changed");
    const unavailable = createGitHubCopilotClient((async () => new Response("Unavailable", { status: 503 })) as typeof fetch);
    await expect(unavailable.getConnection()).rejects.toThrow("GitHub Copilot request failed (503).");
  });
});

describe("GitHub Copilot callback navigation", () => {
  it("consumes the result while preserving unrelated navigation parameters and fragments", () => {
    const { callback, cleanUrl } = readGitHubCopilotCallback(new URL("https://canvas.example.com/?copilot=connected&view=workflow&project=123#workspace"));
    expect(callback).toEqual({ connected: true });
    expect(cleanUrl.href).toBe("https://canvas.example.com/?view=workflow&project=123#workspace");
  });

  it("shows safe error messages and removes both callback parameters", () => {
    const { callback, cleanUrl } = readGitHubCopilotCallback(new URL("https://canvas.example.com/?copilot=connected&copilotError=untrusted-message"));
    expect(callback).toEqual({ error: "GitHub authorization failed. Please connect again." });
    expect(cleanUrl.search).toBe("");
    expect(readGitHubCopilotCallback(new URL("https://canvas.example.com/?copilotError=access_denied")).callback).toEqual({ error: "GitHub authorization was cancelled. You can connect again when ready." });
    expect(readGitHubCopilotCallback(new URL("https://canvas.example.com/")).callback).toBeUndefined();
  });

  it("opens requested settings without claiming authorization and preserves that intent through Google login", () => {
    const values = new Map<string, string>();
    const storage = { getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => { values.set(key, value); }, removeItem: (key: string) => { values.delete(key); } };
    const requested = readGitHubCopilotCallback(new URL("https://canvas.example.com/?copilotSettings=1&view=canvas"), storage, 1_000);
    expect(requested.callback).toEqual({ settings: true });
    expect(requested.cleanUrl.search).toBe("?view=canvas");
    preserveGitHubCopilotSettingsIntent(storage, true, 1_000);
    expect(readGitHubCopilotCallback(new URL("https://canvas.example.com/"), storage, 2_000).callback).toEqual({ settings: true });
    expect(readGitHubCopilotCallback(new URL("https://canvas.example.com/"), storage, 2_000_000).callback).toBeUndefined();
    preserveGitHubCopilotSettingsIntent(storage, false);
    expect(readGitHubCopilotCallback(new URL("https://canvas.example.com/"), storage, 2_000).callback).toBeUndefined();
    expect(values.size).toBe(0);
  });
});

describe("GitHub Copilot desktop connection lifecycle", () => {
  const api = (): GitHubCopilotApi => ({
    getConnection: vi.fn(async () => CONNECTED),
    getModels: vi.fn(async () => [{ id: "model-1", name: "Model One" }]),
    startAuthorization: vi.fn(async () => undefined),
    testConnection: vi.fn(async () => ({ ok: true as const, models: ["model-1"], message: "Verified" })),
    saveConnection: vi.fn(async () => CONNECTED),
    disconnect: vi.fn(async () => undefined),
    deactivate: vi.fn(async () => undefined),
  });

  it("lets the desktop bridge open the system browser without navigating the renderer", async () => {
    const bridge = api();
    const navigate = vi.fn();
    expect(await startGitHubCopilotAuthorization(bridge, navigate)).toBe("external");
    expect(bridge.startAuthorization).toHaveBeenCalledOnce();
    expect(navigate).not.toHaveBeenCalled();
    vi.mocked(bridge.startAuthorization).mockResolvedValue("https://github.com/login/oauth/authorize?state=public-state");
    expect(await startGitHubCopilotAuthorization(bridge, navigate)).toBe("redirected");
    expect(navigate).toHaveBeenCalledWith("https://github.com/login/oauth/authorize?state=public-state");
    navigate.mockClear();
    expect(await startGitHubCopilotAuthorization(bridge, navigate, () => false)).toBe("stale");
    expect(navigate).not.toHaveBeenCalled();
  });

  it("refreshes the newly authorized account and models while throttling focus events", async () => {
    const bridge = api();
    vi.mocked(bridge.getConnection).mockResolvedValueOnce({ enabled: true, connection: { ...CONNECTED.connection, version: 0, authorized: false, selected: false } });
    const onConnection = vi.fn();
    const onModels = vi.fn();
    let now = 0;
    const refresh = createGitHubCopilotRefresh(bridge, { onConnection, onModels }, () => now);
    await refresh.refresh();
    expect(bridge.getModels).not.toHaveBeenCalled();
    now = 1_000;
    expect(await refresh.refreshOnFocus()).toBe(false);
    expect(bridge.getConnection).toHaveBeenCalledOnce();
    now = 5_000;
    expect(await refresh.refreshOnFocus()).toBe(true);
    expect(onConnection).toHaveBeenLastCalledWith(CONNECTED);
    expect(onModels).toHaveBeenLastCalledWith([{ id: "model-1", name: "Model One" }], CONNECTED);
    expect(bridge.getModels).toHaveBeenCalledOnce();
    refresh.dispose();
    now = 10_000;
    expect(await refresh.refreshOnFocus()).toBe(false);
    expect(bridge.getConnection).toHaveBeenCalledTimes(2);
  });

  it("ignores pending results from a previous account and coalesces concurrent refreshes", async () => {
    const bridge = api();
    let resolveConnection!: (value: GitHubCopilotState) => void;
    vi.mocked(bridge.getConnection).mockImplementationOnce(() => new Promise((resolve) => { resolveConnection = resolve; }));
    const onConnection = vi.fn();
    const onModels = vi.fn();
    const previous = createGitHubCopilotRefresh(bridge, { onConnection, onModels });
    const pending = previous.refresh();
    expect(await previous.refresh()).toBe(false);
    previous.dispose();
    resolveConnection(CONNECTED);
    expect(await pending).toBe(false);
    expect(onConnection).not.toHaveBeenCalled();
    expect(onModels).not.toHaveBeenCalled();
    expect(bridge.getModels).not.toHaveBeenCalled();
    const current = createGitHubCopilotRefresh(bridge, { onConnection, onModels });
    await current.refresh();
    expect(onConnection).toHaveBeenCalledOnce();
    current.dispose();
  });
});
