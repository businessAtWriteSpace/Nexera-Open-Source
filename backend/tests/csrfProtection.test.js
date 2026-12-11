const test = require("node:test");
const assert = require("node:assert/strict");
const { COOKIE_NAMES, CSRF_HEADER_NAME } = require("../config/constants");
const {
  issueCsrfToken,
  requireCsrfToken,
  shouldRequireCsrf,
} = require("../middleware/csrfProtection");
const { createCsrfToken } = require("../utils/csrf");

function createReq({ method = "POST", headers = {}, cookies = {}, body = {}, query = {} } = {}) {
  return {
    method,
    headers,
    cookies,
    body,
    query,
    get(name) {
      return this.headers[String(name).toLowerCase()];
    },
  };
}

function createRes() {
  return {
    statusCode: 200,
    cookies: [],
    headers: {},
    body: null,
    status(code) {
      this.statusCode = code;
      return this;
    },
    cookie(name, value, options) {
      this.cookies.push({ name, value, options });
      return this;
    },
    set(name, value) {
      this.headers[name] = value;
      return this;
    },
    json(body) {
      this.body = body;
      return this;
    },
  };
}

test("issueCsrfToken sets a readable csrf cookie and returns header metadata", () => {
  const req = createReq({ method: "GET" });
  const res = createRes();

  issueCsrfToken(req, res);

  const csrfCookie = res.cookies.find((cookie) => cookie.name === COOKIE_NAMES.csrf);
  assert.ok(csrfCookie);
  assert.equal(csrfCookie.options.httpOnly, false);
  assert.equal(res.body.data.cookieName, COOKIE_NAMES.csrf);
  assert.equal(res.body.data.headerName, CSRF_HEADER_NAME);
  assert.ok(res.body.data.csrfToken);
});

test("requireCsrfToken rejects missing csrf token on browser state changes", () => {
  const middleware = requireCsrfToken();
  const req = createReq();
  const res = createRes();
  let reachedNext = false;

  middleware(req, res, () => {
    reachedNext = true;
  });

  assert.equal(reachedNext, false);
  assert.equal(res.statusCode, 403);
  assert.equal(res.body.code, "csrf_required");
});

test("requireCsrfToken accepts matching signed cookie and header", () => {
  const middleware = requireCsrfToken();
  const token = createCsrfToken();
  const req = createReq({
    cookies: { [COOKIE_NAMES.csrf]: token },
    headers: { "x-csrf-token": token },
  });
  const res = createRes();
  let reachedNext = false;

  middleware(req, res, () => {
    reachedNext = true;
  });

  assert.equal(reachedNext, true);
  assert.equal(res.statusCode, 200);
});

test("csrf checks skip bearer and mobile requests", () => {
  assert.equal(
    shouldRequireCsrf(
      createReq({ headers: { authorization: "Bearer access-token" } })
    ),
    false
  );
  assert.equal(shouldRequireCsrf(createReq({ body: { platform: "mobile" } })), false);
  assert.equal(shouldRequireCsrf(createReq({ method: "GET" })), false);
});

test("strict billing CSRF checks still protect cookie-authenticated writes", () => {
  const middleware = requireCsrfToken({ skipBearerAuthorization: false, skipMobilePlatform: false });
  const res = createRes();
  middleware(createReq({
    cookies: { [COOKIE_NAMES.access]: "session-cookie" },
    headers: { authorization: "Bearer unrelated-header" },
    body: { platform: "mobile" },
  }), res, () => assert.fail("Billing requires a valid CSRF token"));
  assert.equal(res.statusCode, 403);
  assert.equal(res.body.code, "csrf_required");
});
