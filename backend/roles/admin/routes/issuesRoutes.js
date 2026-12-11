const express = require("express");
const pool = require("../../../config/db");

const router = express.Router();

router.get("/", async (req, res, next) => {
  try {
    const [rows] = await pool.execute(
      `SELECT log_id, event_type, actor_role, actor_id, meta_json, created_at
       FROM AuditLogs
       ORDER BY created_at DESC
       LIMIT 25`
    );

    res.json({ issues: rows });
  } catch (error) {
    next(error);
  }
});

module.exports = router;
