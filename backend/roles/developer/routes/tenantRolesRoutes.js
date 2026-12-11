const express = require("express");
const { body, param } = require("express-validator");
const pool = require("../../../config/db");
const validate = require("../../../middleware/validate");
const { recordAuditLog } = require("../../../services/authService");
const { revokeAllForTenantRole } = require("../../../services/refreshTokenService");
const { emitRevocationEvent } = require("../../../services/revocationService");
const {
  createTenantRole,
  deleteTenantRole,
  getTenantRoleByPublicId,
  listTenantRoles,
  getTenantRoleById,
  updateTenantRole,
} = require("../../../services/tenantAccessService");

const router = express.Router({ mergeParams: true });

async function getOwnedApplication(appId, tenantId) {
  const [rows] = await pool.execute(
    `SELECT app_id, tenant_id, name, status, supports_web, supports_mobile
     FROM Applications
     WHERE app_id = ? AND tenant_id = ?
     LIMIT 1`,
    [appId, tenantId]
  );

  return rows[0] || null;
}

async function resolveOwnedRoleRef({ tenantId, appId, roleRef }) {
  const normalizedRoleRef = String(roleRef || "").trim();
  if (!normalizedRoleRef) {
    return null;
  }

  const role = /^\d+$/.test(normalizedRoleRef)
    ? await getTenantRoleById(normalizedRoleRef)
    : await getTenantRoleByPublicId({ tenantId, appId, publicRoleId: normalizedRoleRef });

  if (
    !role ||
    Number(role.tenant_id) !== Number(tenantId) ||
    Number(role.app_id) !== Number(appId)
  ) {
    return null;
  }

  return role;
}

function serializeTenantRole(role) {
  if (!role) {
    return null;
  }

  return {
    publicRoleId: role.publicRoleId || role.public_role_id || null,
    public_role_id: role.publicRoleId || role.public_role_id || null,
    roleName: role.roleName || role.role_name || "",
    role_name: role.roleName || role.role_name || "",
    status: role.status || "active",
    permissions: role.permissions || null,
    permissionsJson: role.permissionsJson || role.permissions_json || null,
    permissions_json: role.permissionsJson || role.permissions_json || null,
    webSessionTimeoutValue: role.webSessionTimeoutValue ?? role.web_session_timeout_value ?? 10,
    web_session_timeout_value: role.webSessionTimeoutValue ?? role.web_session_timeout_value ?? 10,
    webSessionTimeoutUnit: role.webSessionTimeoutUnit || role.web_session_timeout_unit || "hours",
    web_session_timeout_unit: role.webSessionTimeoutUnit || role.web_session_timeout_unit || "hours",
    mobileSessionTimeoutValue: role.mobileSessionTimeoutValue ?? role.mobile_session_timeout_value ?? 6,
    mobile_session_timeout_value: role.mobileSessionTimeoutValue ?? role.mobile_session_timeout_value ?? 6,
    mobileSessionTimeoutUnit: role.mobileSessionTimeoutUnit || role.mobile_session_timeout_unit || "months",
    mobile_session_timeout_unit: role.mobileSessionTimeoutUnit || role.mobile_session_timeout_unit || "months",
    requireSignupOtp: Boolean(role.requireSignupOtp ?? role.require_signup_otp),
    require_signup_otp: Boolean(role.requireSignupOtp ?? role.require_signup_otp),
    totpMfaPolicy: role.totpMfaPolicy || role.totp_mfa_policy || "optional",
    totp_mfa_policy: role.totpMfaPolicy || role.totp_mfa_policy || "optional",
  };
}

router.get("/", async (req, res, next) => {
  try {
    const app = await getOwnedApplication(req.params.appId, req.auth.tenantId);
    if (!app) {
      return res.status(404).json({ error: "Application not found." });
    }

    const roles = await listTenantRoles({
      tenantId: req.auth.tenantId,
      appId: req.params.appId,
    });

    return res.json({ roles: roles.map(serializeTenantRole) });
  } catch (error) {
    return next(error);
  }
});

