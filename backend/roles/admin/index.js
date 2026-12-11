const express = require("express");
const requireRole = require("../../middleware/requireRole");
const adminOverviewRoutes = require("./routes/overviewRoutes");
const adminHealthRoutes = require("./routes/healthRoutes");
const adminIssuesRoutes = require("./routes/issuesRoutes");
const adminSessionsRoutes = require("./routes/sessionsRoutes");
const adminTenantsRoutes = require("./routes/tenantsRoutes");

const router = express.Router();

router.use(requireRole("admin"));
router.use("/overview", adminOverviewRoutes);
router.use("/health", adminHealthRoutes);
router.use("/issues", adminIssuesRoutes);
router.use("/sessions", adminSessionsRoutes);
router.use("/tenants", adminTenantsRoutes);

module.exports = router;
