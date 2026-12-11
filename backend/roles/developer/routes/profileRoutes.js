const express = require("express");
const { body } = require("express-validator");
const bcrypt = require("bcryptjs");
const pool = require("../../../config/db");
const validate = require("../../../middleware/validate");
const {
  findUserById,
  findExistingAccountByEmail,
  verifyPassword,
  updatePasswordForUser,
  updateEmailForUser,
  getPrimaryApplicationForTenant,
  recordAuditLog,
} = require("../../../services/authService");
const {
  createPendingEmailChange,
  consumePendingEmailChange,
} = require("../../../services/emailChangeService");
const { sendEmailChangeVerificationEmail } = require("../../../services/emailService");
const { revokeAllForUserExceptSession } = require("../../../services/refreshTokenService");

const router = express.Router();

const profileUpdateValidation = validate([
  body("name").optional().isString().trim().isLength({ min: 2, max: 120 }).withMessage("Name must be 2-120 characters."),
  body("email").optional().isEmail().withMessage("Valid email is required."),
  body("currentPassword").optional().isLength({ min: 8, max: 128 }).withMessage("Current password is required."),
]);

const changePasswordValidation = validate([
  body("currentPassword").isLength({ min: 8, max: 128 }).withMessage("Current password is required."),
  body("newPassword")
    .matches(/^(?=.*[a-z])(?=.*[A-Z])(?=.*\d).{8,128}$/)
    .withMessage("Password must be 8-128 chars and include upper, lower, and number."),
  body("confirmPassword")
    .custom((value, { req }) => value === req.body.newPassword)
    .withMessage("Passwords do not match."),
]);

const confirmEmailChangeValidation = validate([
  body("email").isEmail().withMessage("Valid email is required."),
  body("code").isString().trim().isLength({ min: 6, max: 12 }).withMessage("Verification code is required."),
]);

function serializeDeveloperProfile(profile) {
  return {
    publicDeveloperId: profile.public_developer_id || null,
    public_developer_id: profile.public_developer_id || null,
    publicUserId: profile.public_developer_id || null,
    public_user_id: profile.public_developer_id || null,
    name: profile.owner_name || profile.name,
    email: profile.email,
    accountStatus: profile.account_status,
  };
}

router.get("/", async (req, res, next) => {
  try {
    const profile = await findUserById("developer", req.auth.userId);

    if (!profile) {
      return res.status(404).json({ error: "Developer profile not found." });
    }

    res.json({
      profile: serializeDeveloperProfile(profile),
    });
  } catch (error) {
    next(error);
  }
});

router.put(
  "/",
  profileUpdateValidation,
  async (req, res, next) => {
    try {
      const profile = await findUserById("developer", req.auth.userId);

      if (!profile) {
        return res.status(404).json({ error: "Developer profile not found." });
      }

      const updates = [];
      const values = [];
      const currentDisplayName = profile.owner_name || profile.name;

      if (req.body.name && req.body.name.trim() && req.body.name.trim() !== currentDisplayName) {
        const nextName = req.body.name.trim();
        updates.push("name = ?");
        updates.push("owner_name = ?");
        values.push(nextName, nextName);
      }

      const requestedEmail = req.body.email?.trim().toLowerCase();
      if (requestedEmail && requestedEmail !== profile.email) {
        const existingAccount = await findExistingAccountByEmail(requestedEmail);
        if (existingAccount && Number(existingAccount.account_id) !== Number(profile.tenant_id)) {
          return res.status(409).json({ error: "An account with this email already exists." });
        }

        if (!req.body.currentPassword) {
          return res.status(400).json({ error: "Current password is required to change email." });
        }

        const validPassword = await verifyPassword(req.body.currentPassword, profile.password_hash);
        if (!validPassword) {
          return res.status(401).json({ error: "Current password is incorrect." });
        }

        const app = await getPrimaryApplicationForTenant(profile.tenant_id);
        const pendingChange = await createPendingEmailChange({
          tenantId: profile.tenant_id,
          appId: app?.app_id || null,
          role: "developer",
          userId: profile.tenant_id,
          currentEmail: profile.email,
          newEmail: requestedEmail,
        });

        const emailDelivery = await sendEmailChangeVerificationEmail({
          appId: app?.app_id || null,
          appName: app?.name || "Nexera",
          developerName: profile.owner_name || profile.name,
          toEmail: requestedEmail,
          verificationCode: pendingChange.code,
        });

        await recordAuditLog({
          tenantId: profile.tenant_id,
          appId: app?.app_id || null,
          actorRole: "developer",
          actorId: profile.tenant_id,
          eventType: "developer.email_change_requested",
          meta: { currentEmail: profile.email, newEmail: requestedEmail },
          ipAddress: req.ip,
          userAgent: req.get("user-agent"),
        });

        if (updates.length) {
          await pool.execute(
            `UPDATE Tenants SET ${updates.join(", ")} WHERE tenant_id = ?`,
            [...values, profile.tenant_id]
          );
        }

        return res.json({
          message: "Email change verification sent.",
          emailChangeRequired: true,
          emailSent: Boolean(emailDelivery.sent),
          verificationUrl: emailDelivery.verificationUrl,
        });
      }

      if (!updates.length) {
        return res.json({
          message: "No profile changes were provided.",
          profile: serializeDeveloperProfile(profile),
        });
      }

      await pool.execute(
        `UPDATE Tenants SET ${updates.join(", ")} WHERE tenant_id = ?`,
        [...values, profile.tenant_id]
      );

      const updatedProfile = await findUserById("developer", req.auth.userId);

      await recordAuditLog({
        tenantId: profile.tenant_id,
        appId: null,
        actorRole: "developer",
        actorId: profile.tenant_id,
        eventType: "developer.profile_updated",
        meta: { name: updatedProfile.owner_name || updatedProfile.name },
        ipAddress: req.ip,
        userAgent: req.get("user-agent"),
      });

      res.json({
        message: "Profile updated successfully.",
        profile: serializeDeveloperProfile(updatedProfile),
      });
    } catch (error) {
      next(error);
    }
  }
);

