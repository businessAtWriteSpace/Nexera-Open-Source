const fs = require("fs");
const path = require("path");
const mysql = require("mysql2/promise");
const dotenv = require("dotenv");
const { generatePublicTenantUserId } = require("../utils/publicIds");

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
  const port = Number(process.env.DB_PORT || 3306);

  if (!host || !user || !database) {
    throw new Error(`Missing ${target} database configuration.`);
  }

  return { host, port, user, password, database };
}

async function columnExists(connection, tableName, columnName) {
  const [rows] = await connection.execute(
    `SELECT COUNT(*) AS column_count
     FROM information_schema.COLUMNS
     WHERE TABLE_SCHEMA = DATABASE()
       AND TABLE_NAME = ?
       AND COLUMN_NAME = ?`,
    [tableName, columnName]
  );

  return Number(rows[0]?.column_count || 0) > 0;
}

async function indexExists(connection, tableName, indexName) {
  const [rows] = await connection.execute(
    `SELECT COUNT(*) AS index_count
     FROM information_schema.STATISTICS
     WHERE TABLE_SCHEMA = DATABASE()
       AND TABLE_NAME = ?
       AND INDEX_NAME = ?`,
    [tableName, indexName]
  );

  return Number(rows[0]?.index_count || 0) > 0;
}

async function ensurePublicUserIdSchema(connection) {
  if (!(await columnExists(connection, "TenantUsers", "public_user_id"))) {
    await connection.execute("ALTER TABLE `TenantUsers` ADD COLUMN `public_user_id` VARCHAR(64) DEFAULT NULL AFTER `tenant_user_id`");
  }

  const [rows] = await connection.execute(
    `SELECT tenant_user_id
     FROM TenantUsers
     WHERE public_user_id IS NULL OR public_user_id = ''
     ORDER BY tenant_user_id ASC`
  );

  for (const row of rows) {
    let updated = false;
    for (let attempt = 0; attempt < 5 && !updated; attempt += 1) {
      try {
        await connection.execute(
          `UPDATE TenantUsers
           SET public_user_id = ?
           WHERE tenant_user_id = ?
             AND (public_user_id IS NULL OR public_user_id = '')`,
          [generatePublicTenantUserId(), row.tenant_user_id]
        );
        updated = true;
      } catch (error) {
        if (error?.code !== "ER_DUP_ENTRY") {
          throw error;
        }
      }
    }

    if (!updated) {
      throw new Error("Unable to assign a unique public tenant user id.");
    }
  }

  if (!(await indexExists(connection, "TenantUsers", "uniq_tenant_user_public_id"))) {
    await connection.execute("ALTER TABLE `TenantUsers` ADD UNIQUE INDEX `uniq_tenant_user_public_id` (`public_user_id`)");
  }

  await connection.execute("ALTER TABLE `TenantUsers` MODIFY COLUMN `public_user_id` VARCHAR(64) NOT NULL");

  const [countRows] = await connection.execute(
    `SELECT COUNT(*) AS missing_count
     FROM TenantUsers
     WHERE public_user_id IS NULL OR public_user_id = ''`
  );

  return {
    backfilled: rows.length,
    missing: Number(countRows[0]?.missing_count || 0),
  };
}

async function migrateTarget(target) {
  const config = getDbConfig(target);
  const connection = await mysql.createConnection({ ...config, charset: "utf8mb4" });

  try {
    const result = await ensurePublicUserIdSchema(connection);
    console.log(
      `TenantUsers public ids ready for ${target} (${config.database}): backfilled=${result.backfilled}, missing=${result.missing}`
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
  console.error("Tenant public user id migration failed:", error.message);
  process.exit(1);
});
