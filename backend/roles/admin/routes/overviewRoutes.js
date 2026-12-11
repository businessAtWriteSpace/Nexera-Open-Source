const express = require("express");
const pool = require("../../../config/db");

const router = express.Router();

router.get("/", async (req, res, next) => {
  try {
    const [[tenantCountRow]] = await pool.execute(`SELECT COUNT(*) AS count FROM Tenants`);
    const [[developerCountRow]] = await pool.execute(
      `SELECT COUNT(*) AS count FROM Tenants WHERE email IS NOT NULL`
    );
    const [[adminCountRow]] = await pool.execute(`SELECT COUNT(*) AS count FROM Admins`);
    const [[sessionCountRow]] = await pool.execute(
      `SELECT COUNT(*) AS count FROM Sessions WHERE status = 'active'`
    );

    res.json({
      totals: {
        tenants: tenantCountRow.count,
        developers: developerCountRow.count,
        admins: adminCountRow.count,
        activeSessions: sessionCountRow.count,
      },
    });
  } catch (error) {
    next(error);
  }
});

module.exports = router;
