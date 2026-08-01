import assert from "node:assert/strict";
import test from "node:test";

import { isPublicBrowserAddress } from "../src/network-policy.js";

test("Browser egress rejects loopback, private, metadata, and documentation addresses", () => {
  for (const address of [
    "0.0.0.0", "10.0.0.1", "100.64.0.1", "127.0.0.1", "169.254.169.254", "172.16.0.1",
    "192.168.1.1", "192.0.2.1", "198.18.0.1", "198.51.100.1", "203.0.113.1", "224.0.0.1",
    "::", "::1", "fc00::1", "fe80::1", "2001:db8::1", "::ffff:127.0.0.1",
  ]) assert.equal(isPublicBrowserAddress(address), false, address);
  assert.equal(isPublicBrowserAddress("8.8.8.8"), true);
  assert.equal(isPublicBrowserAddress("2606:4700:4700::1111"), true);
});
