const test = require("node:test");
const assert = require("node:assert/strict");
const {
  sanitizeResponsePayload,
  shouldRemoveResponseKey,
} = require("../utils/sensitiveResponseSanitizer");

test("sensitive response sanitizer removes hashes and private key material", () => {
  const payload = {
    apiKeySecret: "return-once-secret",
    accessToken: "intentional-access-token",
    private_key_encrypted: "encrypted-private-key",
    password_hash: "password-hash",
    nested: {
      token_hash: "token-hash",
      code_hash: "code-hash",
      smtp_password: "smtp-password",
      public_key_pem: "public-key",
    },
  };

  const sanitized = sanitizeResponsePayload(payload);

  assert.equal(sanitized.apiKeySecret, "return-once-secret");
  assert.equal(sanitized.accessToken, "intentional-access-token");
  assert.equal(sanitized.private_key_encrypted, undefined);
  assert.equal(sanitized.password_hash, undefined);
  assert.equal(sanitized.nested.token_hash, undefined);
  assert.equal(sanitized.nested.code_hash, undefined);
  assert.equal(sanitized.nested.smtp_password, undefined);
  assert.equal(sanitized.nested.public_key_pem, "public-key");
});

test("sensitive key detection normalizes snake case and camel case", () => {
  assert.equal(shouldRemoveResponseKey("api_key_secret_hash"), true);
  assert.equal(shouldRemoveResponseKey("clientSecretEncrypted"), true);
  assert.equal(shouldRemoveResponseKey("apiKeySecret"), false);
});
