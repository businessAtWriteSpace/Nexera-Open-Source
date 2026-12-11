const express = require("express");
const pool = require("../../../config/db");

const router = express.Router();

router.get("/", async (req, res, next) => {
  try {
    const [apps] = await pool.execute(
      `SELECT app_id, name, app_type, client_type, primary_base_url, status, setup_status,
              supports_web, supports_mobile,
              web_session_timeout_hours, mobile_session_timeout_months, require_email_verification
       FROM Applications
       WHERE tenant_id = ?
       ORDER BY created_at ASC`,
      [req.auth.tenantId]
    );

    res.json({
      developer: {
        id: req.auth.userId,
        tenantId: req.auth.tenantId,
      },
      applications: apps,
    });
  } catch (error) {
    next(error);
  }
});

module.exports = router;
