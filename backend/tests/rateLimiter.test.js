const test = require("node:test");
const assert = require("node:assert/strict");
const {
  hashedRateLimitKey,
  isTrustedFullTestRequest,
  normalizeRateLimitKeyPart,
  parsePositiveEnv,
  parsePositiveInteger,
} = require("../middleware/rateLimiter");

function makeReq(headers = {}) {
  const normalized = Object.fromEntries(Object.entries(headers).map(([key, value]) => [key.toLowerCase(), value]));
  return {
    get(name) {
      return normalized[String(name || "").toLowerCase()] || "";
    },
  };
}

test("rate limiter env parser accepts only positive integers", () => {
  assert.equal(parsePositiveInteger("42", 10), 42);
  assert.equal(parsePositiveInteger(7, 10), 7);
  assert.equal(parsePositiveInteger("0", 10), 10);
  assert.equal(parsePositiveInteger("-1", 10), 10);
  assert.equal(parsePositiveInteger("1.5", 10), 10);
  assert.equal(parsePositiveInteger("nope", 10), 10);
});

test("rate limiter env parser supports ordered fallback keys", () => {
  const originalPrimary = process.env.TEST_PRIMARY_LIMIT;
  const originalFallback = process.env.TEST_FALLBACK_LIMIT;
  process.env.TEST_PRIMARY_LIMIT = "nope";
  process.env.TEST_FALLBACK_LIMIT = "9";

  try {
    assert.equal(parsePositiveEnv(["TEST_PRIMARY_LIMIT", "TEST_FALLBACK_LIMIT"], 3), 9);
    process.env.TEST_FALLBACK_LIMIT = "0";
    assert.equal(parsePositiveEnv(["TEST_PRIMARY_LIMIT", "TEST_FALLBACK_LIMIT"], 3), 3);
  } finally {
    if (originalPrimary === undefined) delete process.env.TEST_PRIMARY_LIMIT;
    else process.env.TEST_PRIMARY_LIMIT = originalPrimary;
    if (originalFallback === undefined) delete process.env.TEST_FALLBACK_LIMIT;
    else process.env.TEST_FALLBACK_LIMIT = originalFallback;
  }
});

test("target rate-limit keys normalize and hash sensitive identifiers", () => {
  const originalSecret = process.env.RATE_LIMIT_KEY_SECRET;
  process.env.RATE_LIMIT_KEY_SECRET = "rate-limit-test-secret";

  try {
    assert.equal(normalizeRateLimitKeyPart("  USER@Example.COM  "), "user@example.com");
    assert.equal(normalizeRateLimitKeyPart(""), "none");

    const key = hashedRateLimitKey("login", ["  USER@Example.COM  "]);
    assert.equal(key, hashedRateLimitKey("login", ["user@example.com"]));
    assert.notEqual(key, hashedRateLimitKey("signup", ["user@example.com"]));
    assert.equal(key.includes("user@example.com"), false);
  } finally {
    if (originalSecret === undefined) delete process.env.RATE_LIMIT_KEY_SECRET;
    else process.env.RATE_LIMIT_KEY_SECRET = originalSecret;
  }
});

test("full-test rate limit trust requires secret, run id, and full-test user agent", () => {
  const originalSecret = process.env.RATE_LIMIT_FULL_TEST_SECRET;
  process.env.RATE_LIMIT_FULL_TEST_SECRET = "test-secret";

  try {
    assert.equal(isTrustedFullTestRequest(makeReq()), false);
    assert.equal(isTrustedFullTestRequest(makeReq({
      "user-agent": "vendora-auth-full-test/0.1",
      "x-nexera-full-test-run": "run-1",
      "x-nexera-full-test-secret": "wrong",
    })), false);
    assert.equal(isTrustedFullTestRequest(makeReq({
      "user-agent": "vendora-auth-full-test/0.1",
      "x-nexera-full-test-run": "run-1",
      "x-nexera-full-test-secret": "test-secret",
    })), true);
  } finally {
    if (originalSecret === undefined) delete process.env.RATE_LIMIT_FULL_TEST_SECRET;
    else process.env.RATE_LIMIT_FULL_TEST_SECRET = originalSecret;
  }
});
