const DEFAULT_PUBLIC_BASE_URL = "http://localhost:5005";
const DEFAULT_JWT_AUDIENCE = "nexera-auth";

function normalizePublicBaseUrl(value, fallback = DEFAULT_PUBLIC_BASE_URL) {
  const rawValue = String(value || fallback || "").trim();
  const candidate = /^https?:\/\//i.test(rawValue) ? rawValue : `https://${rawValue}`;

  try {
    const parsed = new URL(candidate);
    const normalizedPath = parsed.pathname.replace(/\/+$/, "");
    return `${parsed.origin}${normalizedPath && normalizedPath !== "/" ? normalizedPath : ""}`;
  } catch (error) {
    return DEFAULT_PUBLIC_BASE_URL;
  }
}

function resolvePublicBaseUrl() {
  return normalizePublicBaseUrl(process.env.JWT_ISSUER || process.env.PUBLIC_APP_URL || process.env.APP_URL);
}

function buildPublicUrl(path) {
  const normalizedPath = String(path || "").startsWith("/") ? String(path || "") : `/${path || ""}`;
  return `${resolvePublicBaseUrl()}${normalizedPath}`;
}

module.exports = {
  DEFAULT_JWT_AUDIENCE,
  DEFAULT_PUBLIC_BASE_URL,
  buildPublicUrl,
  normalizePublicBaseUrl,
  resolvePublicBaseUrl,
};
