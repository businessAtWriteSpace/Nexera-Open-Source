const path = require("path");
const fs = require("fs");
const dotenv = require("dotenv");

const envPaths = [
  process.env.NODE_ENV === "production" ? path.join(__dirname, ".env.prod") : null,
  path.join(__dirname, ".env"),
].filter(Boolean);

for (const envPath of envPaths) {
  if (fs.existsSync(envPath)) {
    dotenv.config({ path: envPath });
    break;
  }
}

const app = require("./config/app");
const pool = require("./config/db");
const { clearCleanupTimers, startCleanupJobs } = require("./services/cleanupJobsService");
const { clearSandboxRetentionTimer, startSandboxRetentionJob } = require("./services/sandboxRetentionService");
const { clearWebhookDeliveryWorker, startWebhookDeliveryWorker } = require("./services/authEventService");
const { attachRealtimeServer, closeRealtimeServer } = require("./services/realtimeSocketService");
const { closeCredentialPools } = require("./middleware/apiKeyAuth");
const { verifyValidationSchemaIntegrity } = require("./services/bootstrapService");
const { recordOperationalEvent } = require("./services/operationsService");
const { startAutopayWorker, stopAutopayWorker } = require("./services/billingAutopayWorker");
const { assertActiveSigningKeyReady } = require("./services/tokenService");
const { assertProductionSecurityConfig } = require("./utils/securityConfig");
const transporter = require("./nodemailer");

const PORT = Number(process.env.PORT || 5005);
const LISTEN_HOST = process.env.LISTEN_HOST?.trim();

let server = null;
let shuttingDown = false;

async function checkDatabaseConnection() {
  const connection = await pool.getConnection();

  try {
    await connection.ping();
    console.log("Database connected successfully!");
  } finally {
    connection.release();
  }
}

async function closeResources(signal, exitCode = 0) {
  if (shuttingDown) {
    return;
  }

  shuttingDown = true;
  console.log(`Received ${signal}. Shutting down Nexera backend...`);
  closeRealtimeServer();

  const closeServer = () =>
    new Promise((resolve) => {
      if (!server) {
        resolve();
        return;
      }

      server.close((error) => {
        if (error) {
          console.error("Error while closing HTTP server:", error);
        }
        resolve();
      });
    });

  try {
    await closeServer();
    clearCleanupTimers();
    clearSandboxRetentionTimer();
    clearWebhookDeliveryWorker();
    await stopAutopayWorker();
    await closeCredentialPools();
    await pool.end();
  } catch (error) {
    console.error("Error while shutting down Nexera backend:", error);
  }

  if (signal === "SIGUSR2") {
    process.kill(process.pid, "SIGUSR2");
    return;
  }

  process.exit(exitCode);
}

async function startServer() {
  try {
    assertProductionSecurityConfig();
    await checkDatabaseConnection();
    await verifyValidationSchemaIntegrity();
    await assertActiveSigningKeyReady();

    void transporter
      .verify()
      .then(() => {
        console.log("SMTP transporter ready!");
      })
      .catch((error) => {
        recordOperationalEvent("email_failure", {
          source: "startup_smtp_verify",
          reason: error?.message || "smtp_verify_failed",
        });
        console.log(`SMTP transporter unavailable: ${error.message}`);
      });

    startCleanupJobs();
    startSandboxRetentionJob();
    startWebhookDeliveryWorker();
    startAutopayWorker();

    server = app.listen(PORT, LISTEN_HOST || undefined, () => {
      const address = LISTEN_HOST ? `${LISTEN_HOST}:${PORT}` : `port ${PORT}`;
      console.log(`Server is running on ${address}`);
    });
    attachRealtimeServer(server);

    server.on("error", (error) => {
      if (error.code === "EADDRINUSE") {
        console.error(`Port ${PORT} is already in use. Stop the existing process or rerun npm run dev.`);
      } else {
        console.error("Failed to start Nexera backend listener:", error);
      }

      process.exit(1);
    });
  } catch (error) {
    if (error?.message?.includes("Validation schema integrity check failed")) {
      recordOperationalEvent("migration_failure", {
        source: "startup_schema_integrity",
        reason: error.message,
      });
    }

    if (error?.code === "NO_ACTIVE_SIGNING_KEY" || error?.code === "SIGNING_KEY_DECRYPT_FAILED") {
      recordOperationalEvent("signing_key_error", {
        source: "startup_signing_key_check",
        code: error.code,
      });
    }

    console.error("Failed to start Nexera backend:", error);
    process.exit(1);
  }
}

process.on("SIGINT", () => {
  closeResources("SIGINT", 0);
});

process.on("SIGTERM", () => {
  closeResources("SIGTERM", 0);
});

process.once("SIGUSR2", () => {
  closeResources("SIGUSR2", 0);
});

startServer();
