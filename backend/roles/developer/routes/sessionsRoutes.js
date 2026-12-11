const express = require("express");
const { param } = require("express-validator");
const validate = require("../../../middleware/validate");
const {
  listSessionsForUser,
  getSessionById,
  getSessionByPublicId,
  recordAuditLog,
} = require("../../../services/authService");
const {
  revokeSession,
} = require("../../../services/authService");
const {
  revokeTokensForSession,
} = require("../../../services/refreshTokenService");
const { clearAuthCookies } = require("../../../utils/cookies");
const { normalizePublicSessionId } = require("../../../utils/publicIds");

const router = express.Router();

function parseLegacySessionId(value) {
  const normalized = String(value || "").trim();
  if (!/^[1-9]\d*$/.test(normalized)) {
    return null;
  }
  return Number(normalized);
}

async function resolveOwnedSessionRef(sessionRef, req) {
  const publicSessionId = normalizePublicSessionId(sessionRef);
  const session = publicSessionId
    ? await getSessionByPublicId(publicSessionId)
    : await getSessionById(parseLegacySessionId(sessionRef));

  if (!session || session.user_role !== "developer" || Number(session.user_id) !== Number(req.auth.userId)) {
    return null;
  }

  return session;
}

function serializeDeveloperSession(session, req) {
  const publicSessionId = session.public_session_id || null;

  return {
    publicSessionId,
    public_session_id: publicSessionId,
    loginMethod: session.login_method,
    login_method: session.login_method,
    status: session.status,
    platform: session.platform || null,
    ipAddress: session.ip_address || null,
    ip_address: session.ip_address || null,
    userAgent: session.user_agent || null,
    user_agent: session.user_agent || null,
    appName: session.app_name || null,
    app_name: session.app_name || null,
    createdAt: session.created_at,
    created_at: session.created_at,
    lastUsedAt: session.last_used_at,
    last_used_at: session.last_used_at,
    expiresAt: session.expires_at,
    expires_at: session.expires_at,
    revokedAt: session.revoked_at,
    revoked_at: session.revoked_at,
    isCurrent: Number(session.session_id) === Number(req.auth.sessionId),
  };
}

router.get("/", async (req, res, next) => {
  try {
    const sessions = await listSessionsForUser({
      role: "developer",
      userId: req.auth.userId,
      limit: 100,
    });

    res.json({
      sessions: sessions.map((session) => serializeDeveloperSession(session, req)),
    });
  } catch (error) {
    next(error);
  }
});

router.post(
  "/:sessionRef/revoke",
  validate([param("sessionRef").isString().trim().notEmpty().withMessage("Valid session reference is required.")]),
  async (req, res, next) => {
    try {
      const session = await resolveOwnedSessionRef(req.params.sessionRef, req);
      if (!session) {
        return res.status(404).json({ error: "Session not found." });
      }

      await revokeSession(session.session_id, {
        reasonCode: "admin_action",
        reasonDetail: "developer_session_revoke",
      });
      await revokeTokensForSession(session.session_id, {
        reasonCode: "admin_action",
        reasonDetail: "developer_session_revoke",
      });

      if (Number(session.session_id) === Number(req.auth.sessionId)) {
        clearAuthCookies(res);
      }

      await recordAuditLog({
        tenantId: req.auth.tenantId || null,
        appId: session.app_id || null,
        actorRole: "developer",
        actorId: req.auth.userId,
        eventType: "developer.session_revoked",
        meta: { publicSessionId: session.public_session_id || null },
        ipAddress: req.ip,
        userAgent: req.get("user-agent"),
      });

      res.json({ message: "Session revoked successfully." });
    } catch (error) {
      next(error);
    }
  }
);

module.exports = router;
