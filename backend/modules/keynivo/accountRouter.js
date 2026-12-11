const path = require("node:path");
const express = require("express");
const rateLimit = require("express-rate-limit");
const { createKeynivoAccountRuntime } = require("./accountRuntime");
const { KeynivoAccountError } = require("./accountService");
const { renderSignInCallback } = require("./signInCallbackPage");

const unavailable = {
  error: "keynivo_accounts_unavailable",
  message: "Keynivo accounts are temporarily unavailable.",
};
const deletionUnavailable = {
  error: "deletion_unavailable",
  message: "Keynivo account deletion is temporarily unavailable.",
};
const cloudUnavailable = {
  error: "cloud_backup_unavailable",
  message: "Keynivo cloud backup is unavailable.",
};
const credentialsUnavailable = {
  error: "credential_management_unavailable",
  message: "Keynivo credential management is temporarily unavailable.",
};

function accountOperationLimiter(limit, message) {
  return rateLimit({
    windowMs: 15 * 60 * 1000, limit, standardHeaders: true, legacyHeaders: false,
    message: { error: "rate_limited", message },
  });
}

function deletionLimiter(limit) {
  return accountOperationLimiter(limit, "Too many account deletion requests. Try again later.");
}

function createKeynivoAccountRouter(env, service = createKeynivoAccountRuntime(env)) {
  const router = express.Router();
  const authLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: 30,
    standardHeaders: true,
    legacyHeaders: false,
    message: { error: "rate_limited", message: "Too many sign-in attempts. Try again later." },
  });
  const emailPasswordEnabled = service?.emailPasswordAvailable !== false;
  const deletionStartLimiter = deletionLimiter(8);
  const deletionConfirmLimiter = deletionLimiter(30);
  const directDeletionLimiter = deletionLimiter(8);
  const deletionStatusLimiter = deletionLimiter(30);
  const credentialStartLimiter = accountOperationLimiter(8, "Too many verification requests. Try again later.");
  const credentialConfirmLimiter = accountOperationLimiter(40, "Too many credential requests. Try again later.");
  const passwordChangeLimiter = accountOperationLimiter(12, "Too many password change requests. Try again later.");
  const passwordResetStartLimiter = accountOperationLimiter(8, "Too many password reset requests. Try again later.");
  const watchEnrollmentLimiter = accountOperationLimiter(30, "Too many watch enrollment requests. Try again later.");

  router.use((_req, res, next) => {
    res.set("Cache-Control", "no-store");
    next();
  });

  router.get("/capabilities", async (_req, res) => {
    let databaseAvailable = false;
    let social = { google: false, apple: false };
    if (service) {
      try {
        await service.checkAvailability();
        databaseAvailable = true;
      } catch (error) {
        console.warn("Keynivo account database unavailable.", error.code || error.name);
      }
    }
    if (databaseAvailable && service.social) {
      try {
        social = await service.social.availableMethods();
      } catch (error) {
        console.warn("Keynivo social sign-in unavailable.", error.code || error.name);
      }
    }
    const methods = { emailPassword: databaseAvailable && emailPasswordEnabled, ...social };
    let credentialManagement = false;
    if (methods.emailPassword && service.credentials) {
      try {
        await service.credentials.checkAvailability();
        credentialManagement = true;
      } catch (error) {
        console.warn("Keynivo credential management unavailable.", error.code || error.name);
      }
    }
    let accountDeletion = false;
    if (databaseAvailable && service.deletion?.checkAvailability) {
      try {
        await service.deletion.checkAvailability();
        accountDeletion = true;
      } catch (error) {
        console.warn("Keynivo account deletion unavailable.", error.code || error.name);
      }
    }
    let directAccountDeletion = false;
    if (databaseAvailable && service.deletion?.checkDirectAvailability) {
      try {
        await service.deletion.checkDirectAvailability();
        directAccountDeletion = true;
      } catch (error) {
        console.warn("Keynivo direct account deletion unavailable.", error.code || error.name);
      }
    }
    let cloudBackup = false;
    if (databaseAvailable && service.cloud) {
      try {
        await service.cloud.checkAvailability();
        cloudBackup = true;
      } catch (error) {
        console.warn("Keynivo cloud backup unavailable.", error.code || error.name);
      }
    }
    const cloudVaultReorder = cloudBackup && typeof service.cloud.reorder === "function";
    res.json({ available: Object.values(methods).some(Boolean), methods,
      ...(credentialManagement && { credentialManagement }),
      ...(accountDeletion && { accountDeletion }),
      ...(directAccountDeletion && { directAccountDeletion }),
      ...((accountDeletion || directAccountDeletion) && service.deletion.status && { deletionStatus: true }),
      ...(cloudBackup && { cloudBackup }),
      ...(cloudVaultReorder && { cloudVaultReorder }) });
  });

  function requireEmailPassword(_req, res, next) {
    if (!emailPasswordEnabled) return res.status(503).json(unavailable);
    return next();
  }

  const json = express.json({ limit: "4kb", inflate: false });
  const action = (handler) => async (req, res, next) => {
    try {
      await handler(req, res);
    } catch (error) {
      next(error);
    }
  };

  router.get("/sign-in-font.ttf", (_req, res) => {
    res.sendFile("BebasNeue_400Regular.ttf", { root: path.join(__dirname, "assets") });
  });

  const browserCallback = (provider) => action(async (req, res) => {
    if (!service?.social) return res.status(503).json(unavailable);
    const complete = await service.social.callback(provider, provider === "google" ? req.query : req.body || {});
    return res.set("Referrer-Policy", "no-referrer").type("html").send(renderSignInCallback(complete));
  });

  router.get("/social/google/callback", authLimiter, browserCallback("google"));
  router.post("/social/apple/callback", authLimiter,
    express.urlencoded({ extended: false, limit: "16kb", parameterLimit: 8, inflate: false }),
    browserCallback("apple"));

  const deletionAction = (operation, status) => action(async (req, res) => {
    if (!service?.deletion?.[operation]) return res.status(503).json(deletionUnavailable);
    try {
      const result = await service.deletion[operation](req.body || {}, req.get("Authorization"));
      return status === 204 ? res.status(status).end() : res.status(status).json(result);
    } catch (error) {
      if (error instanceof KeynivoAccountError) throw error;
      console.warn("Keynivo account deletion unavailable.", error.code || error.name);
      return res.status(503).json(deletionUnavailable);
    }
  });

  router.post("/delete-account/start", deletionStartLimiter, json, deletionAction("start", 202));
  router.post("/delete-account/confirm", deletionConfirmLimiter, json, deletionAction("confirm", 204));
  router.post("/delete-account/direct", directDeletionLimiter, json, deletionAction("direct", 204));
  router.post("/delete-account/status", deletionStatusLimiter, json, deletionAction("status", 200));

  router.use((_req, res, next) => {
    if (!service) return res.status(503).json(unavailable);
    return next();
  });

  const credentialAction = (operation, status) => action(async (req, res) => {
    if (!service.credentials) return res.status(503).json(credentialsUnavailable);
    try {
      const result = await service.credentials[operation](req.body || {}, req.get("Authorization"));
      return status === 204 ? res.status(status).end() : res.status(status).json(result);
    } catch (error) {
      if (error instanceof KeynivoAccountError) throw error;
      console.warn("Keynivo credential request failed.", error.code || error.name);
      return res.status(503).json(credentialsUnavailable);
    }
  });

  router.post("/email-change/start", credentialStartLimiter, json, credentialAction("startEmailChange", 202));
  router.post("/email-change/confirm", credentialConfirmLimiter, json, credentialAction("confirmEmailChange", 200));
  router.post("/password/change", passwordChangeLimiter, json, credentialAction("changePassword", 204));
  router.post("/password-reset/start", passwordResetStartLimiter, json, credentialAction("startPasswordReset", 202));
  router.post("/password-reset/confirm", credentialConfirmLimiter, json, credentialAction("confirmPasswordReset", 204));

  router.post("/social/:provider/start", authLimiter, json, action(async (req, res) => {
    if (!service.social) return res.status(503).json(unavailable);
    res.json(await service.social.start(req.params.provider, req.body || {}));
  }));
  router.post("/social/:provider/complete", authLimiter, json, action(async (req, res) => {
    if (!service.social) return res.status(503).json(unavailable);
    const result = await service.social.complete(req.params.provider, req.body || {});
    res.status(result.pending ? 202 : 200).json(result);
  }));

  const cloudRouter = express.Router();
  const vaultRequestLimiter = () => rateLimit({
    windowMs: 60 * 1000, limit: 120, standardHeaders: true, legacyHeaders: false,
    message: { error: "rate_limited", message: "Too many vault requests. Try again later." },
  });
  const cloudLimiter = vaultRequestLimiter();
  const watchVaultLimiter = vaultRequestLimiter();
  const vaultJson = express.json({ limit: "1mb", inflate: false });
  const vaultOrderJson = express.json({ limit: "24kb", inflate: false });
  const cloudAction = (handler) => action(async (req, res) => {
    if (!service.cloud) return res.status(503).json(cloudUnavailable);
    await handler(req, res, req.get("Authorization"));
  });
  cloudRouter.get("/vault", cloudLimiter, cloudAction(async (_req, res, authorization) => {
    res.json(await service.cloud.get(authorization));
  }));
  cloudRouter.put("/vault", cloudLimiter, vaultJson, cloudAction(async (req, res, authorization) => {
    res.json(await service.cloud.put(authorization, req.body || {}));
  }));
  cloudRouter.post("/vault/reorder", cloudLimiter, vaultOrderJson, cloudAction(async (req, res, authorization) => {
    res.json(await service.cloud.reorder(authorization, req.body || {}));
  }));
  cloudRouter.put("/watch/enrollments/:enrollmentId", watchEnrollmentLimiter, cloudAction(async (req, res, authorization) => {
    res.json(await service.cloud.issueWatchGrant(authorization, req.params.enrollmentId));
  }));
  cloudRouter.get("/watch/vault", watchVaultLimiter, cloudAction(async (_req, res, authorization) => {
    res.json(await service.cloud.getWatchVault(authorization));
  }));
  cloudRouter.delete("/watch/vault", watchVaultLimiter, cloudAction(async (_req, res, authorization) => {
    await service.cloud.revokeWatchGrant(authorization);
    res.status(204).end();
  }));
  cloudRouter.post("/providers/:provider/start", authLimiter, json, cloudAction(async (req, res, authorization) => {
    res.json(await service.cloud.startLink(authorization, req.params.provider, req.body || {}));
  }));
  cloudRouter.post("/providers/:provider/preview", cloudLimiter, json, cloudAction(async (req, res, authorization) => {
    const result = await service.cloud.previewLink(authorization, req.params.provider, req.body || {});
    res.status(result.pending ? 202 : 200).json(result);
  }));
  cloudRouter.post("/providers/:provider/link", authLimiter, vaultJson, cloudAction(async (req, res, authorization) => {
    res.json(await service.cloud.link(authorization, req.params.provider, req.body || {}));
  }));
  cloudRouter.post("/providers/:provider/unlink", authLimiter, json, cloudAction(async (req, res, authorization) => {
    res.json(await service.cloud.unlink(authorization, req.params.provider, req.body || {}));
  }));
  router.use(cloudRouter);

  router.post("/signup", requireEmailPassword, authLimiter, json, action(async (req, res) => {
    res.status(202).json(await service.signup(req.body || {}));
  }));
  router.post("/verify-email", requireEmailPassword, authLimiter, json, action(async (req, res) => {
    res.json(await service.verifyEmail(req.body || {}));
  }));
  router.post("/login", requireEmailPassword, authLimiter, json, action(async (req, res) => {
    res.json(await service.login(req.body || {}));
  }));
  router.get("/me", action(async (req, res) => {
    res.json(await service.account(req.get("Authorization")));
  }));
  router.post("/logout", action(async (req, res) => {
    await service.logout(req.get("Authorization"));
    res.status(204).end();
  }));

  router.use((error, _req, res, next) => {
    if (res.headersSent) return next(error);
    if (error instanceof KeynivoAccountError) {
      return res.status(error.status).json({ error: error.code, message: error.message });
    }
    if (["entity.parse.failed", "entity.too.large", "encoding.unsupported"].includes(error.type)) {
      return res.status(error.status).json({ error: "invalid_request", message: "Send a valid JSON request." });
    }
    console.warn("Keynivo account request failed.", error.code || error.name);
    return res.status(503).json(unavailable);
  });

  return router;
}

module.exports = { createKeynivoAccountRouter };
