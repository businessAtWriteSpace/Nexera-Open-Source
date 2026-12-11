const fs = require("fs");
const path = require("path");
const mysql = require("mysql2/promise");
const dotenv = require("dotenv");
const {
  generatePublicClientId,
  normalizePublicClientId,
} = require("../utils/publicIds");

const envPaths = [
  process.env.NODE_ENV === "production" ? path.join(__dirname, "..", ".env.prod") : null,
  path.join(__dirname, "..", ".env"),
].filter(Boolean);

for (const envPath of envPaths) {
  if (fs.existsSync(envPath)) {
    dotenv.config({ path: envPath });
    break;
  }
}

function parseEnvValue(rawValue) {
  if (rawValue === undefined || rawValue === null) {
    return "";
  }

  const value = String(rawValue).trim();
  if (!value) {
    return "";
  }

  if (
    (value.startsWith("\"") && value.endsWith("\"")) ||
    (value.startsWith("'") && value.endsWith("'"))
  ) {
    return value.slice(1, -1);
  }

  const commentIndex = value.indexOf(" #");
  return commentIndex >= 0 ? value.slice(0, commentIndex).trim() : value;
}

function getTargetNames() {
  const target = String(process.argv.find((arg) => arg.startsWith("--target="))?.slice("--target=".length) || "all")
    .trim()
    .toLowerCase();

  if (target === "all") {
    return ["test", "prod"];
  }

  if (["test", "prod"].includes(target)) {
    return [target];
  }

  throw new Error("Invalid target. Use --target=test, --target=prod, or --target=all.");
}

function getDbConfig(target) {
  const prefix = target === "prod" ? "DB_PROD" : "DB_TEST";
  const host = parseEnvValue(process.env[`${prefix}_HOST`]) || parseEnvValue(process.env.DB_HOST);
  const user = parseEnvValue(process.env[`${prefix}_USER`]) || parseEnvValue(process.env.DB_USER);
  const password = parseEnvValue(process.env[`${prefix}_PASSWORD`]) || parseEnvValue(process.env.DB_PASSWORD);
  const database = parseEnvValue(process.env.DB_NAME) || parseEnvValue(target === "prod" ? process.env.DB_PROD_NAME : process.env.DB_TEST_NAME);

  if (!host || !user || !database) {
    throw new Error(`Missing ${target} database configuration.`);
  }

  return {
    host,
    port: Number(process.env.DB_PORT || 3306),
    user,
    password,
    database,
  };
}

async function migrateTarget(target) {
  const config = getDbConfig(target);
  const connection = await mysql.createConnection({ ...config, charset: "utf8mb4" });

  try {
    const [rows] = await connection.execute(
      `SELECT app_id, client_id
       FROM Applications
       ORDER BY app_id ASC`
    );

    let backfilled = 0;
    for (const row of rows) {
      const normalizedClientId = normalizePublicClientId(row.client_id);
      if (normalizedClientId && normalizedClientId === row.client_id) {
        continue;
      }

      let nextClientId = normalizedClientId || generatePublicClientId();
      let updated = false;

      for (let attempt = 0; attempt < 5 && !updated; attempt += 1) {
        try {
          const [result] = await connection.execute(
            `UPDATE Applications
             SET client_id = ?
             WHERE app_id = ?
               AND (
                 client_id IS NULL
                 OR client_id = ''
                 OR LOWER(client_id) NOT REGEXP '^nexera_client_[0-9a-f]{32}$'
                 OR client_id <> ?
               )`,
            [nextClientId, row.app_id, nextClientId]
          );

          if (result.affectedRows > 0) {
            backfilled += 1;
          }

          updated = true;
        } catch (error) {
          if (error?.code !== "ER_DUP_ENTRY") {
            throw error;
          }

          nextClientId = generatePublicClientId();
        }
      }

      if (!updated) {
        throw new Error(`Unable to assign a unique public client id for app ${row.app_id}.`);
      }
    }

    const [syncResult] = await connection.execute(
      `UPDATE AuthorizationCodes ac
       INNER JOIN Applications a ON a.app_id = ac.app_id
       SET ac.client_id = a.client_id
       WHERE ac.client_id IS NULL
          OR ac.client_id = ''
          OR ac.client_id <> a.client_id`
    );

    console.log(
      `Applications public client ids ready for ${target} (${config.database}): backfilled=${backfilled}, auth_codes_synced=${syncResult.affectedRows || 0}`
    );
  } finally {
    await connection.end();
  }
}

async function main() {
  for (const target of getTargetNames()) {
    await migrateTarget(target);
  }
}

main().catch((error) => {
  console.error("Application public client id migration failed:", error.message);
  process.exit(1);
});
