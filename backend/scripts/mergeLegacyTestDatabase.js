const path = require("path");
const fs = require("fs");
const dotenv = require("dotenv");
const mysql = require("mysql2/promise");

const envPath = path.join(__dirname, "..", ".env");
if (fs.existsSync(envPath)) {
  dotenv.config({ path: envPath });
}

function parseEnvValue(value) {
  return String(value || "").trim();
}

function parseArgs() {
  const options = {
    apply: false,
    sourceDb: parseEnvValue(process.env.LEGACY_TEST_DB_NAME),
    targetDb: parseEnvValue(process.env.DB_NAME),
  };

  for (const arg of process.argv.slice(2)) {
    if (arg === "--apply") {
      options.apply = true;
      continue;
    }

    if (arg.startsWith("--source-db=")) {
      options.sourceDb = parseEnvValue(arg.slice("--source-db=".length));
      continue;
    }

    if (arg.startsWith("--target-db=")) {
      options.targetDb = parseEnvValue(arg.slice("--target-db=".length));
    }
  }

  return options;
}

function assertSafeDatabaseName(name, label) {
  if (!/^[A-Za-z0-9_]+$/.test(name || "")) {
    throw new Error(`${label} must be a plain MySQL database name containing only letters, numbers, and underscores.`);
  }
}

function q(name) {
  assertSafeDatabaseName(name, "Database name");
  return `\`${name}\``;
}

async function queryCount(connection, sql) {
  const [rows] = await connection.query(sql);
  return Number(rows?.[0]?.total || 0);
}

async function collectPlan(connection, { sourceDb, targetDb }) {
  const source = q(sourceDb);
  const target = q(targetDb);

  return {
    sourceDb,
    targetDb,
    sandboxApiKeysToInsert: await queryCount(
      connection,
      `SELECT COUNT(*) AS total
       FROM ${source}.SandboxApplicationApiKeys sak
       LEFT JOIN ${target}.SandboxApplicationApiKeys existing
         ON existing.api_key_id = sak.api_key_id
         OR (existing.tenant_id = sak.tenant_id AND existing.app_id = sak.app_id)
       WHERE existing.sandbox_api_key_id IS NULL`
    ),
    tenantUsersToInsert: await queryCount(
      connection,
      `SELECT COUNT(*) AS total
       FROM ${source}.TenantUsers tu
       LEFT JOIN ${target}.TenantUsers existing
         ON existing.tenant_id = tu.tenant_id
        AND existing.app_id = tu.app_id
        AND existing.tenant_role_id = tu.tenant_role_id
        AND existing.email = tu.email
       WHERE existing.tenant_user_id IS NULL`
    ),
    tenantUserIdentitiesToInsert: await queryCount(
      connection,
      `SELECT COUNT(*) AS total
       FROM ${source}.UserIdentities ui
       INNER JOIN ${source}.TenantUsers stu
         ON ui.user_role = 'tenant_user'
        AND stu.tenant_user_id = ui.user_id
       INNER JOIN ${target}.TenantUsers ttu
         ON ttu.tenant_id = stu.tenant_id
        AND ttu.app_id = stu.app_id
        AND ttu.tenant_role_id = stu.tenant_role_id
        AND ttu.email = stu.email
       LEFT JOIN ${target}.UserIdentities existing
         ON existing.user_role = 'tenant_user'
        AND existing.provider = ui.provider
        AND existing.identifier = ui.identifier
       WHERE existing.identity_id IS NULL`
    ),
  };
}

