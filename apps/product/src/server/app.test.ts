import { afterEach, describe, expect, it } from "vitest";

import { createProductServer } from "./app";

const servers: Awaited<ReturnType<typeof createProductServer>>[] = [];

afterEach(async () => {
  await Promise.all(servers.splice(0).map(async (server) => server.close()));
});

describe("product server", () => {
  it("reports healthy status", async () => {
    const server = await createProductServer({ serveStatic: false });
    servers.push(server);

    const response = await server.inject({ method: "GET", url: "/health" });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ status: "ok" });
  });
});
