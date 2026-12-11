const express = require("express");
const { param } = require("express-validator");
const validate = require("../../../middleware/validate");
const {
  getSessionById,
  recordAuditLog,
  revokeSession,
} = require("../../../services/authService");
const {
  revokeTokensForSession,
} = require("../../../services/refreshTokenService");
const { clearAuthCookies } = require("../../../utils/cookies");

const router = express.Router();

router.post(
  "/:sessionId/revoke",
  validate([param("sessionId").isInt({ min: 1 }).withMessage("Valid session id is required.")]),
  async (req, res, next) => {
    try {
      const session = await getSessionById(req.params.sessionId);

      if (!session) {
        return res.status(404).json({ error: "Session not found." });
      }

      await revokeSession(session.session_id, {
        reasonCode: "admin_action",
        reasonDetail: "admin_session_revoke",
      });
      await revokeTokensForSession(session.session_id, {
        reasonCode: "admin_action",
        reasonDetail: "admin_session_revoke",
      });

      if (Number(session.session_id) === Number(req.auth.sessionId)) {
        clearAuthCookies(res);
      }

      await recordAuditLog({
        tenantId: session.tenant_id || null,
        appId: session.app_id || null,
        actorRole: "admin",
        actorId: req.auth.userId,
        eventType: "admin.session_revoked",
        meta: {
          sessionId: session.session_id,
          userRole: session.user_role,
          userId: session.user_id,
        },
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
