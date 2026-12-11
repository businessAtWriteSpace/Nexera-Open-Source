const SENSITIVE_RESPONSE_KEYS = new Set([
  "apikeysecrethash",
  "apikeysecretencrypted",
  "appleprivatekey",
  "appleprivatekeyencrypted",
  "clientsecret",
  "clientsecretencrypted",
  "clientsecrethash",
  "codehash",
  "credentialkey",
  "credentialsecret",
  "emailpassword",
  "incomingpassword",
  "incomingpasswordencrypted",
  "outgoingpassword",
  "passwordhash",
  "privatekey",
  "privatekeyencrypted",
  "privatekeyjwk",
  "privatekeymaterial",
  "privatekeypem",
  "refreshtokenhash",
  "signingkeysecret",
  "signingprivatekey",
  "smtppassword",
  "smtppasswordencrypted",
  "statehash",
  "tokenhash",
  "verificationtokenhash",
]);

function normalizeKey(key) {
  return String(key || "")
    .replace(/[_\-\s]/g, "")
    .toLowerCase();
}

function shouldRemoveResponseKey(key) {
  return SENSITIVE_RESPONSE_KEYS.has(normalizeKey(key));
}

function sanitizeResponsePayload(value) {
  if (value === null || value === undefined) {
    return value;
  }

  if (Array.isArray(value)) {
    return value.map((item) => sanitizeResponsePayload(item));
  }

  if (value instanceof Date || Buffer.isBuffer(value) || typeof value !== "object") {
    return value;
  }

  const sanitized = {};
  for (const [key, nestedValue] of Object.entries(value)) {
    if (shouldRemoveResponseKey(key)) {
      continue;
    }

    sanitized[key] = sanitizeResponsePayload(nestedValue);
  }

  return sanitized;
}

module.exports = {
  SENSITIVE_RESPONSE_KEYS,
  sanitizeResponsePayload,
  shouldRemoveResponseKey,
};
