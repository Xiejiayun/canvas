import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const { chromium } = createRequire(new URL("../../../browser-runner/package.json", import.meta.url))("playwright");

const fixture = `import React, { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { AuthGate, resetAuthConfigCache } from '/src/client/auth-client.tsx';
import { WorkspaceAccessGate } from '/src/client/WorkspaceAccessGate.tsx';

window.requests = [];
window.accessRenderRefs = [];
window.authState = { authenticated: true, actorId: 'actor-1' };
window.accessRole = 'editor';

const originalFetch = window.fetch.bind(window);
window.fetch = async (input, init) => {
  const url = typeof input === 'string' ? input : input instanceof URL ? input.pathname : input.url;
  if (url === '/api/auth/config') {
    window.requests.push('config');
    return new Response(JSON.stringify({ googleEnabled: true, developmentAuth: false, accessRestricted: false }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  }
  if (url === '/api/auth/me') {
    window.requests.push('me');
    if (!window.authState.authenticated) {
      return new Response(JSON.stringify({ error: 'unauthorized' }), { status: 401, headers: { 'content-type': 'application/json' } });
    }
    return new Response(JSON.stringify({
      user: { actorId: window.authState.actorId, email: 'user@example.com', displayName: 'User One', authMethod: 'google' },
    }), { status: 200, headers: { 'content-type': 'application/json' } });
  }
  if (url === '/api/auth/logout') {
    window.requests.push('logout');
    window.authState.authenticated = false;
    return new Response(null, { status: 204 });
  }
  if (url === '/api/workspace-access') {
    window.requests.push('workspace-access');
    const role = window.accessRole;
    return new Response(JSON.stringify({
      projectId: 'project-1',
      membership: {
        projectId: 'project-1',
        actor: { actorId: window.authState.actorId, email: 'user@example.com', displayName: 'User One' },
        role,
        capabilities: {
          read: true,
          edit: role === 'owner' || role === 'editor',
          comment: role !== 'viewer',
          manageMembers: role === 'owner',
        },
      },
      accessRequests: [],
    }), { status: 200, headers: { 'content-type': 'application/json' } });
  }
  return originalFetch(input, init);
};

window.resetAuthCache = resetAuthConfigCache;

function Child({ access, onSignOut }) {
  window.accessRenderRefs.push(access);
  return React.createElement('div', { id: 'admitted' },
    React.createElement('span', { id: 'role' }, access.role),
    React.createElement('button', { id: 'sign-out', onClick: () => void onSignOut() }, 'Sign out'),
  );
}

function Harness() {
  const [mounted, setMounted] = useState(true);
  window.setMounted = setMounted;
  if (!mounted) return null;
  return React.createElement(AuthGate, null, (user, signOut) =>
    React.createElement(WorkspaceAccessGate, { user, onSignOut: signOut }, (access) =>
      React.createElement(Child, { access, onSignOut: signOut })
    )
  );
}

createRoot(document.getElementById('root')).render(React.createElement(Harness));
`;