router.post(
  "/verify-email-change",
  confirmEmailChangeValidation,
  async (req, res, next) => {
    try {
      const profile = await findUserById("developer", req.auth.userId);
      if (!profile) {
        return res.status(404).json({ error: "Developer profile not found." });
      }

      const requestedEmail = req.body.email.trim().toLowerCase();
      const verifiedChange = await consumePendingEmailChange({
        role: "developer",
        userId: profile.tenant_id,
        email: requestedEmail,
        code: req.body.code.trim(),
      });

      if (!verifiedChange) {
        return res.status(400).json({ error: "Invalid or expired verification code." });
      }

      await updateEmailForUser("developer", profile.tenant_id, verifiedChange.current_email, verifiedChange.new_email);

      const updatedProfile = await findUserById("developer", req.auth.userId);

      await recordAuditLog({
        tenantId: profile.tenant_id,
        appId: verifiedChange.app_id || null,
        actorRole: "developer",
        actorId: profile.tenant_id,
        eventType: "developer.email_changed",
        meta: {
          oldEmail: verifiedChange.current_email,
          newEmail: verifiedChange.new_email,
        },
        ipAddress: req.ip,
        userAgent: req.get("user-agent"),
      });

      return res.json({
        message: "Email updated successfully.",
        profile: serializeDeveloperProfile(updatedProfile),
      });
    } catch (error) {
      next(error);
    }
  }
);

router.post(
  "/change-password",
  changePasswordValidation,
  async (req, res, next) => {
    try {
      const profile = await findUserById("developer", req.auth.userId);
      if (!profile) {
        return res.status(404).json({ error: "Developer profile not found." });
      }

      const validPassword = await verifyPassword(req.body.currentPassword, profile.password_hash);
      if (!validPassword) {
        return res.status(401).json({ error: "Current password is incorrect." });
      }

      const nextPasswordHash = await bcrypt.hash(req.body.newPassword, 12);
      await updatePasswordForUser("developer", profile.tenant_id, nextPasswordHash);

      if (req.auth.sessionId) {
        await revokeAllForUserExceptSession({
          role: "developer",
          userId: profile.tenant_id,
          sessionId: req.auth.sessionId,
        });
      }

      await recordAuditLog({
        tenantId: profile.tenant_id,
        appId: null,
        actorRole: "developer",
        actorId: profile.tenant_id,
        eventType: "developer.password_changed",
        meta: { sessionId: req.auth.sessionId || null },
        ipAddress: req.ip,
        userAgent: req.get("user-agent"),
      });

      return res.json({
        message: "Password updated successfully.",
      });
    } catch (error) {
      next(error);
    }
  }
);

module.exports = router;
