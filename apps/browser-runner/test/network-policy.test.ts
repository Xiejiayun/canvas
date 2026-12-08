import assert from "node:assert/strict";
import { connect } from "node:net";
import test from "node:test";

import { createControlledBrowserProxy, isPublicBrowserAddress } from "../src/network-policy.js";

test("Browser egress rejects loopback, private, metadata, and documentation addresses", () => {
  for (const address of [
    "0.0.0.0", "10.0.0.1", "100.64.0.1", "127.0.0.1", "169.254.169.254", "172.16.0.1",
    "192.168.1.1", "192.0.2.1", "198.18.0.1", "198.51.100.1", "203.0.113.1", "224.0.0.1",
    "::", "::1", "fc00::1", "fe80::1", "2001:db8::1", "2002::1", "2002:7f00:0001::1",
    "2001::1", "2001:2::1", "::ffff:127.0.0.1",
  ]) assert.equal(isPublicBrowserAddress(address), false, address);
  assert.equal(isPublicBrowserAddress("8.8.8.8"), true);
  assert.equal(isPublicBrowserAddress("2606:4700:4700::1111"), true);
});

test("ControlledBrowserProxy tracks and destroys open sockets cleanly on close()", async () => {
  const blocked: string[] = [];
  const proxy = await createControlledBrowserProxy(
    { allowedDomains: ["example.com"], allowPrivateNetwork: false },
    (detail) => { blocked.push(detail); },
  );
  const url = new URL(proxy.url);
  const socket = connect({ host: url.hostname, port: Number(url.port) });
  await new Promise<void>((resolve, reject) => {
    socket.once("connect", resolve);
    socket.once("error", reject);
  });
  // Trigger a blocked CONNECT to ensure proxy responds and cleans up.
  socket.write("CONNECT evil.example:443 HTTP/1.1\r\nHost: evil.example:443\r\n\r\n");
  const chunk = await new Promise<string>((resolve) => {
    socket.once("data", (data) => resolve(data.toString("utf8")));
  });
  assert.match(chunk, /^HTTP\/1\.1 403 Forbidden/u);
  assert.ok(blocked.length >= 1);
  // Closing proxy resolves promptly even if a client socket is still around.
  await proxy.close();
  socket.destroy();
});
