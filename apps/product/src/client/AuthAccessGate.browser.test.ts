import { createRequire } from "node:module";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { type ViteDevServer } from "vite";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { BROWSER_TEST_MOUNT_TIMEOUT_MS, createIsolatedBrowserViteCache, startWarmBrowserViteServer } from "../test/browser-vite-harness";

const { chromium } = createRequire(new URL("../../../browser-runner/package.json", import.meta.url))("playwright");

const fixture = `import React, { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { AuthGate, resetAuthConfigCache } from '/src/client/auth-client.tsx';
import { WorkspaceAccessGate } from '/src/client/WorkspaceAccessGate.tsx';
import { SessionDraftReporter } from '/src/client/use-workspace-draft-guard.ts';

window.requests = [];
window.accessRenderRefs = [];
window.authState = { authenticated: true, actorId: 'actor-1' };
window.accessRole = 'editor';

const originalFetch = window.fetch.bind(window);
window.fetch = async (input, init) => {
  const url = typeof input === 'string' ? input : input instanceof URL ? input.pathname : input.url;
  if (url === '/api/auth/config') {
    window.requests.push('config');
    if (window.authFault === 'config') throw new TypeError('Failed to fetch');
    return new Response(JSON.stringify({ googleEnabled: true, developmentAuth: false, accessRestricted: false }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  }
  if (url === '/api/auth/me') {
    window.requests.push('me');
    if (window.pendingSession) await window.pendingSession;
    if (window.authFault === 'me') return new Response('<h1>Unavailable</h1>', { status: 503 });
    if (window.sessionReply) {
      const { body, status } = window.sessionReply;
      delete window.sessionReply;
      return new Response(body, { status });
    }
    if (window.authState.offline) throw new TypeError("Network unavailable");
    if (window.authState.unavailable) return new Response("Unavailable", { status: 503 });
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
    if (window.pendingAccess) await window.pendingAccess;
    if (window.failAccess) return new Response("Unavailable", { status: 503 });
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
  const reportHome = React.useContext(SessionDraftReporter).home;
  const [draft, setDraft] = useState('');
  React.useLayoutEffect(() => { reportHome(!!draft); }, [draft, reportHome]);
  return React.createElement('div', { id: 'admitted' },
    React.createElement('span', { id: 'role' }, access.role),
    React.createElement('input', { 'aria-label': 'Draft', value: draft, onChange: event => setDraft(event.target.value) }),
    React.createElement('button', { id: 'sign-out', onClick: () => void onSignOut() }, 'Sign out'),
  );
}

const Workspace = React.lazy(async () => {
  const [{ WorkspaceShell }, { createInitialWorkspaceState }, { initialOperatorState }] = await Promise.all([
    import('/src/client/WorkspaceShell.tsx'), import('/src/client/workspace-state.ts'), import('/src/client/operator-state.ts'),
    import('/src/client/styles.css'),
  ]);
  const state = { ...createInitialWorkspaceState(), stage: 'workspace', syncStatus: 'saved' };
  const noop = () => {};
  return { default: ({ access, onSignOut }) => React.createElement(WorkspaceShell, {
    state, operator: initialOperatorState, workspaceAccess: access, authUser: access.actor, view: 'canvas',
    onSignOut, dispatch: noop, onViewChange: noop, onHome: noop, onPrompt: noop,
  }) };
});

function Harness() {
  const [mounted, setMounted] = useState(true);
  window.setMounted = setMounted;
  if (!mounted) return null;
  return React.createElement(AuthGate, { retainWorkspaceOnDisconnect: true }, (user, signOut) =>
    React.createElement(WorkspaceAccessGate, { user, onSignOut: signOut }, (access) =>
      location.hash === '#workspace'
        ? React.createElement(React.Suspense, { fallback: null }, React.createElement(Workspace, { access, onSignOut: signOut }))
        : React.createElement(Child, { access, onSignOut: signOut })
    )
  );
}

createRoot(document.getElementById('root')).render(React.createElement(Harness));
`;

