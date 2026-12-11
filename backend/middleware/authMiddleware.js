const pool = require("../config/db");
const { COOKIE_NAMES } = require("../config/constants");
const { updateSessionLastUsed } = require("../services/authService");
const { verifyAccessToken } = require("../services/tokenService");
const { recordUsageEvent } = require("../services/usageEventService");
const { isSandboxDatabase } = require("../utils/databaseEnvironment");
const { canRecoverOverdueBilling } = require("../utils/billingRecovery");

function getBillingProfileSelectSql() {
  return isSandboxDatabase()
    ? "NULL AS billing_status, 'none' AS billing_service_stop_reason"
    : "tb.billing_status, tb.service_stop_reason AS billing_service_stop_reason";
}

function getBillingProfileJoinSql() {
  return isSandboxDatabase() ? "" : "LEFT JOIN TenantBillingProfiles tb ON tb.tenant_id = s.tenant_id";
}

async function authenticate(req, res, next, allowBillingRecovery = false) {
  const token = req.cookies?.[COOKIE_NAMES.access];

  if (!token) {
    return res.status(401).json({ error: "Authentication required." });
  }

  try {
    const decoded = await verifyAccessToken(token);
    const endpointKey = `${String(req.method || "GET").toUpperCase()} ${String(req.baseUrl || "")}${String(req.path || req.originalUrl || "").split("?")[0]}`;
    const requestId = String(req.get("x-request-id") || req.get("idempotency-key") || req.get("x-idempotency-key") || "").trim();

    const [sessions] = await pool.execute(
      `SELECT s.session_id, s.public_session_id, s.status, s.expires_at, s.tenant_role_id, s.user_role, s.user_id,
              s.tenant_id, s.app_id,
              a.status AS app_status,
              a.setup_status AS app_setup_status,
              a.service_status AS app_service_status,
              t.status AS tenant_status,
              t.account_status AS tenant_account_status,
              t.service_status AS tenant_service_status,
              t.service_stop_reason AS tenant_service_stop_reason,
              ${getBillingProfileSelectSql()},
              tr.status AS role_status,
              tr.role_code,
              u.account_status AS user_status
       FROM Sessions s
       LEFT JOIN Applications a ON a.app_id = s.app_id
       LEFT JOIN Tenants t ON t.tenant_id = s.tenant_id
       ${getBillingProfileJoinSql()}
       LEFT JOIN TenantRoles tr ON tr.tenant_role_id = s.tenant_role_id
       LEFT JOIN TenantUsers u ON u.tenant_user_id = s.user_id AND s.user_role = 'tenant_user'
       INNER JOIN IssuedTokens it ON it.session_id = s.session_id AND it.jti = ? AND it.status = 'active'
       WHERE (s.public_session_id = ? OR s.session_id = ?) AND s.user_role = ?
       LIMIT 1`,
      [decoded.jti, decoded.publicSessionId || decoded.public_session_id || null, decoded.sessionId || decoded.session_id || null, decoded.role]
    );

    if (!sessions.length || sessions[0].status !== "active") {
      return res.status(401).json({ error: "Session is no longer active." });
    }

    const session = sessions[0];
    const billingRecoveryOnly = allowBillingRecovery && canRecoverOverdueBilling(session);
    if (decoded.tenantRoleId != null && String(decoded.tenantRoleId) !== String(session.tenant_role_id || "")) {
      return res.status(401).json({ error: "Session is no longer active." });
    }

    if (session.app_status && session.app_status !== "active") {
      return res.status(403).json({ error: "This application is disabled." });
    }

    if (session.app_setup_status && session.app_setup_status !== "active") {
      return res.status(403).json({ error: "This application is not active yet." });
    }

    if (session.app_service_status === "stopped") {
      return res.status(402).json({ error: "This application is temporarily suspended for billing." });
    }

    if (session.app_service_status && session.app_service_status !== "active") {
      return res.status(403).json({ error: "This application service is not active." });
    }

    if (session.tenant_status && session.tenant_status !== "active") {
      return res.status(403).json({ error: "This tenant is disabled." });
    }

    if (session.tenant_account_status === "suspended") {
      return res.status(403).json({ error: "This tenant account has been suspended." });
    }

    if (session.tenant_account_status && session.tenant_account_status !== "active") {
      return res.status(403).json({ error: "This tenant account is not active." });
    }

    if (!billingRecoveryOnly && session.tenant_service_status === "stopped") {
      return res.status(402).json({ error: "This tenant service is temporarily suspended." });
    }

    if (!billingRecoveryOnly && session.tenant_service_status && session.tenant_service_status !== "active") {
      return res.status(403).json({ error: "This tenant service is not active." });
    }

    if (!billingRecoveryOnly && session.billing_status && session.billing_status !== "active") {
      return res.status(402).json({
        error:
          session.billing_service_stop_reason === "overdue_invoice"
            ? "This tenant service is suspended for an overdue invoice."
            : "This tenant billing profile is not active.",
      });
    }

    if (session.user_role === "tenant_user") {
      if (!session.role_status || session.role_status !== "active") {
        return res.status(403).json({ error: "This role is disabled." });
      }

      if (!session.user_status || session.user_status !== "active") {
        return res.status(403).json({ error: "This account is not active." });
      }
    }

    if (session.expires_at && new Date(session.expires_at).getTime() <= Date.now()) {
      await pool.execute(
        `UPDATE Sessions
         SET status = 'expired',
             revoked_at = NOW()
         WHERE session_id = ? AND status = 'active'`,
        [session.session_id]
      );

      return res.status(401).json({ error: "Session has expired." });
    }

    await updateSessionLastUsed(session.session_id);

    req.auth = {
      ...decoded,
      userId: session.user_id,
      tenantId: session.tenant_id || null,
      appId: session.app_id || null,
      tenantRoleId: session.tenant_role_id || null,
      sessionId: session.session_id,
      publicSessionId: session.public_session_id || null,
      roleCode: session.role_code || decoded.roleCode || null,
      billingRecoveryOnly,
    };

    const usageTenantId = session.tenant_id || decoded.tenantId || null;
    const usageAppId = session.app_id || decoded.appId || null;
    if (usageTenantId && usageAppId && requestId) {
      void recordUsageEvent({
        tenantId: usageTenantId,
        appId: usageAppId,
        tenantRoleId: session.tenant_role_id || decoded.tenantRoleId || null,
        tenantUserId: session.user_role === "tenant_user" ? session.user_id : null,
        eventType: "http.protected_request",
        endpointKey,
        idempotencyKey: [
          "http",
          usageTenantId,
          usageAppId,
          session.tenant_role_id || decoded.tenantRoleId || "global",
          endpointKey,
          requestId,
        ].join(":"),
        meta: {
          method: req.method,
          path: req.originalUrl || req.url,
          success: true,
          requestId,
        },
      }).catch(() => {});
    }

    next();
  } catch (error) {
    return res.status(401).json({ error: "Invalid or expired token." });
  }
}

function authMiddleware(req, res, next) {
  return authenticate(req, res, next);
}

function authDeveloperConsole(req, res, next) {
  const invoiceRead = req.method === "GET" && /^\/billing\/invoices(?:\/[1-9]\d*)?$/.test(req.path);
  const invoicePayment = req.method === "POST" && /^\/billing\/invoices\/[1-9]\d*\/payment\/(order|verify)$/.test(req.path);
  return authenticate(req, res, next, invoiceRead || invoicePayment);
}

function authWithBillingRecovery(req, res, next) {
  return authenticate(req, res, next, true);
}

module.exports = authMiddleware;
module.exports.authDeveloperConsole = authDeveloperConsole;
module.exports.authWithBillingRecovery = authWithBillingRecovery;
