import apiClient from "./apiClient";

const PUBLIC_AUTH_BASE = "/public/api/v1";
const DEVELOPER_AUTH_BASE = "/api/developer";
const PLATFORM_ADMIN_AUTH_BASE = "/api/admin";

function normalizeAuthResponse(data) {
  if (!data || typeof data !== "object") {
    return data;
  }

  const payload = data.data && typeof data.data === "object" && !Array.isArray(data.data) ? data.data : data;
  const authMode = payload.authMode || payload.auth_mode || null;
  const rawTokens = payload.tokens || {};
  const accessToken =
    rawTokens.accessToken ?? rawTokens.access_token ?? payload.accessToken ?? payload.access_token ?? null;
  const idToken = rawTokens.idToken ?? rawTokens.id_token ?? payload.idToken ?? payload.id_token ?? null;
  const refreshToken =
    rawTokens.refreshToken ?? rawTokens.refresh_token ?? payload.refreshToken ?? payload.refresh_token ?? null;
  const session = payload.session
    ? {
        ...payload.session,
        sessionId:
          payload.session.sessionId ?? payload.session.session_id ?? payload.sessionId ?? payload.session_id ?? null,
        session_id:
          payload.session.session_id ?? payload.session.sessionId ?? payload.sessionId ?? payload.session_id ?? null,
      }
    : payload.sessionId || payload.session_id
      ? {
          sessionId: payload.sessionId ?? payload.session_id,
          session_id: payload.session_id ?? payload.sessionId,
        }
      : null;

  return {
    ...data,
    ...payload,
    authMode,
    auth_mode: authMode,
    session,
    tokens: {
      ...rawTokens,
      accessToken,
      access_token: accessToken,
      idToken,
      id_token: idToken,
      refreshToken,
      refresh_token: refreshToken,
      refreshTokenDelivery:
        rawTokens.refreshTokenDelivery ?? rawTokens.refresh_token_delivery ?? payload.refreshTokenDelivery ?? null,
      refresh_token_delivery:
        rawTokens.refresh_token_delivery ?? rawTokens.refreshTokenDelivery ?? payload.refreshTokenDelivery ?? null,
    },
    accessToken,
    access_token: accessToken,
    idToken,
    id_token: idToken,
    refreshToken,
    refresh_token: refreshToken,
    integration: payload.integration || null,
  };
}

