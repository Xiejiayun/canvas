import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer, type ServerResponse } from "node:http";
import test, { type TestContext } from "node:test";

import { createGenerationFetch } from "../src/generation-fetch.js";

async function advanceSixMinutes(context: TestContext): Promise<void> {
  // Undici advances its timeout clock in periodic ticks, independently of Date.now().
  for (let elapsed = 0; elapsed < 360_000; elapsed += 500) context.mock.timers.tick(500);
  await new Promise<void>((resolve) => setImmediate(resolve));
}

test("generation transport waits beyond five minutes for headers and body then closes its socket", async (context) => {
  const server = createServer();
  const transport = createGenerationFetch();
  context.after(async () => {
    await transport.close();
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  context.mock.timers.enable({ apis: ["setTimeout"] });
  const received = new Promise<ServerResponse>((resolve) => server.once("request", (_request, response) => resolve(response)));
  const pending = transport.fetch(`http://127.0.0.1:${address.port}`);
  void pending.catch(() => undefined);
  const reply = await received;
  const socketClosed = once(reply.socket!, "close");
  await advanceSixMinutes(context);
  reply.writeHead(200, { "content-type": "text/plain" });
  reply.write("first");
  const response = await pending;
  const body = response.text();
  void body.catch(() => undefined);
  await new Promise<void>((resolve) => setImmediate(resolve));
  await advanceSixMinutes(context);
  reply.end(" second");
  assert.equal(await body, "first second");
  await transport.close();
  await socketClosed;
});

test("generation transport propagates caller cancellation and closes an unfinished response", async (context) => {
  const server = createServer();
  const transport = createGenerationFetch();
  context.after(async () => {
    await transport.close();
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const received = new Promise<ServerResponse>((resolve) => server.once("request", (_request, response) => resolve(response)));
  const controller = new AbortController();
  const pending = transport.fetch(`http://127.0.0.1:${address.port}`, { signal: controller.signal });
  const reply = await received;
  const socketClosed = once(reply.socket!, "close");
  const rejected = assert.rejects(pending, { name: "AbortError" });
  controller.abort();
  await rejected;
  await transport.close();
  await socketClosed;
});
