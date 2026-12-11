process.env.REALTIME_SOCKET_MESSAGE_WINDOW_MS = "1000";
process.env.REALTIME_SOCKET_MAX_MESSAGES_PER_WINDOW = "2";

const test = require("node:test");
const assert = require("node:assert/strict");
const {
  consumeClientMessage,
  consumeWindowBucket,
  getRemoteAddress,
  parsePositiveInteger,
} = require("../services/realtimeSocketService");

function makeUpgradeReq({ remoteAddress = "10.0.0.5", forwardedFor = "" } = {}) {
  return {
    headers: forwardedFor ? { "x-forwarded-for": forwardedFor } : {},
    socket: { remoteAddress },
  };
}

test("realtime socket env parser accepts only positive integers", () => {
  assert.equal(parsePositiveInteger("3", 1), 3);
  assert.equal(parsePositiveInteger("0", 1), 1);
  assert.equal(parsePositiveInteger("1.5", 1), 1);
  assert.equal(parsePositiveInteger("nope", 1), 1);
});

test("realtime upgrade buckets deny traffic after the configured window budget", () => {
  const buckets = new Map();

  assert.equal(consumeWindowBucket(buckets, "203.0.113.10", 2, 1000, 100).allowed, true);
  assert.equal(consumeWindowBucket(buckets, "203.0.113.10", 2, 1000, 200).allowed, true);

  const denied = consumeWindowBucket(buckets, "203.0.113.10", 2, 1000, 300);
  assert.equal(denied.allowed, false);
  assert.equal(denied.retryAfterSeconds, 1);

  assert.equal(consumeWindowBucket(buckets, "203.0.113.10", 2, 1000, 1200).allowed, true);
});

test("realtime message limiter resets after its window", () => {
  const client = {};

  assert.equal(consumeClientMessage(client, 100).allowed, true);
  assert.equal(consumeClientMessage(client, 200).allowed, true);
  assert.equal(consumeClientMessage(client, 300).allowed, false);
  assert.equal(consumeClientMessage(client, 1200).allowed, true);
});

test("realtime remote address only trusts forwarded headers when proxy trust is enabled", () => {
  const originalTrustProxy = process.env.TRUST_PROXY;

  try {
    process.env.TRUST_PROXY = "false";
    assert.equal(
      getRemoteAddress(makeUpgradeReq({ remoteAddress: "::ffff:10.0.0.5", forwardedFor: "203.0.113.10" })),
      "10.0.0.5"
    );

    process.env.TRUST_PROXY = "true";
    assert.equal(
      getRemoteAddress(makeUpgradeReq({ remoteAddress: "::ffff:10.0.0.5", forwardedFor: "203.0.113.10, 10.0.0.5" })),
      "203.0.113.10"
    );
  } finally {
    if (originalTrustProxy === undefined) delete process.env.TRUST_PROXY;
    else process.env.TRUST_PROXY = originalTrustProxy;
  }
});