const authService = {
  async developerLogin(payload) {
    const { data } = await apiClient.post(`${DEVELOPER_AUTH_BASE}/sessions/login`, payload);
    return normalizeAuthResponse(data);
  },

  async adminLogin(payload) {
    const { data } = await apiClient.post(`${PLATFORM_ADMIN_AUTH_BASE}/sessions/login`, payload);
    return normalizeAuthResponse(data);
  },

  async tenantLogin(payload) {
    const { data } = await apiClient.post(`${PUBLIC_AUTH_BASE}/sessions/login`, payload);
    return normalizeAuthResponse(data);
  },

  async requestLoginOtp(payload) {
    const routeBase = payload?.role === "admin" ? PLATFORM_ADMIN_AUTH_BASE : DEVELOPER_AUTH_BASE;
    const { data } = await apiClient.post(`${routeBase}/sessions/login/otp/request`, payload);
    return data;
  },

  async verifyLoginOtp(payload) {
    const routeBase = payload?.role === "admin" ? PLATFORM_ADMIN_AUTH_BASE : DEVELOPER_AUTH_BASE;
    const { data } = await apiClient.post(`${routeBase}/sessions/login/otp/verify`, payload);
    return normalizeAuthResponse(data);
  },

  async requestTenantLoginOtp(payload) {
    const { data } = await apiClient.post(`${PUBLIC_AUTH_BASE}/sessions/login/otp/request`, payload);
    return data;
  },

  async verifyTenantLoginOtp(payload) {
    const { data } = await apiClient.post(`${PUBLIC_AUTH_BASE}/sessions/login/otp/verify`, payload);
    return normalizeAuthResponse(data);
  },

  async signup(payload) {
    const { data } = await apiClient.post(`${DEVELOPER_AUTH_BASE}/signup/request`, payload);
    return normalizeAuthResponse(data);
  },

  async tenantSignup(payload) {
    const { data } = await apiClient.post(`${PUBLIC_AUTH_BASE}/users/signup`, payload);
    return normalizeAuthResponse(data);
  },

  async tenantSignupVerify(payload) {
    const { data } = await apiClient.post(`${PUBLIC_AUTH_BASE}/users/signup/verify`, payload);
    return normalizeAuthResponse(data);
  },

  async resendTenantSignupOtp(payload) {
    const { data } = await apiClient.post(`${PUBLIC_AUTH_BASE}/users/signup/resend-otp`, payload);
    return data;
  },

  async verifyEmail(payload) {
    const { data } = await apiClient.post(`${DEVELOPER_AUTH_BASE}/signup/verify`, payload);
    return normalizeAuthResponse(data);
  },

  async resendVerificationEmail(payload) {
    const { data } = await apiClient.post(`${DEVELOPER_AUTH_BASE}/signup/resend-otp`, payload);
    return data;
  },

  async requestPasswordReset(payload) {
    const { data } = await apiClient.post(`${PUBLIC_AUTH_BASE}/users/password/forgot`, payload);
    return data;
  },

  async resetPassword(payload) {
    const { data } = await apiClient.post(`${PUBLIC_AUTH_BASE}/users/password/reset`, payload);
    return data;
  },

  async requestChangeEmail(payload) {
    const { data } = await apiClient.post(`${DEVELOPER_AUTH_BASE}/me/email-change/request`, payload);
    return data;
  },

  async verifyChangeEmail(payload) {
    const { data } = await apiClient.post(`${DEVELOPER_AUTH_BASE}/me/email-change/verify`, payload);
    return data;
  },

  async requestChangeEmailOtp(payload) {
    const { data } = await apiClient.post(`${DEVELOPER_AUTH_BASE}/me/email-change/otp/request`, payload);
    return data;
  },

  async verifyChangeEmailOtp(payload) {
    const { data } = await apiClient.post(`${DEVELOPER_AUTH_BASE}/me/email-change/otp/verify`, payload);
    return data;
  },

  async requestTenantChangeEmail(payload) {
    const { data } = await apiClient.post(`${DEVELOPER_AUTH_BASE}/me/email-change/request`, payload);
    return data;
  },

  async verifyTenantChangeEmail(payload) {
    const { data } = await apiClient.post(`${DEVELOPER_AUTH_BASE}/me/email-change/verify`, payload);
    return data;
  },

  async requestTenantChangeEmailOtp(payload) {
    const { data } = await apiClient.post(`${DEVELOPER_AUTH_BASE}/me/email-change/otp/request`, payload);
    return data;
  },

  async verifyTenantChangeEmailOtp(payload) {
    const { data } = await apiClient.post(`${DEVELOPER_AUTH_BASE}/me/email-change/otp/verify`, payload);
    return data;
  },

  async changePassword(payload) {
    const { data } = await apiClient.post(`${DEVELOPER_AUTH_BASE}/me/password/change`, payload);
    return data;
  },

  async deleteAccount(payload) {
    const { data } = await apiClient.delete(`${DEVELOPER_AUTH_BASE}/me/delete-request`, { data: payload });
    return data;
  },

  async requestDeleteAccountOtp(payload) {
    const { data } = await apiClient.post(`${DEVELOPER_AUTH_BASE}/me/delete-request/otp/request`, payload);
    return data;
  },

  async verifyDeleteAccountOtp(payload) {
    const { data } = await apiClient.post(`${DEVELOPER_AUTH_BASE}/me/delete-request/otp/verify`, payload);
    return data;
  },

  async me() {
    const { data } = await apiClient.get(`${PUBLIC_AUTH_BASE}/users/me`);
    return normalizeAuthResponse(data);
  },

  async logout() {
    const { data } = await apiClient.post(`${PUBLIC_AUTH_BASE}/sessions/logout`);
    return data;
  },
};

export { normalizeAuthResponse };
export default authService;
