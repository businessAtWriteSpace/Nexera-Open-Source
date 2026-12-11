const fs = require("fs");
const path = require("path");
const mysql = require("mysql2/promise");
const dotenv = require("dotenv");
const {
  generatePublicDeveloperId,
  generatePublicRoleId,
  generatePublicSessionId,
  normalizePublicDeveloperId,
  normalizePublicRoleId,
  normalizePublicSessionId,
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

async function ensureColumn(connection, tableName, columnName, definition) {
  if (await columnExists(connection, tableName, columnName)) {
    return;
  }

  await connection.execute(`ALTER TABLE \`${tableName}\` ADD COLUMN \`${columnName}\` ${definition}`);
}

async function ensureUniqueIndex(connection, tableName, indexName, definitionSql) {
  if (await indexExists(connection, tableName, indexName)) {
    return;
  }

  await connection.execute(`ALTER TABLE \`${tableName}\` ADD UNIQUE INDEX \`${indexName}\` ${definitionSql}`);
}

async function ensureNotNull(connection, tableName, columnName, definition) {
  await connection.execute(`ALTER TABLE \`${tableName}\` MODIFY COLUMN \`${columnName}\` ${definition}`);
}

async function backfillTable({
  connection,
  tableName,
  idColumn,
  publicColumn,
  generateId,
  normalizeId,
  indexName,
}) {
  await ensureColumn(connection, tableName, publicColumn, "VARCHAR(64) DEFAULT NULL");

  const [rows] = await connection.execute(
    `SELECT ${idColumn} AS id_value, ${publicColumn} AS public_value
     FROM ${tableName}
     WHERE ${publicColumn} IS NULL
        OR ${publicColumn} = ''
        OR LOWER(${publicColumn}) NOT REGEXP '^nexera_[a-z]+_[0-9a-f]{32}$'
     ORDER BY ${idColumn} ASC`
  );

  let backfilled = 0;
  for (const row of rows) {
    const normalizedExisting = normalizeId(row.public_value);
    if (normalizedExisting && normalizedExisting === String(row.public_value || "").trim().toLowerCase()) {
      continue;
    }

    let nextId = normalizedExisting || generateId();
    let updated = false;

    for (let attempt = 0; attempt < 5 && !updated; attempt += 1) {
      try {
        const [result] = await connection.execute(
          `UPDATE ${tableName}
           SET ${publicColumn} = ?
           WHERE ${idColumn} = ?
             AND (
               ${publicColumn} IS NULL
               OR ${publicColumn} = ''
               OR LOWER(${publicColumn}) NOT REGEXP '^nexera_[a-z]+_[0-9a-f]{32}$'
               OR ${publicColumn} <> ?
             )`,
          [nextId, row.id_value, nextId]
        );

        if (result.affectedRows > 0) {
          backfilled += 1;
        }

        updated = true;
      } catch (error) {
        if (error?.code !== "ER_DUP_ENTRY") {
          throw error;
        }

        nextId = generateId();
      }
    }

    if (!updated) {
      throw new Error(`Unable to assign a unique public id for ${tableName} row ${row.id_value}.`);
    }
  }

  await ensureUniqueIndex(connection, tableName, indexName, `(${publicColumn})`);
  await ensureNotNull(connection, tableName, publicColumn, "VARCHAR(64) NOT NULL");

  const [missingRows] = await connection.execute(
    `SELECT COUNT(*) AS missing_count
     FROM ${tableName}
     WHERE ${publicColumn} IS NULL OR ${publicColumn} = ''`
  );

  return {
    backfilled,
    missing: Number(missingRows[0]?.missing_count || 0),
  };
}

async function migrateTarget(target) {
  const config = getDbConfig(target);
  const connection = await mysql.createConnection({ ...config, charset: "utf8mb4" });

  try {
    const developerResult = await backfillTable({
      connection,
      tableName: "Tenants",
      idColumn: "tenant_id",
      publicColumn: "public_developer_id",
      generateId: generatePublicDeveloperId,
      normalizeId: normalizePublicDeveloperId,
      indexName: "uniq_tenant_public_developer_id",
    });

    const roleResult = await backfillTable({
      connection,
      tableName: "TenantRoles",
      idColumn: "tenant_role_id",
      publicColumn: "public_role_id",
      generateId: generatePublicRoleId,
      normalizeId: normalizePublicRoleId,
      indexName: "uniq_tenant_role_public_id",
    });

    const sessionResult = await backfillTable({
      connection,
      tableName: "Sessions",
      idColumn: "session_id",
      publicColumn: "public_session_id",
      generateId: generatePublicSessionId,
      normalizeId: normalizePublicSessionId,
      indexName: "uniq_session_public_id",
    });

    console.log(
      `Public developer/role/session ids ready for ${target} (${config.database}): developer_backfilled=${developerResult.backfilled}, developer_missing=${developerResult.missing}, role_backfilled=${roleResult.backfilled}, role_missing=${roleResult.missing}, session_backfilled=${sessionResult.backfilled}, session_missing=${sessionResult.missing}`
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
  console.error("Public developer/role/session id migration failed:", error.message);
  process.exit(1);
});