describe("AuthGate and WorkspaceAccessGate network storm prevention", () => {
  const root = fileURLToPath(new URL("../..", import.meta.url));
  const cacheRoot = resolve(root, "node_modules/.cache/auth-access-gate-tests");
  let cacheDir: string;
  let vite: Awaited<ReturnType<typeof createServer>>;
  let browser: Awaited<ReturnType<typeof chromium.launch>>;
  let url: string;

  beforeAll(async () => {
    mkdirSync(cacheRoot, { recursive: true });
    cacheDir = mkdtempSync(resolve(cacheRoot, "vite-"));
    vite = await createServer({
      root, cacheDir, configFile: false, appType: "custom", logLevel: "error", esbuild: { jsx: "automatic" },
      plugins: [{
        name: "auth-access-gate-test",
        resolveId(id) { if (id === "virtual:auth-access-gate-test") return "\0auth-access-gate-test"; },
        load(id) { if (id === "\0auth-access-gate-test") return fixture; },
        configureServer(server) {
          server.middlewares.use(async (request, response, next) => {
            if (request.url !== "/test") return next();
            response.setHeader("content-type", "text/html");
            response.end(await server.transformIndexHtml("/test", '<!doctype html><html><head><title>AuthGate test</title></head><body><div id="root"></div><script type="module" src="/@id/virtual:auth-access-gate-test"></script></body></html>'));
          });
        },
      }],
      server: { host: "127.0.0.1", port: 0, hmr: false, watch: null },
    });
    await vite.listen();
    const address = vite.httpServer!.address();
    if (!address || typeof address === "string") throw new Error("Test server has no port.");
    url = `http://127.0.0.1:${address.port}/test`;
    const executablePath = process.env["BROWSER_EXECUTABLE_PATH"] || undefined;
    browser = await chromium.launch({ headless: true, ...(executablePath ? { executablePath } : {}) });
  }, 60_000);

  afterAll(async () => {
    await browser?.close();
    await vite?.close();
    if (cacheDir !== undefined) {
      if (dirname(cacheDir) !== cacheRoot) throw new Error("Vite test cache escaped cleanup directory.");
      rmSync(cacheDir, { recursive: true, force: true });
    }
  }, 30_000);

  it("caches /api/auth/config, dedupes focus+pageshow+visibility storms, and keeps WorkspaceAccess object identity stable", async () => {
    const page = await browser.newPage();
    try {
      const errors: string[] = [];
      page.on("pageerror", (error: Error) => errors.push(error.message));
      page.on("console", (msg: { type(): string; text(): string }) => { if (msg.type() === "error") errors.push(msg.text()); });
      await page.goto(url);
      await page.locator("#admitted").waitFor({ timeout: 20_000 }).catch((error: unknown) => {
        throw new Error(`${String(error)}\nPage errors: ${errors.join("\n")}`);
      });
      expect(await page.evaluate(() => (window as unknown as { requests: string[] }).requests)).toEqual(["config", "me", "workspace-access"]);

      // Burst of simultaneous focus + pageshow + visibilitychange within cooldown fires ZERO additional /api/auth/config or /api/auth/me calls.
      await page.evaluate(() => {
        window.dispatchEvent(new Event("focus"));
        window.dispatchEvent(new Event("pageshow"));
        document.dispatchEvent(new Event("visibilitychange"));
      });
      await page.waitForTimeout(100);
      const afterBurst = await page.evaluate(() => (window as unknown as { requests: string[] }).requests) as string[];
      expect(afterBurst.filter((item: string) => item === "config")).toHaveLength(1);
      expect(afterBurst.filter((item: string) => item === "me")).toHaveLength(1);
      // visibilitychange refreshed workspace-access once, and since payload was identical, Child did NOT receive a new object reference!
      expect(afterBurst.filter((item: string) => item === "workspace-access")).toHaveLength(2);
      const sameRefCount = await page.evaluate(() => {
        const refs = (window as unknown as { accessRenderRefs: object[] }).accessRenderRefs;
        return new Set(refs).size;
      });
      expect(sameRefCount).toBe(1);

      // After cooldown expires (> 1.5s), a focus+pageshow+visibility burst triggers at most ONE /api/auth/me and ZERO /api/auth/config.
      await page.waitForTimeout(1_600);
      await page.evaluate(() => {
        window.dispatchEvent(new Event("focus"));
        window.dispatchEvent(new Event("pageshow"));
        document.dispatchEvent(new Event("visibilitychange"));
      });
      await page.waitForTimeout(100);
      const afterCooldown = await page.evaluate(() => (window as unknown as { requests: string[] }).requests) as string[];
      expect(afterCooldown.filter((item: string) => item === "config")).toHaveLength(1);
      expect(afterCooldown.filter((item: string) => item === "me")).toHaveLength(2);

      // Explicit sign-out bypasses cooldown and reuses cached /api/auth/config.
      await page.locator("#sign-out").click();
      await page.getByText("Continue with Google").waitFor({ timeout: 10_000 });
      const afterSignOut = await page.evaluate(() => (window as unknown as { requests: string[] }).requests) as string[];
      expect(afterSignOut.filter((item: string) => item === "config")).toHaveLength(1);
      expect(afterSignOut.filter((item: string) => item === "logout")).toHaveLength(1);
    } finally {
      await page.close();
    }
  }, 60_000);
});
