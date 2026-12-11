const pool = require("../config/db");
const { ensureBillingAutopaySchema } = require("../services/bootstrapService");

async function migrate() {
  try {
    await ensureBillingAutopaySchema();
    console.log("Nexera AutoPay schema is ready.");
  } catch (error) {
    process.exitCode = 1;
    console.error("Nexera AutoPay schema migration failed:", error.code || error.message);
  } finally {
    await pool.end();
  }
}

void migrate();