describe("AuthGate and WorkspaceAccessGate network storm prevention", () => {
  const root = fileURLToPath(new URL("../..", import.meta.url));
  const cacheRoot = resolve(root, "node_modules/.cache/auth-access-gate-tests");
  let cleanupCache: (() => void) | undefined;
  let vite: ViteDevServer;
  let browser: Awaited<ReturnType<typeof chromium.launch>>;
  let url: string;

  beforeAll(async () => {
    const { cacheDir, cleanup } = createIsolatedBrowserViteCache(cacheRoot);
    cleanupCache = cleanup;
    vite = await startWarmBrowserViteServer({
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
    }, ["virtual:auth-access-gate-test"]);
    const address = vite.httpServer!.address();
    if (!address || typeof address === "string") throw new Error("Test server has no port.");
    url = `http://127.0.0.1:${address.port}/test`;
    const executablePath = process.env["BROWSER_EXECUTABLE_PATH"] || undefined;
    browser = await chromium.launch({ headless: true, ...(executablePath ? { executablePath } : {}) });
  }, 60_000);

  afterAll(async () => {
    await browser?.close();
    await vite?.close();
    cleanupCache?.();
  }, 30_000);

  it.each(["config", "me"])("offers one keyboard retry after a failed initial %s request", async (endpoint) => {
    const page = await browser.newPage();
    try {
      await page.addInitScript((fault: string) => { (window as unknown as { authFault: string }).authFault = fault; }, endpoint);
      await page.goto(url);
      const card = page.locator(".auth-card");
      const alert = card.getByRole("alert");
      const retry = card.getByRole("button", { name: "Retry session check" });
      await alert.waitFor({ timeout: BROWSER_TEST_MOUNT_TIMEOUT_MS });
      expect(await retry.count()).toBe(1);
      expect(await card.innerText()).not.toMatch(/Sign in with|Failed to fetch|HTTP|JSON|Unexpected token/);
      const requests = () => page.evaluate(() => (window as unknown as { requests: string[] }).requests);
      const first = await requests();
      expect(first).not.toContain("workspace-access");
      const perRetry = endpoint === "config" ? ["config", "me"] : ["me"];
      await retry.press("Enter");
      await expect.poll(requests).toEqual([...first, ...perRetry]);
      await alert.waitFor();
      await expect.poll(() => retry.evaluate((button: HTMLElement) => button === document.activeElement)).toBe(true);
      await page.evaluate(() => {
        const harness = window as unknown as { authFault?: string; pendingSession: Promise<void>; releaseSession(): void };
        delete harness.authFault;
        harness.pendingSession = new Promise<void>(resolve => { harness.releaseSession = resolve; });
      });
      await page.keyboard.press("Space");
      await page.getByText("Checking your session…").waitFor();
      await page.evaluate(() => {
        window.dispatchEvent(new Event("focus"));
        window.dispatchEvent(new Event("pageshow"));
        document.dispatchEvent(new Event("visibilitychange"));
      });
      await page.keyboard.press("Enter");
      expect(await card.locator("button:enabled").count()).toBe(0);
      expect(await page.locator("#admitted").count()).toBe(0);
      expect(await requests()).toEqual([...first, ...perRetry, ...perRetry]);
      await page.evaluate(() => (window as unknown as { releaseSession(): void }).releaseSession());
      await page.locator("#admitted").waitFor();
      expect(await requests()).toEqual([...first, ...perRetry, ...perRetry, "workspace-access"]);
    } finally {
      await page.close();
    }
  }, 60_000);

  it("keeps drafts hidden through a failed manual retry and the subsequent membership check", async () => {
    const page = await browser.newPage();
    try {
      await page.clock.install();
      await page.goto(url);
      const draft = page.getByLabel("Draft");
      await draft.waitFor({ timeout: BROWSER_TEST_MOUNT_TIMEOUT_MS });
      await draft.fill("Keep this draft");
      await page.clock.fastForward(2_000);
      await page.evaluate(() => {
        (window as unknown as { authState: { offline: boolean } }).authState.offline = true;
        window.dispatchEvent(new Event("focus"));
      });
      const retry = page.getByRole("button", { name: "Retry session check" });
      await page.getByRole("alert").waitFor();
      expect(await retry.count()).toBe(1);
      await retry.press("Enter");
      await page.getByRole("alert").waitFor();
      expect(await draft.isVisible()).toBe(false);
      await page.evaluate(() => {
        const harness = window as unknown as { authState: { offline: boolean }; pendingAccess: Promise<void>; releaseAccess(): void };
        harness.authState.offline = false;
        harness.pendingAccess = new Promise<void>(resolve => { harness.releaseAccess = resolve; });
      });
      await retry.press("Enter");
      await page.getByText("Checking workspace access…").waitFor();
      expect(await draft.isVisible()).toBe(false);
      await page.evaluate(() => (window as unknown as { releaseAccess(): void }).releaseAccess());
      await draft.waitFor();
      expect(await draft.inputValue()).toBe("Keep this draft");
      expect(await page.evaluate(() => (window as unknown as { requests: string[] }).requests)).toEqual([
        "config", "me", "workspace-access", "me", "me", "me", "workspace-access",
      ]);
    } finally {
      await page.close();
    }
  }, 60_000);

  it("pauses drafts during a connection failure and rechecks membership before showing them again", async () => {
    const page = await browser.newPage();
    try {
      await page.clock.install();
      await page.goto(url);
      const draft = page.getByLabel("Draft");
      await draft.waitFor({ timeout: BROWSER_TEST_MOUNT_TIMEOUT_MS });
      const warnsOnUnload = () => page.evaluate(() => {
        const event = new Event("beforeunload", { cancelable: true });
        window.dispatchEvent(event);
        return event.defaultPrevented;
      });
      expect(await warnsOnUnload()).toBe(false);
      await draft.fill("Keep my edits");
      await expect.poll(warnsOnUnload).toBe(true);
      const refresh = async (offline: boolean, actorId = "actor-1") => {
        await page.clock.fastForward(2_000);
        await page.evaluate(({ offline, actorId }: { offline: boolean; actorId: string }) => {
          const harness = window as unknown as { authState: { authenticated: boolean; offline: boolean; actorId: string } };
          harness.authState = { authenticated: true, offline, actorId };
          window.dispatchEvent(new Event("focus"));
        }, { offline, actorId });
      };

      await refresh(true);
      await page.getByRole("alert").waitFor();
      expect(await draft.isVisible()).toBe(false);
      expect(await warnsOnUnload()).toBe(true);
      await page.evaluate(() => {
        const harness = window as unknown as { pendingAccess: Promise<void>; releaseAccess(): void };
        harness.pendingAccess = new Promise<void>((resolve) => { harness.releaseAccess = resolve; });
      });
      await refresh(false);
      await page.getByText("Checking workspace access…", { exact: true }).waitFor();
      expect(await draft.isVisible()).toBe(false);
      await page.evaluate(() => (window as unknown as { releaseAccess(): void }).releaseAccess());
      await draft.waitFor();
      expect(await draft.inputValue()).toBe("Keep my edits");
      expect(await page.evaluate(() => (window as unknown as { requests: string[] }).requests)).toEqual([
        "config", "me", "workspace-access", "me", "me", "workspace-access",
      ]);

      await refresh(true);
      await page.getByRole("alert").waitFor();
      await refresh(false, "actor-2");
      await draft.waitFor();
      expect(await draft.inputValue()).toBe("");
      await expect.poll(warnsOnUnload).toBe(false);
    } finally {
      await page.close();
    }
  }, 60_000);

  it.each([
    { problem: "truncated JSON", status: 200, body: '{"user":', restore: true },
    { problem: "missing identity fields", status: 200, body: '{"user":{"actorId":"actor-1"}}', restore: true },
    { problem: "empty account identifier", status: 200, body: JSON.stringify({ user: { actorId: " ", email: "user@example.com", displayName: "User One", authMethod: "google" } }), restore: true },
    { problem: "unreadable refusal", status: 403, body: 'Forbidden', restore: false },
  ])("checks the account and membership again after $problem", async ({ status, body, restore }) => {
    const page = await browser.newPage();
    try {
      await page.clock.install();
      await page.goto(url);
      const draft = page.getByLabel("Draft");
      await draft.waitFor({ timeout: BROWSER_TEST_MOUNT_TIMEOUT_MS });
      await draft.fill("Unsent changes");
      await page.clock.fastForward(2_000);
      await page.evaluate((reply: { status: number; body: string }) => {
        (window as unknown as { sessionReply: typeof reply }).sessionReply = reply;
        window.dispatchEvent(new Event("focus"));
      }, { status, body });
      const alert = page.getByRole("alert");
      await alert.waitFor();
      expect(await draft.isVisible()).toBe(false);
      expect(await page.locator("#admitted").count()).toBe(restore ? 1 : 0);
      expect(await alert.innerText()).not.toMatch(/SyntaxError|JSON|Forbidden/);

      await page.evaluate(() => window.dispatchEvent(new Event("focus")));
      await draft.waitFor();
      expect(await draft.inputValue()).toBe(restore ? "Unsent changes" : "");
      expect(await page.evaluate(() => (window as unknown as { requests: string[] }).requests)).toEqual([
        "config", "me", "workspace-access", "me", "me", "workspace-access",
      ]);
    } finally {
      await page.close();
    }
  }, 60_000);

  it("guards unsent chat while session and membership checks suspend the workspace", async () => {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    try {
      const dialogs: string[] = [];
      page.on("dialog", async (dialog: import("playwright").Dialog) => {
        dialogs.push(dialog.message());
        await dialog.dismiss();
      });
      const warnsOnUnload = () => page.evaluate(() => {
        const event = new Event("beforeunload", { cancelable: true });
        window.dispatchEvent(event);
        return event.defaultPrevented;
      });
      await page.clock.install();
      await page.goto(url + "#workspace");
      const prompt = page.locator('textarea[name="canvas-prompt"]');
      const ask = page.getByRole("button", { name: "Ask Canvas", exact: true });
      await ask.waitFor({ timeout: BROWSER_TEST_MOUNT_TIMEOUT_MS });
      if (!await prompt.isVisible()) await ask.click();
      await prompt.fill("Keep this chat");
      await expect.poll(warnsOnUnload).toBe(true);
      await page.clock.fastForward(2_000);
      await page.evaluate(() => {
        (window as unknown as { authState: { offline: boolean } }).authState.offline = true;
        window.dispatchEvent(new Event("focus"));
      });
      await page.getByRole("alert").waitFor();
      expect(await prompt.isVisible()).toBe(false);
      expect(await warnsOnUnload()).toBe(true);

      await page.evaluate(() => {
        const harness = window as unknown as { authState: { offline: boolean }; failAccess: boolean };
        harness.authState.offline = false;
        harness.failAccess = true;
        window.dispatchEvent(new Event("focus"));
      });
      const failure = page.locator(".access-failure");
      await failure.waitFor();
      expect(await warnsOnUnload()).toBe(true);
      await failure.getByRole("button", { name: "Sign out", exact: true }).click();
      expect(dialogs).toEqual([expect.stringContaining("工作区")]);
      expect(await page.evaluate(() => (window as unknown as { requests: string[] }).requests)).not.toContain("logout");

      await page.evaluate(() => { (window as unknown as { failAccess: boolean }).failAccess = false; });
      await failure.getByRole("button", { name: "Try again" }).click();
      await prompt.waitFor();
      expect(await prompt.inputValue()).toBe("Keep this chat");
      await prompt.fill("");
      await expect.poll(warnsOnUnload).toBe(false);
    } finally {
      await page.close();
    }
  }, 60_000);

  it("does not revive a stale poll or show a paused draft on a failed membership check", async () => {
    const page = await browser.newPage();
    try {
      await page.clock.install();
      await page.goto(url);
      const draft = page.getByLabel("Draft");
      await draft.waitFor({ timeout: BROWSER_TEST_MOUNT_TIMEOUT_MS });
      await draft.fill("Local draft");
      await page.evaluate(() => {
        const harness = window as unknown as { pendingAccess?: Promise<void>; releasePoll(): void };
        harness.pendingAccess = new Promise<void>((resolve) => { harness.releasePoll = resolve; });
        document.dispatchEvent(new Event("visibilitychange"));
      });
      await expect.poll(() => page.evaluate(() => (window as unknown as { requests: string[] }).requests.length)).toBe(4);
      await page.clock.fastForward(2_000);
      await page.evaluate(() => {
        const harness = window as unknown as { authState: { unavailable: boolean }; pendingAccess?: Promise<void> };
        delete harness.pendingAccess;
        harness.authState.unavailable = true;
        window.dispatchEvent(new Event("focus"));
      });
      await page.getByRole("alert").waitFor();
      await page.evaluate(() => {
        const harness = window as unknown as { authState: { unavailable: boolean }; accessRole: string; failAccess: boolean };
        harness.authState.unavailable = false;
        harness.accessRole = "viewer";
        harness.failAccess = true;
        window.dispatchEvent(new Event("focus"));
      });
      const retry = page.getByRole("button", { name: "Try again", exact: true });
      await retry.waitFor();
      expect(await draft.isVisible()).toBe(false);
      await page.evaluate(() => {
        const harness = window as unknown as { failAccess: boolean; releasePoll(): void };
        harness.failAccess = false;
        harness.releasePoll();
      });
      await page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
      expect(await retry.isVisible()).toBe(true);
      expect(await draft.isVisible()).toBe(false);
      await retry.click();
      await draft.waitFor();
      expect(await draft.inputValue()).toBe("Local draft");
      expect(await page.locator("#role").innerText()).toBe("viewer");

      await page.clock.fastForward(2_000);
      await page.evaluate(() => {
        (window as unknown as { authState: { authenticated: boolean } }).authState.authenticated = false;
        window.dispatchEvent(new Event("focus"));
      });
      await page.getByText("Continue with Google").waitFor();
      expect(await page.locator("#admitted").count()).toBe(0);
    } finally {
      await page.close();
    }
  }, 60_000);

  it("caches /api/auth/config, dedupes focus+pageshow+visibility storms, and keeps WorkspaceAccess object identity stable", async () => {
    const page = await browser.newPage();
    try {
      const errors: string[] = [];
      page.on("pageerror", (error: Error) => errors.push(error.message));
      page.on("console", (msg: { type(): string; text(): string }) => { if (msg.type() === "error") errors.push(msg.text()); });
      await page.goto(url);
      await page.locator("#admitted").waitFor({ timeout: BROWSER_TEST_MOUNT_TIMEOUT_MS }).catch((error: unknown) => {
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
