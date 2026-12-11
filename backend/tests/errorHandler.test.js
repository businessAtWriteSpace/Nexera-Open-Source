const test = require("node:test");
const assert = require("node:assert/strict");
const errorHandler = require("../middleware/errorHandler");
const { sanitizeErrorText } = errorHandler;

function createRes() {
  return {
    headersSent: false,
    statusCode: 200,
    body: null,
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(payload) {
      this.body = payload;
      return this;
    },
  };
}

test("error responses hide internal server details", () => {
  const originalConsoleError = console.error;
  console.error = () => {};

  try {
    const res = createRes();
    errorHandler(new Error("database private failure"), { method: "GET", url: "/api/test" }, res, () => {});

    assert.equal(res.statusCode, 500);
    assert.deepEqual(res.body, { error: "Internal server error." });
  } finally {
    console.error = originalConsoleError;
  }
});

test("error log sanitizer redacts private keys, JWTs, and API key IDs", () => {
  const text = sanitizeErrorText(
    "-----BEGIN PRIVATE KEY-----\nsecret\n-----END PRIVATE KEY----- eyJabc.def.ghi nexera_live_abc123"
  );

  assert.equal(text.includes("secret"), false);
  assert.equal(text.includes("eyJabc.def.ghi"), false);
  assert.equal(text.includes("nexera_live_abc123"), false);
  assert.ok(text.includes("[redacted-private-key]"));
  assert.ok(text.includes("[redacted-jwt]"));
  assert.ok(text.includes("[redacted-api-key]"));
});