async function applyMerge(connection, { sourceDb, targetDb }) {
  const source = q(sourceDb);
  const target = q(targetDb);

  const [apiKeyResult] = await connection.query(
    `INSERT IGNORE INTO ${target}.SandboxApplicationApiKeys
      (api_key_id, tenant_id, app_id, api_key_secret_hash, status, permission_scope_json,
       last_used_at, rotated_at, created_at)
     SELECT sak.api_key_id, sak.tenant_id, sak.app_id, sak.api_key_secret_hash, sak.status,
            sak.permission_scope_json, sak.last_used_at, sak.rotated_at, sak.created_at
     FROM ${source}.SandboxApplicationApiKeys sak`
  );

  const [tenantUserResult] = await connection.query(
    `INSERT IGNORE INTO ${target}.TenantUsers
      (public_user_id, tenant_id, app_id, tenant_role_id, name, email, password_hash,
       account_status, email_verified, failed_login_attempts, last_failed_login_at,
       locked_until, status_changed_at, status_reason, created_at, updated_at,
       created_via_test_credentials, test_data_expires_at)
     SELECT tu.public_user_id, tu.tenant_id, tu.app_id, tu.tenant_role_id, tu.name, tu.email,
            tu.password_hash, tu.account_status, tu.email_verified, tu.failed_login_attempts,
            tu.last_failed_login_at, tu.locked_until, tu.status_changed_at, tu.status_reason,
            tu.created_at, tu.updated_at, 0, NULL
     FROM ${source}.TenantUsers tu
     LEFT JOIN ${target}.TenantUsers existing
       ON existing.tenant_id = tu.tenant_id
      AND existing.app_id = tu.app_id
      AND existing.tenant_role_id = tu.tenant_role_id
      AND existing.email = tu.email
     WHERE existing.tenant_user_id IS NULL`
  );

  const [identityResult] = await connection.query(
    `INSERT IGNORE INTO ${target}.UserIdentities
      (tenant_id, user_role, user_id, provider, identifier, provider_subject, provider_email,
       provider_email_verified, provider_metadata_json, is_verified, linked_at, last_login_at, created_at)
     SELECT ui.tenant_id, 'tenant_user', ttu.tenant_user_id, ui.provider, ui.identifier,
            ui.provider_subject, ui.provider_email, ui.provider_email_verified,
            ui.provider_metadata_json, ui.is_verified, ui.linked_at, ui.last_login_at, ui.created_at
     FROM ${source}.UserIdentities ui
     INNER JOIN ${source}.TenantUsers stu
       ON ui.user_role = 'tenant_user'
      AND stu.tenant_user_id = ui.user_id
     INNER JOIN ${target}.TenantUsers ttu
       ON ttu.tenant_id = stu.tenant_id
      AND ttu.app_id = stu.app_id
      AND ttu.tenant_role_id = stu.tenant_role_id
      AND ttu.email = stu.email`
  );

  return {
    sandboxApiKeysInserted: apiKeyResult.affectedRows || 0,
    tenantUsersInserted: tenantUserResult.affectedRows || 0,
    tenantUserIdentitiesInserted: identityResult.affectedRows || 0,
  };
}

async function main() {
  const options = parseArgs();
  assertSafeDatabaseName(options.sourceDb, "source-db");
  assertSafeDatabaseName(options.targetDb, "target-db");

  if (options.sourceDb === options.targetDb) {
    throw new Error("source-db and target-db must be different for the legacy merge.");
  }

  const connection = await mysql.createConnection({
    host: parseEnvValue(process.env.DB_HOST),
    port: Number(process.env.DB_PORT || 3306),
    user: parseEnvValue(process.env.DB_USER),
    password: parseEnvValue(process.env.DB_PASSWORD),
    multipleStatements: false,
  });

  try {
    const plan = await collectPlan(connection, options);
    console.log(JSON.stringify({ mode: options.apply ? "apply" : "dry-run", plan }, null, 2));

    if (!options.apply) {
      return;
    }

    await connection.beginTransaction();
    const result = await applyMerge(connection, options);
    await connection.commit();
    console.log(JSON.stringify({ applied: true, result }, null, 2));
  } catch (error) {
    try {
      await connection.rollback();
    } catch (rollbackError) {
      // Ignore rollback errors after dry-run or failed connection state.
    }
    throw error;
  } finally {
    await connection.end();
  }
}

main().catch((error) => {
  console.error("Legacy test database merge failed:", error);
  process.exitCode = 1;
});
