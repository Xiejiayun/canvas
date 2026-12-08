import { describe, expect, it } from "vitest";
import { GenerationDeploymentGate, parseGenerationControlPort, startGenerationDeploymentControl } from "./generation-deployment.js";

const LEASE_DURATION_MS = 15 * 60 * 1_000;

describe("generation deployment admission", () => {
  it("keeps admitted work alive while rejecting new work and isolates lease owners", () => {
    let now = 1_000;
    const gate = new GenerationDeploymentGate(() => now);
    const active = new AbortController();
    expect(gate.tryStart(active)).toBe(true);
    expect(gate.drain("release-a")).toBe(true);
    expect(gate.tryStart(new AbortController())).toBe(false);
    expect(gate.drain("release-b")).toBe(false);
    expect(gate.renew("release-b")).toBe(false);
    expect(gate.resume("release-b")).toBe(false);
    expect(gate.status()).toEqual({ protocolVersion: 1, draining: true, activeGenerations: 1, leaseId: "release-a", leaseExpiresAt: 1_000 + LEASE_DURATION_MS });
    now += 1_000;
    expect(gate.renew("release-a")).toBe(true);
    expect(gate.status().leaseExpiresAt).toBe(now + LEASE_DURATION_MS);
    expect(active.signal.aborted).toBe(false);
    gate.finish(active);
    gate.finish(active);
    expect(gate.status().activeGenerations).toBe(0);
    expect(gate.resume("release-a")).toBe(true);
    expect(gate.renew("release-a")).toBe(false);
    expect(gate.status().draining).toBe(false);
    expect(gate.tryStart(new AbortController())).toBe(true);
  });

  it("expires an abandoned deployment lease without cancelling existing generations", () => {
    let now = 1_000;
    const gate = new GenerationDeploymentGate(() => now);
    const active = new AbortController();
    gate.tryStart(active);
    gate.drain("release-a");
    now += LEASE_DURATION_MS;
    expect(gate.renew("release-a")).toBe(false);
    expect(gate.resume("release-a")).toBe(false);
    expect(gate.status()).toEqual({ protocolVersion: 1, draining: false, activeGenerations: 1, leaseId: null, leaseExpiresAt: null });
    expect(active.signal.aborted).toBe(false);
    expect(gate.tryStart(new AbortController())).toBe(true);
    expect(gate.drain("release-b")).toBe(true);
  });

  it("retains active counts until cancelled providers have actually finished cleanup", () => {
    const gate = new GenerationDeploymentGate();
    const active = new AbortController();
    gate.tryStart(active);
    const reason = new Error("Server is shutting down.");
    gate.cancelAll(reason);
    expect(active.signal.reason).toBe(reason);
    expect(gate.status().activeGenerations).toBe(1);
    gate.finish(active);
    expect(gate.status().activeGenerations).toBe(0);
  });
});

it("exposes bodyless deployment controls only through a loopback listener", async () => {
  const gate = new GenerationDeploymentGate();
  const control = await startGenerationDeploymentControl(gate, { port: 0 });
  try {
    expect(new URL(control.address).hostname).toBe("127.0.0.1");
    const status = await fetch(`${control.address}/status`);
    expect(status.status).toBe(200);
    expect(status.headers.get("cache-control")).toBe("no-store");
    expect(await status.json()).toMatchObject({ protocolVersion: 1, draining: false, activeGenerations: 0 });
    expect((await fetch(`${control.address}/drain/release-a`, { method: "POST", body: "unexpected" })).status).toBe(400);
    expect((await fetch(`${control.address}/drain/INVALID`, { method: "POST" })).status).toBe(400);
    expect(gate.status().draining).toBe(false);
    expect((await fetch(`${control.address}/drain/release-a`, { method: "POST" })).status).toBe(200);
    expect((await fetch(`${control.address}/drain/release-b`, { method: "POST" })).status).toBe(409);
    expect((await fetch(`${control.address}/drain/release-b`, { method: "DELETE" })).status).toBe(409);
    expect((await fetch(`${control.address}/drain/release-a`, { method: "PUT" })).status).toBe(200);
    expect((await fetch(`${control.address}/drain/release-a`, { method: "DELETE" })).status).toBe(200);
    expect((await fetch(`${control.address}/drain/release-a`, { method: "DELETE" })).status).toBe(200);
    expect((await fetch(`${control.address}/drain/release-a`, { method: "PUT" })).status).toBe(409);
    expect(gate.status().draining).toBe(false);
    expect((await fetch(`${control.address}/unknown`)).status).toBe(404);
  } finally { await control.close(); }
  await expect(fetch(`${control.address}/status`)).rejects.toThrow();
});

it("validates GENERATION_CONTROL_PORT and forbids matching PORT", () => {
  expect(parseGenerationControlPort({}, 3000)).toBe(3001);
  expect(parseGenerationControlPort({ GENERATION_CONTROL_PORT: "3099" }, 3000)).toBe(3099);
  expect(() => parseGenerationControlPort({}, 3001)).toThrow(/must not match PORT/u);
  expect(() => parseGenerationControlPort({ GENERATION_CONTROL_PORT: "3000" }, 3000)).toThrow(/must not match PORT/u);
  expect(() => parseGenerationControlPort({ GENERATION_CONTROL_PORT: "0" }, 3000)).toThrow(/1 through 65535/u);
  expect(() => parseGenerationControlPort({ GENERATION_CONTROL_PORT: "70000" }, 3000)).toThrow(/1 through 65535/u);
});
