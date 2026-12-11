const pool = require("../config/db");
const { runSandboxDataRetentionCleanup } = require("../services/sandboxRetentionService");

async function main() {
  const result = await runSandboxDataRetentionCleanup();
  console.log("Test data retention cleanup completed:", result);
}

main()
  .catch((error) => {
    console.error("Test data retention cleanup failed:", error);
    process.exitCode = 1;
  })
  .finally(async () => {
    await pool.end();
  });
