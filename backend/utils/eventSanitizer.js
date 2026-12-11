const SENSITIVE_KEY_PATTERN = /(authorization|cookie|csrf|credential|password|private|secret|signature|token|otp|code)/i;
const MAX_STRING_LENGTH = 1000;
const MAX_ARRAY_LENGTH = 25;
const MAX_OBJECT_KEYS = 50;

function truncateString(value) {
  if (value.length <= MAX_STRING_LENGTH) {
    return value;
  }

  return `${value.slice(0, MAX_STRING_LENGTH)}...`;
}

function sanitizeEventPayload(value, depth = 0) {
  if (value === null || value === undefined) {
    return value;
  }

  if (typeof value === "string") {
    return truncateString(value);
  }

  if (typeof value === "number" || typeof value === "boolean") {
    return value;
  }

  if (value instanceof Date) {
    return value.toISOString();
  }

  if (depth >= 5) {
    return "[Truncated]";
  }

  if (Array.isArray(value)) {
    return value.slice(0, MAX_ARRAY_LENGTH).map((item) => sanitizeEventPayload(item, depth + 1));
  }

  if (typeof value === "object") {
    const output = {};
    const entries = Object.entries(value).slice(0, MAX_OBJECT_KEYS);

    for (const [key, item] of entries) {
      if (SENSITIVE_KEY_PATTERN.test(key)) {
        output[key] = "[Redacted]";
      } else {
        output[key] = sanitizeEventPayload(item, depth + 1);
      }
    }

    return output;
  }

  return String(value);
}

function parseJsonSafely(value, fallback = null) {
  if (!value) {
    return fallback;
  }

  if (typeof value !== "string") {
    return value;
  }

  try {
    return JSON.parse(value);
  } catch (error) {
    return fallback;
  }
}

function safeJsonStringify(value) {
  return JSON.stringify(sanitizeEventPayload(value));
}

module.exports = {
  parseJsonSafely,
  safeJsonStringify,
  sanitizeEventPayload,
};
