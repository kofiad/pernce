// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import { test } from "node:test";
import { rateLimitKey } from "../src/middleware/rateLimit";

test("IPv4 is counted per address", () => {
  assert.equal(rateLimitKey("203.0.113.7"), "203.0.113.7");
  assert.equal(rateLimitKey("::ffff:203.0.113.7"), "203.0.113.7");
  assert.equal(rateLimitKey("unknown"), "unknown");
});

test("IPv6 is counted per /64, however it's written", () => {
  const key = "2001:db8:1:2::/64";
  assert.equal(rateLimitKey("2001:db8:1:2:aaaa:bbbb:cccc:dddd"), key);
  assert.equal(rateLimitKey("2001:0db8:0001:0002::1"), key);
  assert.equal(rateLimitKey("2001:db8:1:2::"), key);
  assert.equal(rateLimitKey("2001:db8:1:2:ffff::1%eth0"), key);
  assert.notEqual(rateLimitKey("2001:db8:1:3::1"), key);
  assert.equal(rateLimitKey("::1"), "0:0:0:0::/64");
});
