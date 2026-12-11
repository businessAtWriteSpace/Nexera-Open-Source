const express = require("express");
const { body, param } = require("express-validator");
const pool = require("../../../config/db");
const validate = require("../../../middleware/validate");
const { recordAuditLog } = require("../../../services/authService");
const { revokeAllForUser } = require("../../../services/refreshTokenService");
const {
  emitRevocationEvent,
  mapUserStatusToRevocationEventType,
} = require("../../../services/revocationService");
const {
  createTenantUser,
  findTenantUserById,
  listTenantUsers,
} = require("../../../services/tenantAccessService");

const router = express.Router({ mergeParams: true });
const TENANT_USER_STATUSES = ["active", "suspended", "disabled", "banned", "deleted", "locked"];

async function getOwnedApplication(appId, tenantId) {
  const [rows] = await pool.execute(
    `SELECT app_id, tenant_id, name, status
     FROM Applications
     WHERE app_id = ? AND tenant_id = ?
     LIMIT 1`,
    [appId, tenantId]
  );

  return rows[0] || null;
}

router.get("/", async (req, res, next) => {
  try {
    const app = await getOwnedApplication(req.params.appId, req.auth.tenantId);
    if (!app) {
      return res.status(404).json({ error: "Application not found." });
    }

    const users = await listTenantUsers({
      tenantId: req.auth.tenantId,
      appId: req.params.appId,
      roleCode: typeof req.query.roleCode === "string" ? req.query.roleCode : null,
    });

    return res.json({ users });
  } catch (error) {
    return next(error);
  }
});

router.post(
  "/",
  validate([
    body("roleCode")
      .isString()
      .trim()
      .matches(/^[A-Za-z0-9]+$/)
      .withMessage("Role code must be alphanumeric."),
    body("email").isEmail().withMessage("Valid email is required."),
    body("password")
      .isString()
      .isLength({ min: 8, max: 128 })
      .withMessage("Password is required."),
    body("name").optional().isString().trim().isLength({ min: 2, max: 255 }),
  ]),
  async (req, res, next) => {
    try {
      const app = await getOwnedApplication(req.params.appId, req.auth.tenantId);
      if (!app) {
        return res.status(404).json({ error: "Application not found." });
      }

      if (app.status !== "active") {
        return res.status(403).json({ error: "This application is disabled." });
      }

      const user = await createTenantUser({
        tenantId: req.auth.tenantId,
        appId: req.params.appId,
        roleCode: req.body.roleCode,
        email: req.body.email,
        password: req.body.password,
        name: req.body.name || null,
      });

      await recordAuditLog({
        tenantId: req.auth.tenantId,
        appId: req.params.appId,
        actorRole: "developer",
        actorId: req.auth.userId,
        eventType: "developer.tenant_user_created",
        meta: {
          tenantUserId: user.tenantUserId,
          roleCode: user.roleCode,
          email: user.email,
        },
        ipAddress: req.ip,
        userAgent: req.get("user-agent"),
      });

      return res.status(201).json({
        message: "Tenant user created successfully.",
        user,
      });
    } catch (error) {
      if (error.code === "ER_DUP_ENTRY") {
        return res.status(409).json({ error: "A user with this email already exists for this role and application." });
      }

      if (error.message === "Tenant role not found.") {
        return res.status(404).json({ error: "Role not found." });
      }

      if (error.message === "Tenant role is not active.") {
        return res.status(403).json({ error: "This role is not active." });
      }

      return next(error);
    }
  }
);

router.patch(
  "/:tenantUserId/status",
  validate([
    param("tenantUserId").isInt({ min: 1 }).withMessage("Valid tenant user id is required."),
    body("status").isIn(TENANT_USER_STATUSES).withMessage("Invalid tenant user status."),
    body("reason").optional({ values: "falsy" }).isString().trim().isLength({ max: 190 }),
  ]),
  async (req, res, next) => {
    try {
      const app = await getOwnedApplication(req.params.appId, req.auth.tenantId);
      if (!app) {
        return res.status(404).json({ error: "Application not found." });
      }

      const tenantUser = await findTenantUserById(req.params.tenantUserId);
      if (
        !tenantUser ||
        Number(tenantUser.tenant_id) !== Number(req.auth.tenantId) ||
        Number(tenantUser.app_id) !== Number(req.params.appId)
      ) {
        return res.status(404).json({ error: "Tenant user not found." });
      }

      const nextStatus = String(req.body.status || "").trim().toLowerCase();
      const reason = typeof req.body.reason === "string" && req.body.reason.trim() ? req.body.reason.trim() : null;

      await pool.execute(
        `UPDATE TenantUsers
         SET account_status = ?,
             status_changed_at = NOW(),
             status_reason = ?
         WHERE tenant_user_id = ?
           AND tenant_id = ?
           AND app_id = ?`,
        [nextStatus, reason, req.params.tenantUserId, req.auth.tenantId, req.params.appId]
      );

      const eventType = mapUserStatusToRevocationEventType(nextStatus);
      if (eventType) {
        await revokeAllForUser({
          role: "tenant_user",
          userId: req.params.tenantUserId,
          reasonCode: eventType,
          reasonDetail: reason,
          meta: {
            previousStatus: tenantUser.account_status,
            nextStatus,
          },
        });

        await emitRevocationEvent({
          tenantId: req.auth.tenantId,
          appId: req.params.appId,
          tenantRoleId: tenantUser.tenant_role_id,
          tenantUserId: req.params.tenantUserId,
          eventType,
          reasonCode: eventType,
          reasonDetail: reason,
          meta: {
            previousStatus: tenantUser.account_status,
            nextStatus,
            email: tenantUser.email,
            roleCode: tenantUser.role_code,
          },
        });
      }

      const updatedUser = await findTenantUserById(req.params.tenantUserId);

      await recordAuditLog({
        tenantId: req.auth.tenantId,
        appId: req.params.appId,
        actorRole: "developer",
        actorId: req.auth.userId,
        eventType: "developer.tenant_user_status_updated",
        meta: {
          tenantUserId: Number(req.params.tenantUserId),
          previousStatus: tenantUser.account_status,
          nextStatus,
          reason,
        },
        ipAddress: req.ip,
        userAgent: req.get("user-agent"),
      });

      return res.json({
        message: "Tenant user status updated successfully.",
        user: updatedUser,
      });
    } catch (error) {
      return next(error);
    }
  }
);

module.exports = router;
