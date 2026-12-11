const express = require("express");
const requireRole = require("../../middleware/requireRole");
const developerOverviewRoutes = require("./routes/overviewRoutes");
const developerApplicationsRoutes = require("./routes/applicationsRoutes");
const developerApplicationUrlsRoutes = require("./routes/applicationUrlsRoutes");
const developerApplicationApiKeysRoutes = require("./routes/apiKeysRoutes");
const developerTenantRolesRoutes = require("./routes/tenantRolesRoutes");
const developerTenantUsersRoutes = require("./routes/tenantUsersRoutes");
const developerEmailConfigRoutes = require("./routes/emailConfigRoutes");
const developerSocialProvidersRoutes = require("./routes/socialProvidersRoutes");
const developerWebhooksRoutes = require("./routes/webhooksRoutes");
const developerBillingRoutes = require("./routes/billingRoutes");
const developerProfileRoutes = require("./routes/profileRoutes");
const developerSessionsRoutes = require("./routes/sessionsRoutes");
const developerVerificationGuideRoutes = require("./routes/verificationGuideRoutes");

const router = express.Router();

router.use(requireRole("developer"));
router.use("/applications/:appId/urls", developerApplicationUrlsRoutes);
router.use("/applications/:appId/api-keys", developerApplicationApiKeysRoutes);
router.use("/applications/:appId/tenant-roles", developerTenantRolesRoutes);
router.use("/applications/:appId/tenant-users", developerTenantUsersRoutes);
router.use("/applications/:appId/email-config", developerEmailConfigRoutes);
router.use("/applications/:appId/social-providers", developerSocialProvidersRoutes);
router.use("/applications/:appId/webhooks", developerWebhooksRoutes);
router.use("/applications/:appId/billing", developerBillingRoutes);
router.use("/applications/:appId/verification-guide", developerVerificationGuideRoutes);
router.use("/billing", developerBillingRoutes);
router.use("/email-config", developerEmailConfigRoutes);
router.use("/overview", developerOverviewRoutes);
router.use("/applications", developerApplicationsRoutes);
router.use("/profile", developerProfileRoutes);
router.use("/sessions", developerSessionsRoutes);

module.exports = router;
