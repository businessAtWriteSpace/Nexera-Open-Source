const test = require("node:test");
const assert = require("node:assert/strict");
const { COOKIE_NAMES } = require("../config/constants");
const { buildCookieOptions } = require("../utils/cookies");
const {
  buildCsrfCookieOptions,
  createCsrfToken,
  validateCsrfRequest,
  verifyCsrfToken,
} = require("../utils/csrf");

function withNodeEnv(value, fn) {
  const originalNodeEnv = process.env.NODE_ENV;
  if (value === undefined) {
    delete process.env.NODE_ENV;
  } else {
    process.env.NODE_ENV = value;
  }

  try {
    fn();
  } finally {
    if (originalNodeEnv === undefined) {
      delete process.env.NODE_ENV;
    } else {
      process.env.NODE_ENV = originalNodeEnv;
    }
  }
}

test("production auth cookies use HttpOnly, Secure, and SameSite=None", () => {
  withNodeEnv("production", () => {
    const options = buildCookieOptions(60_000);

    assert.equal(options.httpOnly, true);
    assert.equal(options.secure, true);
    assert.equal(options.sameSite, "None");
    assert.equal(options.path, "/");
    assert.equal(options.maxAge, 60_000);
  });
});

test("development auth cookies stay usable on localhost", () => {
  withNodeEnv("development", () => {
    const options = buildCookieOptions(60_000);

    assert.equal(options.httpOnly, true);
    assert.equal(options.secure, false);
    assert.equal(options.sameSite, "Lax");
    assert.equal(options.path, "/");
  });
});

test("csrf cookies are readable by browser JavaScript and secure in production", () => {
  withNodeEnv("production", () => {
    const options = buildCsrfCookieOptions(60_000);

    assert.equal(options.httpOnly, false);
    assert.equal(options.secure, true);
    assert.equal(options.sameSite, "None");
    assert.equal(options.path, "/");
    assert.equal(options.maxAge, 60_000);
  });
});

test("csrf token validates only when signed cookie and header match", () => {
  const csrfToken = createCsrfToken();

  assert.equal(verifyCsrfToken(csrfToken).valid, true);
  assert.equal(
    validateCsrfRequest({
      cookies: { [COOKIE_NAMES.csrf]: csrfToken },
      headers: { "x-csrf-token": csrfToken },
      get(name) {
        return this.headers[String(name).toLowerCase()];
      },
    }).valid,
    true
  );
  assert.equal(
    validateCsrfRequest({
      cookies: { [COOKIE_NAMES.csrf]: csrfToken },
      headers: { "x-csrf-token": `${csrfToken}tampered` },
      get(name) {
        return this.headers[String(name).toLowerCase()];
      },
    }).code,
    "csrf_invalid"
  );
});