router.post(
  "/",
  validate([
    body("roleName").isString().trim().isLength({ min: 2, max: 255 }).withMessage("Role name is required."),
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

      const role = await createTenantRole({
        tenantId: req.auth.tenantId,
        appId: req.params.appId,
        roleName: req.body.roleName,
      });

      await recordAuditLog({
        tenantId: req.auth.tenantId,
        appId: req.params.appId,
        actorRole: "developer",
        actorId: req.auth.userId,
        eventType: "developer.tenant_role_created",
        meta: {
          publicRoleId: role.publicRoleId,
          roleCode: role.roleCode,
          roleName: role.roleName,
        },
        ipAddress: req.ip,
        userAgent: req.get("user-agent"),
      });

      return res.status(201).json({
        message: "Role created successfully.",
        role: serializeTenantRole(role),
      });
    } catch (error) {
      if (error.statusCode) {
        return res.status(error.statusCode).json({ error: error.message, code: error.code || null });
      }

      if (error.code === "ER_DUP_ENTRY") {
        return res.status(409).json({ error: "A role with this code already exists for this application." });
      }

      return next(error);
    }
  }
);

router.put(
  "/:tenantRoleRef",
  validate([
    param("tenantRoleRef").isString().trim().notEmpty().withMessage("Valid role id is required."),
    body("roleName").optional().isString().trim().isLength({ min: 2, max: 255 }).withMessage("Role name must be valid."),
    body("status").optional().isIn(["active", "disabled"]).withMessage("Invalid role status."),
    body("webSessionTimeoutUnit")
      .optional()
      .isIn(["hours", "days", "months"])
      .withMessage("Web session timeout unit must be hours, days, or months."),
    body("mobileSessionTimeoutUnit")
      .optional()
      .isIn(["hours", "days", "months"])
      .withMessage("Mobile session timeout unit must be hours, days, or months."),
    body("requireSignupOtp").optional().isBoolean().toBoolean().withMessage("Signup OTP must be true or false."),
    body("totpMfaPolicy").optional().isIn(["off", "optional", "required"]).withMessage("Invalid authenticator app 2FA policy."),
  ]),
  async (req, res, next) => {
    try {
      const app = await getOwnedApplication(req.params.appId, req.auth.tenantId);
      if (!app) {
        return res.status(404).json({ error: "Application not found." });
      }

      const currentRole = await resolveOwnedRoleRef({
        tenantId: req.auth.tenantId,
        appId: req.params.appId,
        roleRef: req.params.tenantRoleRef,
      });
      if (!currentRole) {
        return res.status(404).json({ error: "Tenant role not found." });
      }
      const tenantRoleId = currentRole.tenant_role_id;

      const supportsWeb = Boolean(app.supports_web);
      const supportsMobile = Boolean(app.supports_mobile);
      const payload = {
        roleName: req.body.roleName ?? null,
        status: req.body.status ?? null,
        requireSignupOtp: req.body.requireSignupOtp ?? null,
        totpMfaPolicy: req.body.totpMfaPolicy ?? null,
      };
      let ignoredSessionTimeoutField = false;

      if (supportsWeb) {
        if (req.body.webSessionTimeoutValue !== undefined) {
          payload.webSessionTimeoutValue = req.body.webSessionTimeoutValue;
        }

        if (req.body.webSessionTimeoutUnit !== undefined) {
          payload.webSessionTimeoutUnit = req.body.webSessionTimeoutUnit;
        }
      } else if (req.body.webSessionTimeoutValue !== undefined || req.body.webSessionTimeoutUnit !== undefined) {
        ignoredSessionTimeoutField = true;
      }

      if (supportsMobile) {
        if (req.body.mobileSessionTimeoutValue !== undefined) {
          payload.mobileSessionTimeoutValue = req.body.mobileSessionTimeoutValue;
        }

        if (req.body.mobileSessionTimeoutUnit !== undefined) {
          payload.mobileSessionTimeoutUnit = req.body.mobileSessionTimeoutUnit;
        }
      } else if (req.body.mobileSessionTimeoutValue !== undefined || req.body.mobileSessionTimeoutUnit !== undefined) {
        ignoredSessionTimeoutField = true;
      }

      const hasPayload = Object.entries(payload).some(([, value]) => value !== null);
      if (!hasPayload) {
        if (ignoredSessionTimeoutField) {
          return res.json({
            message: "Role updated successfully.",
            role: serializeTenantRole(currentRole),
          });
        }

        return res.status(400).json({ error: "No role fields provided to update." });
      }

      const previousRole =
        payload.status === "disabled" ? currentRole : null;

      const updatedRole = await updateTenantRole({
        tenantId: req.auth.tenantId,
        appId: req.params.appId,
        tenantRoleId,
        ...payload,
      });

      if (!updatedRole) {
        return res.status(404).json({ error: "Tenant role not found." });
      }

      if (updatedRole.status === "disabled") {
        await revokeAllForTenantRole({
          tenantId: req.auth.tenantId,
          appId: req.params.appId,
          tenantRoleId,
          reasonCode: "role_disabled",
          meta: {
            roleCode: updatedRole.role_code,
            roleName: updatedRole.role_name,
          },
        });

        if (!previousRole || previousRole.status !== "disabled") {
          await emitRevocationEvent({
            tenantId: req.auth.tenantId,
            appId: req.params.appId,
            tenantRoleId,
            eventType: "role_disabled",
            reasonCode: "role_disabled",
            meta: {
              roleCode: updatedRole.role_code,
              roleName: updatedRole.role_name,
            },
          });
        }
      }

      await recordAuditLog({
        tenantId: req.auth.tenantId,
        appId: req.params.appId,
        actorRole: "developer",
        actorId: req.auth.userId,
        eventType: "developer.tenant_role_updated",
        meta: {
          tenantRoleId: updatedRole.tenant_role_id,
          publicRoleId: updatedRole.public_role_id,
          roleCode: updatedRole.role_code,
          status: updatedRole.status,
          totpMfaPolicy: updatedRole.totp_mfa_policy,
        },
        ipAddress: req.ip,
        userAgent: req.get("user-agent"),
      });

      return res.json({
        message: "Role updated successfully.",
        role: serializeTenantRole(updatedRole),
      });
    } catch (error) {
      return next(error);
    }
  }
);

