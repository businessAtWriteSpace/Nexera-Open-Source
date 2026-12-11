import axios from "axios";

const rawApiBaseUrl = import.meta.env.VITE_API_BASE_URL;
const isLocalhost = typeof window !== "undefined" && ["localhost", "127.0.0.1"].includes(window.location.hostname);

export const API_BASE_URL =
  typeof rawApiBaseUrl === "string" && rawApiBaseUrl.trim() !== ""
    ? rawApiBaseUrl.trim()
    : isLocalhost
      ? "http://localhost:5005"
      : typeof window !== "undefined"
        ? window.location.origin
        : "";

const apiClient = axios.create({
  baseURL: API_BASE_URL,
  withCredentials: true,
});

let refreshInFlight = null;
let csrfInFlight = null;

const CSRF_COOKIE_NAME = "nexera-csrf-token";
const CSRF_HEADER_NAME = "X-CSRF-Token";
const PUBLIC_AUTH_BASE = "/public/api/v1";
const CSRF_ENDPOINT = `${PUBLIC_AUTH_BASE}/security/csrf`;
const stateChangingMethods = new Set(["POST", "PUT", "PATCH", "DELETE"]);

const authRetryExclusionSuffixes = [
  `${PUBLIC_AUTH_BASE}/sessions/login`,
  `${PUBLIC_AUTH_BASE}/sessions/login/otp/request`,
  `${PUBLIC_AUTH_BASE}/sessions/login/otp/verify`,
  `${PUBLIC_AUTH_BASE}/users/signup`,
  `${PUBLIC_AUTH_BASE}/users/signup/verify`,
  `${PUBLIC_AUTH_BASE}/users/signup/resend-otp`,
  `${PUBLIC_AUTH_BASE}/users/password/forgot`,
  `${PUBLIC_AUTH_BASE}/users/password/reset`,
  `${PUBLIC_AUTH_BASE}/users/password/change`,
  `${PUBLIC_AUTH_BASE}/users/email-change/request`,
  `${PUBLIC_AUTH_BASE}/users/email-change/verify`,
  `${PUBLIC_AUTH_BASE}/users/email-change/otp/request`,
  `${PUBLIC_AUTH_BASE}/users/email-change/otp/verify`,
  `${PUBLIC_AUTH_BASE}/users/me/delete-request`,
  `${PUBLIC_AUTH_BASE}/users/me/delete-request/otp/request`,
  `${PUBLIC_AUTH_BASE}/users/me/delete-request/otp/verify`,
  "/api/developer/sessions/login",
  "/api/developer/sessions/login/otp/request",
  "/api/developer/sessions/login/otp/verify",
  "/api/developer/signup/request",
  "/api/developer/signup/verify",
  "/api/developer/signup/resend-otp",
  "/api/developer/me/email-change/request",
  "/api/developer/me/email-change/verify",
  "/api/developer/me/email-change/otp/request",
  "/api/developer/me/email-change/otp/verify",
  "/api/developer/me/password/change",
  "/api/developer/me/delete-request",
  "/api/developer/me/delete-request/otp/request",
  "/api/developer/me/delete-request/otp/verify",
  "/api/admin/sessions/login",
  "/api/admin/sessions/login/otp/request",
  "/api/admin/sessions/login/otp/verify",
  `${PUBLIC_AUTH_BASE}/tokens/refresh`,
];

function resolveRequestPath(url) {
  if (!url || typeof url !== "string") {
    return "";
  }

  try {
    const baseUrl =
      API_BASE_URL ||
      (typeof window !== "undefined" && window.location?.origin ? window.location.origin : "http://localhost");
    return new URL(url, baseUrl).pathname;
  } catch (error) {
    return url.split("?")[0];
  }
}

function isStateChangingRequest(method) {
  return stateChangingMethods.has(String(method || "GET").toUpperCase());
}

function readCookie(name) {
  if (typeof document === "undefined") {
    return null;
  }

  const escapedName = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = document.cookie.match(new RegExp(`(?:^|; )${escapedName}=([^;]*)`));

  if (!match) {
    return null;
  }

  try {
    return decodeURIComponent(match[1]);
  } catch (error) {
    return match[1];
  }
}

function getCsrfTokenFromResponse(data) {
  return data?.data?.csrfToken || data?.data?.csrf_token || data?.csrfToken || data?.csrf_token || null;
}

export async function fetchCsrfToken({ force = false } = {}) {
  if (!force) {
    const existingToken = readCookie(CSRF_COOKIE_NAME);
    if (existingToken) {
      return existingToken;
    }
  }

  csrfInFlight =
    csrfInFlight ||
    apiClient
      .get(CSRF_ENDPOINT, { skipCsrf: true })
      .then((response) => getCsrfTokenFromResponse(response.data) || readCookie(CSRF_COOKIE_NAME))
      .finally(() => {
        csrfInFlight = null;
      });

  return csrfInFlight;
}

function isCsrfProtectedRequest(config = {}) {
  if (config.skipCsrf || !isStateChangingRequest(config.method)) {
    return false;
  }

  return resolveRequestPath(config.url) !== CSRF_ENDPOINT;
}

function isCsrfError(error) {
  const data = error.response?.data || {};
  return (
    error.response?.status === 403 &&
    (data.code === "csrf_required" ||
      data.code === "csrf_invalid" ||
      data.error === "CSRF token required." ||
      data.error === "CSRF token invalid.")
  );
}

apiClient.interceptors.request.use(async (config) => {
  if (!isCsrfProtectedRequest(config)) {
    return config;
  }

  const csrfToken = await fetchCsrfToken();

  if (csrfToken) {
    config.headers = config.headers || {};
    config.headers[CSRF_HEADER_NAME] = csrfToken;
  }

  return config;
});

apiClient.interceptors.response.use(
  (response) => response,
  async (error) => {
    const originalRequest = error.config || {};
    const status = error.response?.status;
    const requestPath = resolveRequestPath(originalRequest.url);

    if (
      isCsrfError(error) &&
      !originalRequest._retryCsrf &&
      requestPath !== CSRF_ENDPOINT
    ) {
      originalRequest._retryCsrf = true;

      try {
        await fetchCsrfToken({ force: true });
        return apiClient(originalRequest);
      } catch (csrfError) {
        return Promise.reject(csrfError);
      }
    }

    if (
      status === 401 &&
      !originalRequest._retry &&
      !authRetryExclusionSuffixes.some((suffix) => requestPath.endsWith(suffix))
    ) {
      originalRequest._retry = true;

      try {
        refreshInFlight =
          refreshInFlight ||
          apiClient.post(`${PUBLIC_AUTH_BASE}/tokens/refresh`).finally(() => {
            refreshInFlight = null;
          });

        await refreshInFlight;
        return apiClient(originalRequest);
      } catch (refreshError) {
        return Promise.reject(refreshError);
      }
    }

    return Promise.reject(error);
  }
);

export default apiClient;
