import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer, type ServerResponse } from "node:http";
import test, { type TestContext } from "node:test";

import { createGenerationFetch, closeSharedGenerationDispatchers } from "../src/generation-fetch.js";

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
    await closeSharedGenerationDispatchers();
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
  await closeSharedGenerationDispatchers();
  await socketClosed;
});

test("generation transport propagates caller cancellation and closes an unfinished response", async (context) => {
  const server = createServer();
  const transport = createGenerationFetch();
  context.after(async () => {
    await transport.close();
    await closeSharedGenerationDispatchers();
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
  await closeSharedGenerationDispatchers();
  await socketClosed;
});

test("generation transport blocks private and rebinding DNS addresses at socket connect time", async (context) => {
  const server = createServer((_request, reply) => {
    reply.writeHead(200, { "content-type": "text/plain" });
    reply.end("should never be reached");
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address !== "string");

  const rebindingTransport = createGenerationFetch(fetch, {
    requirePublicAddress: true,
    lookup: (_hostname, options, callback) => {
      if (options.all) callback(null, [{ address: "127.0.0.1", family: 4 }]);
      else callback(null, "127.0.0.1", 4);
    },
  });
  const literalPrivateTransport = createGenerationFetch(fetch, { requirePublicAddress: true });
  context.after(async () => {
    await rebindingTransport.close();
    await literalPrivateTransport.close();
    await closeSharedGenerationDispatchers();
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  await assert.rejects(
    () => rebindingTransport.fetch(`http://rebind.example.test:${address.port}`, { redirect: "error" }),
    (error: unknown) => {
      const cause = error instanceof Error ? (error.cause as { code?: string; message?: string } | undefined) : undefined;
      return cause?.code === "ERR_SSRF_PRIVATE_ADDRESS" || /public network addresses/u.test(String(cause?.message ?? error));
    },
  );
  await assert.rejects(
    () => literalPrivateTransport.fetch(`http://127.0.0.1:${address.port}`, { redirect: "error" }),
    (error: unknown) => {
      const cause = error instanceof Error ? (error.cause as { code?: string; message?: string } | undefined) : undefined;
      return cause?.code === "ERR_SSRF_PRIVATE_ADDRESS" || /public network addresses/u.test(String(cause?.message ?? error));
    },
  );
});
