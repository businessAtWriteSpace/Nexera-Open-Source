const express = require("express");
const { body, param } = require("express-validator");
const pool = require("../../../config/db");
const validate = require("../../../middleware/validate");
const { recordAuditLog } = require("../../../services/authService");
const { revokeAllForTenant } = require("../../../services/refreshTokenService");
const {
  emitRevocationEvent,
  mapTenantStatusToRevocationEventType,
} = require("../../../services/revocationService");

const router = express.Router();
const TENANT_STATUS_ACTIONS = ["active", "suspended", "disabled", "service_stopped"];

function resolveTenantStatusUpdate(status) {
  if (status === "active") {
    return {
      status: "active",
      accountStatus: "active",
      serviceStatus: "active",
      serviceStopReason: "none",
    };
  }

  if (status === "disabled") {
    return {
      status: "disabled",
      accountStatus: "disabled",
      serviceStatus: null,
      serviceStopReason: null,
    };
  }

  if (status === "suspended") {
    return {
      status: "active",
      accountStatus: "suspended",
      serviceStatus: null,
      serviceStopReason: null,
    };
  }

  return {
    status: null,
    accountStatus: null,
    serviceStatus: "stopped",
    serviceStopReason: "admin",
  };
}

router.patch(
  "/:tenantId/status",
  validate([
    param("tenantId").isInt({ min: 1 }).withMessage("Valid tenant id is required."),
    body("status").isIn(TENANT_STATUS_ACTIONS).withMessage("Invalid tenant status action."),
    body("reason").optional({ values: "falsy" }).isString().trim().isLength({ max: 190 }),
  ]),
  async (req, res, next) => {
    try {
      const [tenantRows] = await pool.execute(
        `SELECT tenant_id, name, status, account_status, service_status, service_stop_reason
         FROM Tenants
         WHERE tenant_id = ?
         LIMIT 1`,
        [req.params.tenantId]
      );

      const tenant = tenantRows[0] || null;
      if (!tenant) {
        return res.status(404).json({ error: "Tenant not found." });
      }

      const requestedStatus = String(req.body.status || "").trim().toLowerCase();
      const reason = typeof req.body.reason === "string" && req.body.reason.trim() ? req.body.reason.trim() : null;
      const updates = resolveTenantStatusUpdate(requestedStatus);
      const setClauses = [];
      const values = [];

      if (updates.status) {
        setClauses.push("status = ?");
        values.push(updates.status);
      }

      if (updates.accountStatus) {
        setClauses.push("account_status = ?");
        values.push(updates.accountStatus);
      }

      if (updates.serviceStatus) {
        setClauses.push("service_status = ?");
        values.push(updates.serviceStatus);
        setClauses.push("service_stopped_at = NOW()");
        setClauses.push("service_stop_reason = ?");
        values.push(updates.serviceStopReason);
      } else if (requestedStatus === "active") {
        setClauses.push("service_stopped_at = NULL");
        setClauses.push("service_stop_reason = ?");
        values.push("none");
      }

      values.push(req.params.tenantId);

      await pool.execute(
        `UPDATE Tenants
         SET ${setClauses.join(", ")}
         WHERE tenant_id = ?`,
        values
      );

      const eventType = mapTenantStatusToRevocationEventType(requestedStatus);
      if (eventType) {
        await revokeAllForTenant({
          tenantId: req.params.tenantId,
          reasonCode: eventType,
          reasonDetail: reason,
          meta: {
            previousStatus: tenant.status,
            previousAccountStatus: tenant.account_status,
            previousServiceStatus: tenant.service_status,
          },
        });

        await emitRevocationEvent({
          tenantId: req.params.tenantId,
          eventType,
          reasonCode: eventType,
          reasonDetail: reason,
          meta: {
            tenantName: tenant.name,
            previousStatus: tenant.status,
            previousAccountStatus: tenant.account_status,
            previousServiceStatus: tenant.service_status,
          },
        });
      }

      const [updatedRows] = await pool.execute(
        `SELECT tenant_id, name, status, account_status, service_status, service_stop_reason
         FROM Tenants
         WHERE tenant_id = ?
         LIMIT 1`,
        [req.params.tenantId]
      );

      await recordAuditLog({
        tenantId: req.params.tenantId,
        actorRole: "admin",
        actorId: req.auth.userId,
        eventType: "admin.tenant_status_updated",
        meta: {
          previousStatus: tenant.status,
          previousAccountStatus: tenant.account_status,
          previousServiceStatus: tenant.service_status,
          requestedStatus,
          reason,
        },
        ipAddress: req.ip,
        userAgent: req.get("user-agent"),
      });

      return res.json({
        message: "Tenant status updated successfully.",
        tenant: updatedRows[0] || null,
      });
    } catch (error) {
      return next(error);
    }
  }
);

module.exports = router;