router.delete(
  "/:tenantRoleRef",
  validate([
    param("tenantRoleRef").isString().trim().notEmpty().withMessage("Valid role id is required."),
  ]),
  async (req, res, next) => {
    try {
      const app = await getOwnedApplication(req.params.appId, req.auth.tenantId);
      if (!app) {
        return res.status(404).json({ error: "Application not found." });
      }

      const currentRole = await resolveOwnedRoleRef({
        tenantId: req.auth.tenantId,
        appId: req.params.appId,
        roleRef: req.params.tenantRoleRef,
      });
      if (!currentRole) {
        return res.status(404).json({ error: "Tenant role not found." });
      }

      const result = await deleteTenantRole({
        tenantId: req.auth.tenantId,
        appId: req.params.appId,
        tenantRoleId: currentRole.tenant_role_id,
      });

      if (!result) {
        return res.status(404).json({ error: "Tenant role not found." });
      }

      await recordAuditLog({
        tenantId: req.auth.tenantId,
        appId: req.params.appId,
        actorRole: "developer",
        actorId: req.auth.userId,
        eventType: "developer.tenant_role_deleted",
        meta: {
          tenantRoleId: result.deletedRole.tenant_role_id,
          publicRoleId: result.deletedRole.public_role_id,
          roleCode: result.deletedRole.role_code,
          roleName: result.deletedRole.role_name,
          fallbackDefaultRoleId: result.fallbackDefaultRole?.public_role_id || null,
        },
        ipAddress: req.ip,
        userAgent: req.get("user-agent"),
      });

      return res.json({
        message: "Role deleted successfully.",
        role: serializeTenantRole(result.deletedRole),
        fallbackDefaultRole: serializeTenantRole(result.fallbackDefaultRole),
      });
    } catch (error) {
      if (error.statusCode) {
        return res.status(error.statusCode).json({ error: error.message });
      }

      return next(error);
    }
  }
);

module.exports = router;
