const pool = require("../config/db");
const { ensureActiveSigningKey } = require("./tokenService");
const {
  generatePublicTenantUserId,
  generatePublicRoleId,
  generatePublicSessionId,
  generatePublicDeveloperId,
  generatePublicPasskeyId,
  generatePublicTotpFactorId,
} = require("../utils/publicIds");
const { CREATE_SANDBOX_APPLICATION_API_KEYS_SQL } = require("./sandboxApiKeyService");

async function columnExists(tableName, columnName) {
  const [rows] = await pool.execute(
    `
      SELECT COUNT(*) AS column_count
      FROM information_schema.COLUMNS
      WHERE TABLE_SCHEMA = DATABASE()
        AND TABLE_NAME = ?
        AND COLUMN_NAME = ?
    `,
    [tableName, columnName]
  );

  return Number(rows?.[0]?.column_count || 0) > 0;
}

async function ensureColumn(tableName, columnName, definition) {
  const exists = await columnExists(tableName, columnName);

  if (exists) {
    return;
  }

  await pool.execute(`ALTER TABLE \`${tableName}\` ADD COLUMN \`${columnName}\` ${definition}`);
}

async function indexExists(tableName, indexName) {
  const [rows] = await pool.execute(
    `
      SELECT COUNT(*) AS index_count
      FROM information_schema.STATISTICS
      WHERE TABLE_SCHEMA = DATABASE()
        AND TABLE_NAME = ?
        AND INDEX_NAME = ?
    `,
    [tableName, indexName]
  );

  return Number(rows?.[0]?.index_count || 0) > 0;
}

async function ensureUniqueIndex(tableName, indexName, definitionSql) {
  const exists = await indexExists(tableName, indexName);

  if (exists) {
    return;
  }

  await pool.execute(`ALTER TABLE \`${tableName}\` ADD UNIQUE INDEX \`${indexName}\` ${definitionSql}`);
}

async function dropIndexIfExists(tableName, indexName) {
  const exists = await indexExists(tableName, indexName);
  if (!exists) {
    return;
  }

  await pool.execute(`ALTER TABLE \`${tableName}\` DROP INDEX \`${indexName}\``);
}

async function dropColumnIfExists(tableName, columnName) {
  const exists = await columnExists(tableName, columnName);
  if (!exists) {
    return;
  }

  await pool.execute(`ALTER TABLE \`${tableName}\` DROP COLUMN \`${columnName}\``);
}

async function ensureIndex(tableName, indexName, definitionSql) {
  const exists = await indexExists(tableName, indexName);

  if (exists) {
    return;
  }

  await pool.execute(`ALTER TABLE \`${tableName}\` ADD INDEX \`${indexName}\` ${definitionSql}`);
}

async function ensureColumnDefinition(tableName, columnName, definition) {
  const exists = await columnExists(tableName, columnName);

  if (!exists) {
    return;
  }

  await pool.execute(`ALTER TABLE \`${tableName}\` MODIFY COLUMN \`${columnName}\` ${definition}`);
}

async function foreignKeyExists(tableName, constraintName) {
  const [rows] = await pool.execute(
    `
      SELECT COUNT(*) AS fk_count
      FROM information_schema.KEY_COLUMN_USAGE
      WHERE TABLE_SCHEMA = DATABASE()
        AND TABLE_NAME = ?
        AND CONSTRAINT_NAME = ?
        AND REFERENCED_TABLE_NAME IS NOT NULL
    `,
    [tableName, constraintName]
  );

  return Number(rows?.[0]?.fk_count || 0) > 0;
}

async function ensureForeignKey(tableName, constraintName, definitionSql) {
  const exists = await foreignKeyExists(tableName, constraintName);

  if (exists) {
    return;
  }

  await pool.execute(`ALTER TABLE \`${tableName}\` ADD CONSTRAINT \`${constraintName}\` ${definitionSql}`);
}

async function tableExists(tableName) {
  const [rows] = await pool.execute(
    `
      SELECT COUNT(*) AS table_count
      FROM information_schema.TABLES
      WHERE TABLE_SCHEMA = DATABASE()
        AND TABLE_NAME = ?
    `,
    [tableName]
  );

  return Number(rows?.[0]?.table_count || 0) > 0;
}

async function ensureApplicationsSchema() {
  await ensureColumn("Applications", "client_id", "VARCHAR(128) DEFAULT NULL");
  await ensureColumn("Applications", "client_secret_hash", "VARCHAR(255) DEFAULT NULL");
  await ensureColumn("Applications", "client_secret_encrypted", "LONGTEXT DEFAULT NULL");
  await ensureColumn("Applications", "environment", "ENUM('development','staging','production') NOT NULL DEFAULT 'production'");
  await ensureColumnDefinition("Applications", "environment", "ENUM('development','staging','production') NOT NULL DEFAULT 'production'");
  await ensureColumn("Applications", "supports_web", "BOOLEAN NOT NULL DEFAULT TRUE");
  await ensureColumn("Applications", "supports_mobile", "BOOLEAN NOT NULL DEFAULT FALSE");
  await ensureColumn("Applications", "email_setup_status", "ENUM('required','skipped','configured') NOT NULL DEFAULT 'required'");
  await ensureColumnDefinition("Applications", "email_setup_status", "ENUM('required','skipped','configured') NOT NULL DEFAULT 'required'");
  await ensureColumn("Applications", "setup_status", "ENUM('draft','configuring','active','disabled') NOT NULL DEFAULT 'draft'");
  await ensureColumnDefinition("Applications", "setup_status", "ENUM('draft','configuring','active','disabled') NOT NULL DEFAULT 'draft'");
  await ensureColumn("Applications", "activated_at", "DATETIME DEFAULT NULL");
  await ensureColumn("Applications", "api_credentials_generated_at", "DATETIME DEFAULT NULL");
  await ensureColumn("Applications", "service_status", "ENUM('active','grace_period','stopped') NOT NULL DEFAULT 'active'");
  await ensureColumn("Applications", "service_stopped_at", "DATETIME DEFAULT NULL");
  await ensureColumn("Applications", "service_stop_reason", "ENUM('none','overdue_invoice') NOT NULL DEFAULT 'none'");
  await ensureColumn("Applications", "auth_mode", "ENUM('central_session','local_jwt','hybrid') NOT NULL DEFAULT 'central_session'");
  await ensureColumn("Applications", "allow_central_validation", "TINYINT(1) NOT NULL DEFAULT 1");
  await ensureColumn("Applications", "issue_jwt_access_tokens", "TINYINT(1) NOT NULL DEFAULT 0");
  await ensureColumn("Applications", "issue_id_tokens", "TINYINT(1) NOT NULL DEFAULT 0");
  await ensureColumn("Applications", "allow_revocation_feed", "TINYINT(1) NOT NULL DEFAULT 0");
  await ensureColumn("Applications", "access_token_ttl_seconds", "INT NOT NULL DEFAULT 900");
  await ensureColumn("Applications", "id_token_ttl_seconds", "INT NOT NULL DEFAULT 900");
  await ensureColumn("Applications", "refresh_token_ttl_seconds", "INT NOT NULL DEFAULT 2592000");
  await pool.execute(
    `UPDATE Applications
     SET service_stop_reason = 'none',
         service_status = CASE WHEN service_status = 'stopped' THEN 'active' ELSE service_status END,
         service_stopped_at = NULL
     WHERE service_stop_reason = 'missing_payment_method'`
  );
  await ensureColumnDefinition("Applications", "service_stop_reason", "ENUM('none','overdue_invoice','billing','admin','security','tenant_stopped','other') NOT NULL DEFAULT 'none'");
  await ensureColumnDefinition("Applications", "auth_mode", "ENUM('central_session','local_jwt','hybrid') NOT NULL DEFAULT 'central_session'");
  await dropColumnIfExists("Applications", "billing_grace_ends_at");
  await ensureColumn("Applications", "web_session_timeout_hours", "INT NOT NULL DEFAULT 10");
  await ensureColumn("Applications", "mobile_session_timeout_months", "INT NOT NULL DEFAULT 6");
  await ensureColumn("Applications", "require_email_verification", "BOOLEAN NOT NULL DEFAULT TRUE");
  await ensureUniqueIndex("Applications", "uniq_application_client_id", "(client_id)");
  await ensureIndex("Applications", "idx_applications_setup_status", "(setup_status)");
  await ensureIndex("Applications", "idx_applications_service_status", "(service_status)");
  await ensureIndex("Applications", "idx_applications_auth_mode", "(auth_mode)");
  await ensureIndex("Applications", "idx_applications_validation_state", "(tenant_id, status, setup_status, service_status)");

  await pool.execute(
    `UPDATE Applications
     SET client_id = CONCAT('nexera_client_', LOWER(REPLACE(UUID(), '-', '')))
     WHERE client_id IS NULL
        OR client_id = ''
        OR LOWER(client_id) NOT REGEXP '^nexera_client_[0-9a-f]{32}$'`
  );

  if (await tableExists("AuthorizationCodes")) {
    await pool.execute(
      `UPDATE AuthorizationCodes ac
       INNER JOIN Applications a ON a.app_id = ac.app_id
       SET ac.client_id = a.client_id
       WHERE ac.client_id IS NULL
          OR ac.client_id = ''
          OR ac.client_id <> a.client_id`
    );
  }

  await pool.execute(
    `UPDATE Applications
     SET supports_web = CASE WHEN app_type = 'mobile' THEN FALSE ELSE TRUE END,
         supports_mobile = CASE WHEN app_type = 'mobile' THEN TRUE ELSE supports_mobile END
     WHERE app_type = 'mobile'`
  );

  await pool.execute(
    `UPDATE Applications
     SET setup_status = CASE WHEN status = 'disabled' THEN 'disabled' ELSE 'active' END
     WHERE setup_status IS NULL`
  );

  await pool.execute(
    `UPDATE Applications
     SET activated_at = COALESCE(activated_at, created_at)
     WHERE setup_status = 'active'
       AND activated_at IS NULL`
  );

  await pool.execute(
    `UPDATE Applications
     SET web_session_timeout_hours = 10
     WHERE web_session_timeout_hours IS NULL OR web_session_timeout_hours <= 0`
  );

  await pool.execute(
    `UPDATE Applications
     SET mobile_session_timeout_months = 6
     WHERE mobile_session_timeout_months IS NULL OR mobile_session_timeout_months <= 0`
  );

  await pool.execute(
    `UPDATE Applications
     SET require_email_verification = TRUE
     WHERE require_email_verification IS NULL`
  );

  await pool.execute(
    `UPDATE Applications
     SET access_token_ttl_seconds = 900
     WHERE access_token_ttl_seconds IS NULL
        OR access_token_ttl_seconds < 300
        OR access_token_ttl_seconds > 3600`
  );

  await pool.execute(
    `UPDATE Applications
     SET id_token_ttl_seconds = 900
     WHERE id_token_ttl_seconds IS NULL
        OR id_token_ttl_seconds < 300
        OR id_token_ttl_seconds > 3600`
  );

  await pool.execute(
    `UPDATE Applications
     SET refresh_token_ttl_seconds = 2592000
     WHERE refresh_token_ttl_seconds IS NULL
        OR refresh_token_ttl_seconds < 3600`
  );
}

async function ensureTenantsSchema() {
  await ensureColumn("Tenants", "public_developer_id", "VARCHAR(64) DEFAULT NULL");
  await ensureColumn("Tenants", "owner_name", "VARCHAR(120) DEFAULT NULL");
  await ensureColumn("Tenants", "email", "VARCHAR(190) DEFAULT NULL");
  await ensureColumn("Tenants", "password_hash", "VARCHAR(255) DEFAULT NULL");
  await ensureColumn("Tenants", "account_status", "ENUM('active','suspended','disabled') NOT NULL DEFAULT 'active'");
  await ensureColumn("Tenants", "failed_login_attempts", "INT NOT NULL DEFAULT 0");
  await ensureColumn("Tenants", "last_failed_login_at", "DATETIME DEFAULT NULL");
  await ensureColumn("Tenants", "locked_until", "DATETIME DEFAULT NULL");
  await ensureColumn("Tenants", "unlimited_api_access", "TINYINT(1) NOT NULL DEFAULT 0");
  await ensureColumn("Tenants", "service_status", "ENUM('active','stopped') NOT NULL DEFAULT 'active'");
  await ensureColumn("Tenants", "service_stopped_at", "DATETIME DEFAULT NULL");
  await ensureColumn("Tenants", "service_stop_reason", "ENUM('none','billing','admin','security','other') NOT NULL DEFAULT 'none'");
  await backfillDeveloperPublicIds();
  await ensureUniqueIndex("Tenants", "uniq_tenant_public_developer_id", "(public_developer_id)");
  await ensureColumnDefinition("Tenants", "public_developer_id", "VARCHAR(64) NOT NULL");
  await ensureUniqueIndex("Tenants", "uniq_tenant_email", "(email)");
  await ensureIndex("Tenants", "idx_tenants_unlimited_api_access", "(unlimited_api_access)");
  await ensureIndex("Tenants", "idx_tenants_service_status", "(service_status)");

  if (await tableExists("Developers")) {
    await pool.execute(
      `UPDATE Tenants t
       INNER JOIN Developers d ON d.tenant_id = t.tenant_id
       SET t.owner_name = d.name,
           t.email = d.email,
           t.password_hash = d.password_hash,
           t.account_status = d.account_status,
           t.failed_login_attempts = d.failed_login_attempts,
           t.last_failed_login_at = d.last_failed_login_at,
           t.locked_until = d.locked_until`
    );
  }
}

async function backfillDeveloperPublicIds() {
  const tableReady = await tableExists("Tenants");
  if (!tableReady || !(await columnExists("Tenants", "public_developer_id"))) {
    return;
  }

  const [rows] = await pool.execute(
    `SELECT tenant_id
     FROM Tenants
     WHERE public_developer_id IS NULL OR public_developer_id = ''
     ORDER BY tenant_id ASC`
  );

  for (const row of rows) {
    let updated = false;
    for (let attempt = 0; attempt < 5 && !updated; attempt += 1) {
      try {
        await pool.execute(
          `UPDATE Tenants
           SET public_developer_id = ?
           WHERE tenant_id = ?
             AND (public_developer_id IS NULL OR public_developer_id = '')`,
          [generatePublicDeveloperId(), row.tenant_id]
        );
        updated = true;
      } catch (error) {
        if (error?.code !== "ER_DUP_ENTRY") {
          throw error;
        }
      }
    }

    if (!updated) {
      throw new Error("Unable to assign a unique public developer id.");
    }
  }
}

async function ensureBillingSchema() {
  await pool.execute("DROP TABLE IF EXISTS ApplicationPaymentMethods");
  await pool.execute("DROP TABLE IF EXISTS TenantPaymentMethods");
  await dropColumnIfExists("TenantInvoices", "payment_collection_mode");
  await dropColumnIfExists("TenantInvoices", "razorpay_invoice_id");
  await dropIndexIfExists("TenantBillingProfiles", "idx_tenant_billing_grace");
  await dropColumnIfExists("TenantBillingProfiles", "razorpay_customer_id");
  await dropColumnIfExists("TenantBillingProfiles", "card_mandatory_grace_started_at");
  await dropColumnIfExists("TenantBillingProfiles", "card_mandatory_grace_ends_at");
  await pool.execute(
    `UPDATE TenantBillingProfiles
     SET service_stop_reason = 'none',
         billing_status = CASE WHEN billing_status = 'payment_required' THEN 'active' ELSE billing_status END,
         service_stopped_at = NULL
     WHERE service_stop_reason = 'missing_payment_method'`
  );
  await ensureColumnDefinition("TenantBillingProfiles", "billing_status", "ENUM('active','grace_period','suspended') NOT NULL DEFAULT 'active'");
  await ensureColumnDefinition("TenantBillingProfiles", "service_stop_reason", "ENUM('none','overdue_invoice','billing','admin','security','other') NOT NULL DEFAULT 'none'");
}

async function ensureBillingAutopaySchema() {
  await pool.execute(`
    CREATE TABLE IF NOT EXISTS TenantAutopayMandates (
      tenant_id BIGINT PRIMARY KEY,
      mandate_reference CHAR(36) NOT NULL,
      merchant_fingerprint CHAR(64) NOT NULL,
      status ENUM('pending','active','revoking') NOT NULL,
      max_amount_paise INT UNSIGNED NOT NULL,
      registration_id VARCHAR(190) NOT NULL,
      authorization_url VARCHAR(512) DEFAULT NULL,
      customer_id VARCHAR(190) DEFAULT NULL,
      token_id VARCHAR(190) DEFAULT NULL,
      activated_at DATETIME DEFAULT NULL,
      last_checked_at DATETIME DEFAULT NULL,
      UNIQUE KEY uniq_tenant_autopay_registration (registration_id),
      KEY idx_tenant_autopay_status (status, last_checked_at),
      CONSTRAINT fk_tenant_autopay_tenant FOREIGN KEY (tenant_id) REFERENCES Tenants(tenant_id) ON DELETE CASCADE
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);
  await ensureColumn("TenantInvoices", "autopay_status", "ENUM('not_attempted','notice_pending','submitting','processing','failed','skipped','paid') NOT NULL DEFAULT 'not_attempted'");
  await ensureColumn("TenantInvoices", "autopay_order_id", "VARCHAR(190) DEFAULT NULL");
  await ensureColumn("TenantInvoices", "autopay_payment_id", "VARCHAR(190) DEFAULT NULL");
  await ensureColumn("TenantInvoices", "autopay_mandate_reference", "CHAR(36) DEFAULT NULL");
  await ensureColumn("TenantInvoices", "autopay_merchant_fingerprint", "CHAR(64) DEFAULT NULL");
  await ensureColumn("TenantInvoices", "autopay_amount_paise", "INT UNSIGNED DEFAULT NULL");
  await ensureColumn("TenantInvoices", "autopay_last_checked_at", "DATETIME DEFAULT NULL");
  await ensureColumn("TenantInvoices", "autopay_fallback_notified_at", "DATETIME DEFAULT NULL");
  await ensureIndex("TenantInvoices", "idx_tenant_invoice_autopay_status", "(autopay_status, autopay_last_checked_at)");
}

async function ensureTenantEmailConfigsSchema() {
  await ensureColumn("TenantEmailConfigs", "app_id", "BIGINT DEFAULT NULL");
  await ensureColumn("TenantEmailConfigs", "incoming_email", "VARCHAR(255) DEFAULT NULL");
  await ensureColumn("TenantEmailConfigs", "incoming_host", "VARCHAR(255) DEFAULT NULL");
  await ensureColumn("TenantEmailConfigs", "incoming_port", "INT DEFAULT NULL");
  await ensureColumn("TenantEmailConfigs", "incoming_password_encrypted", "LONGTEXT DEFAULT NULL");
  await ensureColumn("TenantEmailConfigs", "outgoing_email", "VARCHAR(255) DEFAULT NULL");
  await ensureColumn("TenantInvoices", "pricing_snapshot_json", "LONGTEXT DEFAULT NULL");
  await ensureColumn("TenantInvoices", "razorpay_order_id", "VARCHAR(190) DEFAULT NULL");
  await ensureColumn("TenantInvoices", "razorpay_payment_id", "VARCHAR(190) DEFAULT NULL");
  await ensureColumn("TenantInvoices", "razorpay_signature", "VARCHAR(255) DEFAULT NULL");
  await ensureColumn("TenantInvoices", "payment_attempted_at", "DATETIME DEFAULT NULL");
  await ensureColumn("TenantInvoices", "payment_error", "TEXT DEFAULT NULL");
  await ensureColumn("TenantInvoiceLineItems", "pricing_snapshot_json", "LONGTEXT DEFAULT NULL");

  if (await columnExists("TenantEmailConfigs", "template_html")) {
    await ensureColumn("TenantEmailConfigs", "template_html_signup", "LONGTEXT DEFAULT NULL");
    await pool.execute(
      `UPDATE TenantEmailConfigs
       SET template_html_signup = COALESCE(template_html_signup, template_html)
       WHERE template_html IS NOT NULL`
    );
    await dropColumnIfExists("TenantEmailConfigs", "template_html");
  }

  await ensureColumn("TenantEmailConfigs", "template_html_signup", "LONGTEXT DEFAULT NULL");
  await ensureColumn("TenantEmailConfigs", "template_html_login", "LONGTEXT DEFAULT NULL");
  await ensureColumn("TenantEmailConfigs", "template_html_forgot_password", "LONGTEXT DEFAULT NULL");
  await ensureColumn("TenantEmailConfigs", "template_html_email_verification", "LONGTEXT DEFAULT NULL");
  await ensureColumn("TenantEmailConfigs", "template_html_email_change_otp", "LONGTEXT DEFAULT NULL");
  await dropColumnIfExists("TenantEmailConfigs", "template_format");
  await dropColumnIfExists("TenantEmailConfigs", "preview_context_json");
  await dropColumnIfExists("TenantEmailConfigs", "template_json");

  await pool.execute(
    `UPDATE TenantEmailConfigs tec
     INNER JOIN (
       SELECT tenant_id, MIN(app_id) AS app_id
       FROM Applications
       GROUP BY tenant_id
     ) app_map ON app_map.tenant_id = tec.tenant_id
     SET tec.app_id = app_map.app_id
     WHERE tec.app_id IS NULL`
  );

  await pool.execute(
    `UPDATE TenantEmailConfigs
     SET incoming_email = COALESCE(incoming_email, from_email),
         outgoing_email = COALESCE(outgoing_email, smtp_username, from_email)
     WHERE incoming_email IS NULL
        OR outgoing_email IS NULL`
  );

  await ensureColumnDefinition("TenantEmailConfigs", "app_id", "BIGINT NOT NULL");
  await dropIndexIfExists("TenantEmailConfigs", "uniq_tenant_email_config");
  await ensureUniqueIndex("TenantEmailConfigs", "uniq_tenant_email_config_app", "(app_id)");
  await ensureForeignKey(
    "TenantEmailConfigs",
    "fk_tenant_email_config_app",
    "FOREIGN KEY (app_id) REFERENCES Applications(app_id) ON DELETE CASCADE"
  );
}

async function ensureTenantRolesSchema() {
  await ensureColumn("TenantRoles", "public_role_id", "VARCHAR(64) DEFAULT NULL");
  await ensureColumn("TenantRoles", "web_session_timeout_value", "INT NOT NULL DEFAULT 10");
  await ensureColumn("TenantRoles", "web_session_timeout_unit", "ENUM('hours','days','months') NOT NULL DEFAULT 'hours'");
  await ensureColumn("TenantRoles", "mobile_session_timeout_value", "INT NOT NULL DEFAULT 6");
  await ensureColumn("TenantRoles", "mobile_session_timeout_unit", "ENUM('hours','days','months') NOT NULL DEFAULT 'months'");
  await ensureColumn("TenantRoles", "require_signup_otp", "BOOLEAN NOT NULL DEFAULT TRUE");
  await ensureColumn("TenantRoles", "totp_mfa_policy", "ENUM('off','optional','required') NOT NULL DEFAULT 'optional'");
  await backfillTenantRolePublicIds();
  await ensureUniqueIndex("TenantRoles", "uniq_tenant_role_public_id", "(public_role_id)");
  await ensureColumnDefinition("TenantRoles", "public_role_id", "VARCHAR(64) NOT NULL");
  await dropIndexIfExists("TenantRoles", "idx_tenant_role_default");
  await dropColumnIfExists("TenantRoles", "is_default");
  await ensureIndex("TenantRoles", "idx_tenant_role_status", "(tenant_id, app_id, status)");
}

async function backfillTenantRolePublicIds() {
  const tableReady = await tableExists("TenantRoles");
  if (!tableReady || !(await columnExists("TenantRoles", "public_role_id"))) {
    return;
  }

  const [rows] = await pool.execute(
    `SELECT tenant_role_id
     FROM TenantRoles
     WHERE public_role_id IS NULL OR public_role_id = ''
     ORDER BY tenant_role_id ASC`
  );

  for (const row of rows) {
    let updated = false;
    for (let attempt = 0; attempt < 5 && !updated; attempt += 1) {
      try {
        await pool.execute(
          `UPDATE TenantRoles
           SET public_role_id = ?
           WHERE tenant_role_id = ?
             AND (public_role_id IS NULL OR public_role_id = '')`,
          [generatePublicRoleId(), row.tenant_role_id]
        );
        updated = true;
      } catch (error) {
        if (error?.code !== "ER_DUP_ENTRY") {
          throw error;
        }
      }
    }

    if (!updated) {
      throw new Error("Unable to assign a unique public role id.");
    }
  }
}

async function ensureTenantUsersSchema() {
  await ensureColumn("TenantUsers", "public_user_id", "VARCHAR(64) DEFAULT NULL");
  await backfillTenantUserPublicIds();
  await ensureUniqueIndex("TenantUsers", "uniq_tenant_user_public_id", "(public_user_id)");
  await ensureColumnDefinition("TenantUsers", "public_user_id", "VARCHAR(64) NOT NULL");
  await ensureColumnDefinition("TenantUsers", "password_hash", "VARCHAR(255) DEFAULT NULL");
  await ensureColumnDefinition(
    "TenantUsers",
    "account_status",
    "ENUM('active','suspended','disabled','banned','deleted','locked') NOT NULL DEFAULT 'active'"
  );
  await ensureColumn("TenantUsers", "status_changed_at", "DATETIME DEFAULT NULL");
  await ensureColumn("TenantUsers", "status_reason", "VARCHAR(190) DEFAULT NULL");
  await ensureIndex("TenantUsers", "idx_tenant_user_account_status", "(account_status)");
}

async function ensureTestDataRetentionSchema() {
  const testDataTables = [
    ["TenantUsers", "idx_tu_test_exp"],
    ["PendingTenantUserSignups", "idx_ptus_test_exp"],
    ["Sessions", "idx_sessions_test_exp"],
    ["AuditLogs", "idx_audit_test_exp"],
    ["AuthEvents", "idx_auth_event_test_exp"],
    ["WebhookDeliveries", "idx_webhook_delivery_test_exp"],
    ["UsageEvents", "idx_usage_test_exp"],
    ["ValidationAuditLogs", "idx_validation_test_exp"],
    ["IssuedTokens", "idx_issued_test_exp"],
    ["AuthorizationCodes", "idx_auth_code_test_exp"],
    ["RevocationEvents", "idx_revocation_test_exp"],
    ["PasskeyChallenges", "idx_passkey_challenge_test_exp"],
    ["UserPasskeys", "idx_user_passkey_test_exp"],
    ["TotpLoginChallenges", "idx_totp_challenge_test_exp"],
    ["UserTotpFactors", "idx_user_totp_factor_test_exp"],
    ["UserTotpRecoveryCodes", "idx_user_totp_recovery_test_exp"],
  ];

  for (const [tableName, indexName] of testDataTables) {
    await ensureColumn(tableName, "created_via_test_credentials", "TINYINT(1) NOT NULL DEFAULT 0");
    await ensureColumn(tableName, "test_data_expires_at", "DATETIME DEFAULT NULL");
    await ensureIndex(tableName, indexName, "(created_via_test_credentials, test_data_expires_at)");
  }
}

async function backfillTenantUserPublicIds() {
  const tableReady = await tableExists("TenantUsers");
  if (!tableReady || !(await columnExists("TenantUsers", "public_user_id"))) {
    return;
  }

  const [rows] = await pool.execute(
    `SELECT tenant_user_id
     FROM TenantUsers
     WHERE public_user_id IS NULL OR public_user_id = ''
     ORDER BY tenant_user_id ASC`
  );

  for (const row of rows) {
    let updated = false;
    for (let attempt = 0; attempt < 5 && !updated; attempt += 1) {
      try {
        await pool.execute(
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
}

async function ensureSessionAndTokenValidationSchema() {
  await ensureColumn("Sessions", "public_session_id", "VARCHAR(64) DEFAULT NULL");
  await ensureColumn("Sessions", "role_code", "VARCHAR(4) DEFAULT NULL");
  await ensureColumn("Sessions", "platform", "ENUM('web','mobile') DEFAULT NULL");
  await ensureColumn("Sessions", "refresh_token_family", "VARCHAR(128) DEFAULT NULL");
  await ensureColumn("Sessions", "session_jti", "VARCHAR(128) DEFAULT NULL");
  await ensureColumn("Sessions", "mfa_method", "ENUM('none','totp','recovery_code') NOT NULL DEFAULT 'none'");
  await ensureColumn("Sessions", "mfa_verified_at", "DATETIME DEFAULT NULL");
  await ensureColumn("Sessions", "revoked_reason", "ENUM('none','logout','logout_all','user_disabled','role_disabled','app_disabled','tenant_disabled','billing_stop','service_stop','compromised','expired','admin_action','other') NOT NULL DEFAULT 'none'");
  await ensureColumn("Sessions", "last_validated_at", "DATETIME DEFAULT NULL");
  await backfillPublicSessionIds();
  await ensureUniqueIndex("Sessions", "uniq_session_public_id", "(public_session_id)");
  await ensureColumnDefinition("Sessions", "public_session_id", "VARCHAR(64) NOT NULL");
  await ensureIndex("Sessions", "idx_session_platform", "(platform)");
  await ensureIndex("Sessions", "idx_session_scope_status", "(tenant_id, app_id, tenant_role_id, status)");
  await ensureIndex("Sessions", "idx_session_validation", "(status, expires_at)");
  await ensureIndex("Sessions", "idx_session_jti", "(session_jti)");
  await ensureIndex("Sessions", "idx_session_refresh_family", "(refresh_token_family)");
  await ensureIndex("Sessions", "idx_session_mfa", "(mfa_method, mfa_verified_at)");

  await pool.execute(
    `UPDATE Sessions s
     INNER JOIN TenantRoles tr ON tr.tenant_role_id = s.tenant_role_id
     SET s.role_code = tr.role_code
     WHERE s.role_code IS NULL`
  );

  await pool.execute(
    `UPDATE Sessions
     SET refresh_token_family = CONCAT('session:', session_id)
     WHERE refresh_token_family IS NULL OR refresh_token_family = ''`
  );

  await pool.execute(
    `UPDATE Sessions
     SET session_jti = UUID()
     WHERE session_jti IS NULL OR session_jti = ''`
  );

  await ensureColumn("RefreshTokens", "previous_token_id", "BIGINT DEFAULT NULL");
  await ensureColumn("RefreshTokens", "replaced_by_token_id", "BIGINT DEFAULT NULL");
  await ensureColumn("RefreshTokens", "last_used_at", "DATETIME DEFAULT NULL");
  await ensureColumn("RefreshTokens", "reuse_detected_at", "DATETIME DEFAULT NULL");
  await ensureColumn("RefreshTokens", "reuse_detected_ip", "VARCHAR(64) DEFAULT NULL");
  await ensureColumn("RefreshTokens", "revoked_reason", "ENUM('none','rotation','logout','logout_all','reuse_detected','session_revoked','user_disabled','role_disabled','app_disabled','tenant_disabled','billing_stop','service_stop','compromised','expired','admin_action','other') NOT NULL DEFAULT 'none'");
  await ensureIndex("RefreshTokens", "idx_refresh_status_expiry", "(status, expires_at)");
  await ensureIndex("RefreshTokens", "idx_refresh_family_status", "(token_family, status)");

  await pool.execute(
    `UPDATE RefreshTokens rt
     INNER JOIN Sessions s ON s.session_id = rt.session_id
     SET rt.token_family = COALESCE(NULLIF(rt.token_family, ''), s.refresh_token_family)
     WHERE rt.token_family IS NULL OR rt.token_family = ''`
  );

  await pool.execute(
    `UPDATE Sessions s
     INNER JOIN (
       SELECT session_id, MIN(token_family) AS token_family
       FROM RefreshTokens
       WHERE token_family IS NOT NULL AND token_family <> ''
       GROUP BY session_id
     ) rt ON rt.session_id = s.session_id
     SET s.refresh_token_family = rt.token_family
     WHERE s.refresh_token_family IS NULL
        OR s.refresh_token_family = ''
        OR s.refresh_token_family = CONCAT('session:', s.session_id)`
  );

  await pool.execute(
    `UPDATE RefreshTokens
     SET last_used_at = used_at
     WHERE last_used_at IS NULL
       AND used_at IS NOT NULL`
  );
}

async function backfillPublicSessionIds() {
  const tableReady = await tableExists("Sessions");
  if (!tableReady || !(await columnExists("Sessions", "public_session_id"))) {
    return;
  }

  const [rows] = await pool.execute(
    `SELECT session_id
     FROM Sessions
     WHERE public_session_id IS NULL OR public_session_id = ''
     ORDER BY session_id ASC`
  );

  for (const row of rows) {
    let updated = false;
    for (let attempt = 0; attempt < 5 && !updated; attempt += 1) {
      try {
        await pool.execute(
          `UPDATE Sessions
           SET public_session_id = ?
           WHERE session_id = ?
             AND (public_session_id IS NULL OR public_session_id = '')`,
          [generatePublicSessionId(), row.session_id]
        );
        updated = true;
      } catch (error) {
        if (error?.code !== "ER_DUP_ENTRY") {
          throw error;
        }
      }
    }

    if (!updated) {
      throw new Error("Unable to assign a unique public session id.");
    }
  }
}

async function ensureUserIdentitiesSocialSchema() {
  await ensureColumnDefinition("UserIdentities", "provider", "ENUM('password','google','apple','facebook','passkey') NOT NULL");
  await ensureColumn("UserIdentities", "provider_email", "VARCHAR(190) DEFAULT NULL");
  await ensureColumn("UserIdentities", "provider_email_verified", "TINYINT(1) NOT NULL DEFAULT 0");
  await ensureColumn("UserIdentities", "provider_metadata_json", "LONGTEXT DEFAULT NULL");
  await ensureColumn("UserIdentities", "linked_at", "DATETIME DEFAULT NULL");
  await ensureColumn("UserIdentities", "last_login_at", "DATETIME DEFAULT NULL");
  await ensureUniqueIndex("UserIdentities", "uniq_identity_provider_subject", "(provider, provider_subject)");
}

async function backfillPasskeyPublicIds() {
  if (!(await tableExists("UserPasskeys")) || !(await columnExists("UserPasskeys", "public_passkey_id"))) {
    return;
  }

  const [rows] = await pool.execute(
    `SELECT passkey_id
     FROM UserPasskeys
     WHERE public_passkey_id IS NULL OR public_passkey_id = ''
     ORDER BY passkey_id ASC`
  );

  for (const row of rows) {
    let updated = false;
    for (let attempt = 0; attempt < 5 && !updated; attempt += 1) {
      try {
        await pool.execute(
          `UPDATE UserPasskeys
           SET public_passkey_id = ?
           WHERE passkey_id = ?`,
          [generatePublicPasskeyId(), row.passkey_id]
        );
        updated = true;
      } catch (error) {
        if (error?.code !== "ER_DUP_ENTRY") {
          throw error;
        }
      }
    }

    if (!updated) {
      throw new Error("Unable to assign a unique public passkey id.");
    }
  }
}

async function removeNonTenantPasskeyRows() {
  if (await tableExists("UserIdentities")) {
    await pool.execute(
      `DELETE FROM UserIdentities
       WHERE provider = 'passkey'
         AND user_role <> 'tenant_user'`
    );
  }

  if (await tableExists("PasskeyChallenges")) {
    await pool.execute(
      `DELETE FROM PasskeyChallenges
       WHERE user_role IS NOT NULL
         AND user_role <> 'tenant_user'`
    );
  }

  if (await tableExists("UserPasskeys")) {
    await pool.execute(
      `DELETE FROM UserPasskeys
       WHERE user_role <> 'tenant_user'`
    );
  }
}

async function ensurePasskeySchema() {
  await pool.execute(`
    CREATE TABLE IF NOT EXISTS PasskeyChallenges (
      passkey_challenge_id BIGINT PRIMARY KEY AUTO_INCREMENT,
      challenge_hash VARCHAR(255) NOT NULL,
      purpose ENUM('passkey_register','passkey_login') NOT NULL,
      tenant_id BIGINT DEFAULT NULL,
      app_id BIGINT DEFAULT NULL,
      tenant_role_id BIGINT DEFAULT NULL,
      user_role ENUM('tenant_user') DEFAULT NULL,
      user_id BIGINT DEFAULT NULL,
      email VARCHAR(190) DEFAULT NULL,
      platform ENUM('web','mobile') DEFAULT NULL,
      rp_id VARCHAR(255) NOT NULL,
      origin VARCHAR(512) NOT NULL,
      status ENUM('active','used','expired','revoked') NOT NULL DEFAULT 'active',
      expires_at DATETIME NOT NULL,
      used_at DATETIME DEFAULT NULL,
      revoked_at DATETIME DEFAULT NULL,
      ip_address VARCHAR(64) DEFAULT NULL,
      user_agent VARCHAR(255) DEFAULT NULL,
      meta_json LONGTEXT DEFAULT NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      created_via_test_credentials TINYINT(1) NOT NULL DEFAULT 0,
      test_data_expires_at DATETIME DEFAULT NULL,
      UNIQUE KEY uniq_passkey_challenge_hash (challenge_hash),
      KEY idx_passkey_challenge_lookup (purpose, status, expires_at),
      KEY idx_passkey_challenge_user (user_role, user_id),
      KEY idx_passkey_challenge_scope (tenant_id, app_id, tenant_role_id),
      KEY idx_passkey_challenge_test_exp (created_via_test_credentials, test_data_expires_at),
      CONSTRAINT fk_passkey_challenge_tenant FOREIGN KEY (tenant_id) REFERENCES Tenants(tenant_id) ON DELETE SET NULL,
      CONSTRAINT fk_passkey_challenge_app FOREIGN KEY (app_id) REFERENCES Applications(app_id) ON DELETE SET NULL,
      CONSTRAINT fk_passkey_challenge_role FOREIGN KEY (tenant_role_id) REFERENCES TenantRoles(tenant_role_id) ON DELETE SET NULL
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);

  await pool.execute(`
    CREATE TABLE IF NOT EXISTS UserPasskeys (
      passkey_id BIGINT PRIMARY KEY AUTO_INCREMENT,
      public_passkey_id VARCHAR(64) DEFAULT NULL,
      tenant_id BIGINT DEFAULT NULL,
      app_id BIGINT DEFAULT NULL,
      tenant_role_id BIGINT DEFAULT NULL,
      user_role ENUM('tenant_user') NOT NULL,
      user_id BIGINT NOT NULL,
      credential_id VARCHAR(512) NOT NULL,
      credential_public_key LONGTEXT NOT NULL,
      counter BIGINT NOT NULL DEFAULT 0,
      rp_id VARCHAR(255) NOT NULL,
      origin VARCHAR(512) NOT NULL,
      transports_json LONGTEXT DEFAULT NULL,
      device_type ENUM('singleDevice','multiDevice') DEFAULT NULL,
      backed_up TINYINT(1) NOT NULL DEFAULT 0,
      aaguid VARCHAR(64) DEFAULT NULL,
      name VARCHAR(190) DEFAULT NULL,
      status ENUM('active','revoked') NOT NULL DEFAULT 'active',
      last_used_at DATETIME DEFAULT NULL,
      revoked_at DATETIME DEFAULT NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      created_via_test_credentials TINYINT(1) NOT NULL DEFAULT 0,
      test_data_expires_at DATETIME DEFAULT NULL,
      UNIQUE KEY uniq_user_passkey_public_id (public_passkey_id),
      UNIQUE KEY uniq_user_passkey_credential (credential_id),
      KEY idx_user_passkey_user (user_role, user_id, status),
      KEY idx_user_passkey_scope (tenant_id, app_id, tenant_role_id, status),
      KEY idx_user_passkey_test_exp (created_via_test_credentials, test_data_expires_at),
      CONSTRAINT fk_user_passkey_tenant FOREIGN KEY (tenant_id) REFERENCES Tenants(tenant_id) ON DELETE SET NULL,
      CONSTRAINT fk_user_passkey_app FOREIGN KEY (app_id) REFERENCES Applications(app_id) ON DELETE SET NULL,
      CONSTRAINT fk_user_passkey_role FOREIGN KEY (tenant_role_id) REFERENCES TenantRoles(tenant_role_id) ON DELETE SET NULL
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);

  await ensureColumnDefinition("Sessions", "login_method", "ENUM('password','google','apple','facebook','passkey','otp') NOT NULL DEFAULT 'password'");
  await ensureColumnDefinition("UserIdentities", "provider", "ENUM('password','google','apple','facebook','passkey') NOT NULL");
  await removeNonTenantPasskeyRows();

  await ensureColumn("PasskeyChallenges", "created_via_test_credentials", "TINYINT(1) NOT NULL DEFAULT 0");
  await ensureColumn("PasskeyChallenges", "test_data_expires_at", "DATETIME DEFAULT NULL");
  await ensureColumn("UserPasskeys", "public_passkey_id", "VARCHAR(64) DEFAULT NULL");
  await ensureColumn("UserPasskeys", "created_via_test_credentials", "TINYINT(1) NOT NULL DEFAULT 0");
  await ensureColumn("UserPasskeys", "test_data_expires_at", "DATETIME DEFAULT NULL");
  await ensureColumn("UserPasskeys", "last_used_at", "DATETIME DEFAULT NULL");
  await ensureColumn("UserPasskeys", "revoked_at", "DATETIME DEFAULT NULL");
  await ensureColumn("UserPasskeys", "backed_up", "TINYINT(1) NOT NULL DEFAULT 0");
  await ensureColumn("UserPasskeys", "aaguid", "VARCHAR(64) DEFAULT NULL");
  await ensureColumn("UserPasskeys", "rp_id", "VARCHAR(255) DEFAULT NULL");
  await ensureColumn("UserPasskeys", "origin", "VARCHAR(512) DEFAULT NULL");
  await ensureColumn("PasskeyChallenges", "rp_id", "VARCHAR(255) DEFAULT NULL");
  await ensureColumn("PasskeyChallenges", "origin", "VARCHAR(512) DEFAULT NULL");
  await ensureColumnDefinition("PasskeyChallenges", "user_role", "ENUM('tenant_user') DEFAULT NULL");
  await ensureColumnDefinition("UserPasskeys", "user_role", "ENUM('tenant_user') NOT NULL");

  await backfillPasskeyPublicIds();
  await ensureUniqueIndex("UserPasskeys", "uniq_user_passkey_public_id", "(public_passkey_id)");
  await ensureUniqueIndex("UserPasskeys", "uniq_user_passkey_credential", "(credential_id)");
  await ensureIndex("UserPasskeys", "idx_user_passkey_user", "(user_role, user_id, status)");
  await ensureIndex("UserPasskeys", "idx_user_passkey_scope", "(tenant_id, app_id, tenant_role_id, status)");
  await ensureIndex("UserPasskeys", "idx_user_passkey_rp", "(rp_id, status)");
  await ensureIndex("UserPasskeys", "idx_user_passkey_test_exp", "(created_via_test_credentials, test_data_expires_at)");
  await ensureIndex("PasskeyChallenges", "idx_passkey_challenge_lookup", "(purpose, status, expires_at)");
  await ensureIndex("PasskeyChallenges", "idx_passkey_challenge_user", "(user_role, user_id)");
  await ensureIndex("PasskeyChallenges", "idx_passkey_challenge_scope", "(tenant_id, app_id, tenant_role_id)");
  await ensureIndex("PasskeyChallenges", "idx_passkey_challenge_rp", "(rp_id, status)");
  await ensureIndex("PasskeyChallenges", "idx_passkey_challenge_test_exp", "(created_via_test_credentials, test_data_expires_at)");
}

async function backfillTotpFactorPublicIds() {
  if (!(await tableExists("UserTotpFactors")) || !(await columnExists("UserTotpFactors", "public_totp_factor_id"))) {
    return;
  }

  const [rows] = await pool.execute(
    `SELECT totp_factor_id
     FROM UserTotpFactors
     WHERE public_totp_factor_id IS NULL OR public_totp_factor_id = ''
     ORDER BY totp_factor_id ASC`
  );

  for (const row of rows) {
    let updated = false;
    for (let attempt = 0; attempt < 5 && !updated; attempt += 1) {
      try {
        await pool.execute(
          `UPDATE UserTotpFactors
           SET public_totp_factor_id = ?
           WHERE totp_factor_id = ?`,
          [generatePublicTotpFactorId(), row.totp_factor_id]
        );
        updated = true;
      } catch (error) {
        if (error?.code !== "ER_DUP_ENTRY") {
          throw error;
        }
      }
    }

    if (!updated) {
      throw new Error("Unable to assign a unique public TOTP factor id.");
    }
  }
}

async function removeNonTenantTotpRows() {
  for (const tableName of ["TotpLoginChallenges", "UserTotpRecoveryCodes", "UserTotpFactors"]) {
    if (await tableExists(tableName)) {
      await pool.execute(
        `DELETE FROM ${tableName}
         WHERE user_role <> 'tenant_user'`
      );
    }
  }
}

async function ensureTotpMfaSchema() {
  await pool.execute(`
    CREATE TABLE IF NOT EXISTS UserTotpFactors (
      totp_factor_id BIGINT PRIMARY KEY AUTO_INCREMENT,
      public_totp_factor_id VARCHAR(64) DEFAULT NULL,
      tenant_id BIGINT DEFAULT NULL,
      app_id BIGINT DEFAULT NULL,
      tenant_role_id BIGINT DEFAULT NULL,
      user_role ENUM('tenant_user') NOT NULL,
      user_id BIGINT NOT NULL,
      secret_encrypted LONGTEXT NOT NULL,
      issuer VARCHAR(190) NOT NULL,
      account_label VARCHAR(255) NOT NULL,
      algorithm ENUM('SHA1') NOT NULL DEFAULT 'SHA1',
      digits TINYINT NOT NULL DEFAULT 6,
      period_seconds SMALLINT NOT NULL DEFAULT 30,
      status ENUM('pending','active','revoked') NOT NULL DEFAULT 'pending',
      expires_at DATETIME DEFAULT NULL,
      activated_at DATETIME DEFAULT NULL,
      last_used_at DATETIME DEFAULT NULL,
      revoked_at DATETIME DEFAULT NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      created_via_test_credentials TINYINT(1) NOT NULL DEFAULT 0,
      test_data_expires_at DATETIME DEFAULT NULL,
      UNIQUE KEY uniq_user_totp_factor_public_id (public_totp_factor_id),
      KEY idx_user_totp_factor_user (user_role, user_id, status),
      KEY idx_user_totp_factor_scope (tenant_id, app_id, tenant_role_id, status),
      KEY idx_user_totp_factor_test_exp (created_via_test_credentials, test_data_expires_at),
      CONSTRAINT fk_user_totp_factor_tenant FOREIGN KEY (tenant_id) REFERENCES Tenants(tenant_id) ON DELETE SET NULL,
      CONSTRAINT fk_user_totp_factor_app FOREIGN KEY (app_id) REFERENCES Applications(app_id) ON DELETE SET NULL,
      CONSTRAINT fk_user_totp_factor_role FOREIGN KEY (tenant_role_id) REFERENCES TenantRoles(tenant_role_id) ON DELETE SET NULL
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);

  await pool.execute(`
    CREATE TABLE IF NOT EXISTS UserTotpRecoveryCodes (
      recovery_code_id BIGINT PRIMARY KEY AUTO_INCREMENT,
      tenant_id BIGINT DEFAULT NULL,
      app_id BIGINT DEFAULT NULL,
      tenant_role_id BIGINT DEFAULT NULL,
      user_role ENUM('tenant_user') NOT NULL,
      user_id BIGINT NOT NULL,
      totp_factor_id BIGINT NOT NULL,
      code_hash VARCHAR(255) NOT NULL,
      status ENUM('active','used','revoked') NOT NULL DEFAULT 'active',
      used_at DATETIME DEFAULT NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      created_via_test_credentials TINYINT(1) NOT NULL DEFAULT 0,
      test_data_expires_at DATETIME DEFAULT NULL,
      KEY idx_user_totp_recovery_user (user_role, user_id, status),
      KEY idx_user_totp_recovery_factor (totp_factor_id, status),
      KEY idx_user_totp_recovery_scope (tenant_id, app_id, tenant_role_id, status),
      KEY idx_user_totp_recovery_test_exp (created_via_test_credentials, test_data_expires_at),
      CONSTRAINT fk_user_totp_recovery_factor FOREIGN KEY (totp_factor_id) REFERENCES UserTotpFactors(totp_factor_id) ON DELETE CASCADE,
      CONSTRAINT fk_user_totp_recovery_tenant FOREIGN KEY (tenant_id) REFERENCES Tenants(tenant_id) ON DELETE SET NULL,
      CONSTRAINT fk_user_totp_recovery_app FOREIGN KEY (app_id) REFERENCES Applications(app_id) ON DELETE SET NULL,
      CONSTRAINT fk_user_totp_recovery_role FOREIGN KEY (tenant_role_id) REFERENCES TenantRoles(tenant_role_id) ON DELETE SET NULL
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);

  await pool.execute(`
    CREATE TABLE IF NOT EXISTS TotpLoginChallenges (
      totp_challenge_id BIGINT PRIMARY KEY AUTO_INCREMENT,
      challenge_hash VARCHAR(255) NOT NULL,
      purpose ENUM('totp_login','totp_enrollment') NOT NULL,
      tenant_id BIGINT DEFAULT NULL,
      app_id BIGINT DEFAULT NULL,
      tenant_role_id BIGINT DEFAULT NULL,
      user_role ENUM('tenant_user') NOT NULL,
      user_id BIGINT NOT NULL,
      login_method ENUM('password','google','apple','facebook','passkey','otp') NOT NULL DEFAULT 'password',
      platform ENUM('web','mobile') DEFAULT NULL,
      status ENUM('active','used','expired','revoked') NOT NULL DEFAULT 'active',
      expires_at DATETIME NOT NULL,
      used_at DATETIME DEFAULT NULL,
      attempt_count INT NOT NULL DEFAULT 0,
      max_attempts INT NOT NULL DEFAULT 5,
      ip_address VARCHAR(64) DEFAULT NULL,
      user_agent VARCHAR(255) DEFAULT NULL,
      meta_json LONGTEXT DEFAULT NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      created_via_test_credentials TINYINT(1) NOT NULL DEFAULT 0,
      test_data_expires_at DATETIME DEFAULT NULL,
      UNIQUE KEY uniq_totp_challenge_hash (challenge_hash),
      KEY idx_totp_challenge_lookup (purpose, status, expires_at),
      KEY idx_totp_challenge_user (user_role, user_id),
      KEY idx_totp_challenge_scope (tenant_id, app_id, tenant_role_id),
      KEY idx_totp_challenge_test_exp (created_via_test_credentials, test_data_expires_at),
      CONSTRAINT fk_totp_challenge_tenant FOREIGN KEY (tenant_id) REFERENCES Tenants(tenant_id) ON DELETE SET NULL,
      CONSTRAINT fk_totp_challenge_app FOREIGN KEY (app_id) REFERENCES Applications(app_id) ON DELETE SET NULL,
      CONSTRAINT fk_totp_challenge_role FOREIGN KEY (tenant_role_id) REFERENCES TenantRoles(tenant_role_id) ON DELETE SET NULL
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);

  await ensureColumnDefinition("TenantRoles", "totp_mfa_policy", "ENUM('off','optional','required') NOT NULL DEFAULT 'optional'");
  await ensureColumn("Sessions", "mfa_method", "ENUM('none','totp','recovery_code') NOT NULL DEFAULT 'none'");
  await ensureColumn("Sessions", "mfa_verified_at", "DATETIME DEFAULT NULL");
  await ensureColumnDefinition("UserTotpFactors", "user_role", "ENUM('tenant_user') NOT NULL");
  await ensureColumnDefinition("UserTotpRecoveryCodes", "user_role", "ENUM('tenant_user') NOT NULL");
  await ensureColumnDefinition("TotpLoginChallenges", "user_role", "ENUM('tenant_user') NOT NULL");
  await removeNonTenantTotpRows();
  await backfillTotpFactorPublicIds();
  await ensureUniqueIndex("UserTotpFactors", "uniq_user_totp_factor_public_id", "(public_totp_factor_id)");
  await ensureIndex("UserTotpFactors", "idx_user_totp_factor_user", "(user_role, user_id, status)");
  await ensureIndex("UserTotpFactors", "idx_user_totp_factor_scope", "(tenant_id, app_id, tenant_role_id, status)");
  await ensureIndex("UserTotpFactors", "idx_user_totp_factor_test_exp", "(created_via_test_credentials, test_data_expires_at)");
  await ensureIndex("UserTotpRecoveryCodes", "idx_user_totp_recovery_user", "(user_role, user_id, status)");
  await ensureIndex("UserTotpRecoveryCodes", "idx_user_totp_recovery_factor", "(totp_factor_id, status)");
  await ensureIndex("UserTotpRecoveryCodes", "idx_user_totp_recovery_scope", "(tenant_id, app_id, tenant_role_id, status)");
  await ensureIndex("UserTotpRecoveryCodes", "idx_user_totp_recovery_test_exp", "(created_via_test_credentials, test_data_expires_at)");
  await ensureIndex("TotpLoginChallenges", "idx_totp_challenge_lookup", "(purpose, status, expires_at)");
  await ensureIndex("TotpLoginChallenges", "idx_totp_challenge_user", "(user_role, user_id)");
  await ensureIndex("TotpLoginChallenges", "idx_totp_challenge_scope", "(tenant_id, app_id, tenant_role_id)");
  await ensureIndex("TotpLoginChallenges", "idx_totp_challenge_test_exp", "(created_via_test_credentials, test_data_expires_at)");
  await ensureIndex("Sessions", "idx_session_mfa", "(mfa_method, mfa_verified_at)");
}

async function ensureApplicationSocialProvidersSchema() {
  await ensureColumnDefinition("ApplicationSocialProviders", "provider", "ENUM('google','apple','facebook') NOT NULL");
  await ensureColumn("ApplicationSocialProviders", "client_id", "VARCHAR(255) DEFAULT NULL");
  await ensureColumn("ApplicationSocialProviders", "client_secret_encrypted", "LONGTEXT DEFAULT NULL");
  await ensureColumn("ApplicationSocialProviders", "apple_team_id", "VARCHAR(64) DEFAULT NULL");
  await ensureColumn("ApplicationSocialProviders", "apple_key_id", "VARCHAR(64) DEFAULT NULL");
  await ensureColumn("ApplicationSocialProviders", "apple_private_key_encrypted", "LONGTEXT DEFAULT NULL");
  await ensureColumn("ApplicationSocialProviders", "scopes_json", "LONGTEXT DEFAULT NULL");
  await ensureColumnDefinition("ApplicationSocialProviders", "status", "ENUM('active','disabled') NOT NULL DEFAULT 'active'");
  await ensureUniqueIndex("ApplicationSocialProviders", "uniq_app_social_provider", "(app_id, provider)");
  await ensureIndex("ApplicationSocialProviders", "idx_app_social_provider_tenant", "(tenant_id)");
  await ensureIndex("ApplicationSocialProviders", "idx_app_social_provider_status", "(status)");
}

async function backfillApplicationSettingsIntoFirstTenantRole() {
  if (!(await tableExists("TenantRoles")) || !(await tableExists("Applications"))) {
    return;
  }

  const [rows] = await pool.execute(
    `SELECT r.tenant_role_id, r.tenant_id, r.app_id, r.created_at,
            a.web_session_timeout_hours, a.mobile_session_timeout_months, a.require_email_verification
     FROM TenantRoles r
     INNER JOIN Applications a ON a.app_id = r.app_id
     ORDER BY r.tenant_id ASC, r.app_id ASC, r.created_at ASC, r.tenant_role_id ASC`
  );

  const grouped = new Map();
  for (const row of rows) {
    const key = `${row.tenant_id}:${row.app_id}`;
    const group = grouped.get(key) || [];
    group.push(row);
    grouped.set(key, group);
  }

  for (const group of grouped.values()) {
    const firstRole = group[0];
    if (!firstRole) {
      continue;
    }

    await pool.execute(
      `UPDATE TenantRoles
       SET web_session_timeout_value = ?,
           web_session_timeout_unit = 'hours',
           mobile_session_timeout_value = ?,
           mobile_session_timeout_unit = 'months',
           require_signup_otp = ?
       WHERE tenant_role_id = ?`,
      [
        Number(firstRole.web_session_timeout_hours || 10),
        Number(firstRole.mobile_session_timeout_months || 6),
        Boolean(firstRole.require_email_verification ?? true),
        firstRole.tenant_role_id,
      ]
    );
  }
}

async function normalizeExistingTenantRoleCodes() {
  if (!(await tableExists("TenantRoles"))) {
    return;
  }

  const [roles] = await pool.execute(
    `SELECT tenant_role_id, tenant_id, app_id, role_code, created_at
     FROM TenantRoles
     ORDER BY tenant_id ASC, app_id ASC, created_at ASC, tenant_role_id ASC`
  );

  const groups = new Map();
  for (const role of roles) {
    const key = `${role.tenant_id}:${role.app_id}`;
    const group = groups.get(key) || [];
    group.push(role);
    groups.set(key, group);
  }

  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();

    for (const group of groups.values()) {
      if (group.length > 9999) {
        throw new Error("A single application cannot have more than 9999 generated role codes.");
      }

      const targetCodes = group.map((role, index) => ({
        roleId: role.tenant_role_id,
        code: String(index + 1).padStart(4, "0"),
      }));

      const alreadyNormalized = targetCodes.every((target, index) => group[index].role_code === target.code);
      if (alreadyNormalized) {
        continue;
      }

      for (const role of group) {
        await conn.execute(
          `UPDATE TenantRoles
           SET role_code = ?
           WHERE tenant_role_id = ?`,
          [`TMP${String(role.tenant_role_id).padStart(12, "0")}`, role.tenant_role_id]
        );
      }

      for (const target of targetCodes) {
        await conn.execute(
          `UPDATE TenantRoles
           SET role_code = ?
           WHERE tenant_role_id = ?`,
          [target.code, target.roleId]
        );
      }
    }

    await conn.commit();
  } catch (error) {
    await conn.rollback();
    throw error;
  } finally {
    conn.release();
  }
}

async function createAuthSupportTables() {
  await pool.execute(`
    CREATE TABLE IF NOT EXISTS TenantRoles (
      tenant_role_id BIGINT PRIMARY KEY AUTO_INCREMENT,
      public_role_id VARCHAR(64) NOT NULL,
      tenant_id BIGINT NOT NULL,
      app_id BIGINT NOT NULL,
      role_code VARCHAR(4) NOT NULL,
      role_name VARCHAR(255) NOT NULL,
      status ENUM('active','disabled') NOT NULL DEFAULT 'active',
      web_session_timeout_value INT NOT NULL DEFAULT 10,
      web_session_timeout_unit ENUM('hours','days','months') NOT NULL DEFAULT 'hours',
      mobile_session_timeout_value INT NOT NULL DEFAULT 6,
      mobile_session_timeout_unit ENUM('hours','days','months') NOT NULL DEFAULT 'months',
      require_signup_otp BOOLEAN NOT NULL DEFAULT TRUE,
      totp_mfa_policy ENUM('off','optional','required') NOT NULL DEFAULT 'optional',
      permissions_json LONGTEXT DEFAULT NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      UNIQUE KEY uniq_tenant_role_public_id (public_role_id),
      UNIQUE KEY uniq_tenant_role_code (tenant_id, app_id, role_code),
      KEY idx_tenant_role_tenant (tenant_id),
      KEY idx_tenant_role_app (app_id),
      KEY idx_tenant_role_status (tenant_id, app_id, status),
      CONSTRAINT fk_tenant_role_tenant FOREIGN KEY (tenant_id) REFERENCES Tenants(tenant_id) ON DELETE CASCADE,
      CONSTRAINT fk_tenant_role_app FOREIGN KEY (app_id) REFERENCES Applications(app_id) ON DELETE CASCADE
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);

  await pool.execute(`
    CREATE TABLE IF NOT EXISTS PendingTenantUserSignups (
      pending_tenant_user_signup_id BIGINT PRIMARY KEY AUTO_INCREMENT,
      tenant_id BIGINT NOT NULL,
      app_id BIGINT NOT NULL,
      tenant_role_id BIGINT NOT NULL,
      name VARCHAR(255) DEFAULT NULL,
      email VARCHAR(190) NOT NULL,
      password_hash VARCHAR(255) NOT NULL,
      token_hash VARCHAR(255) DEFAULT NULL,
      token_family VARCHAR(128) DEFAULT NULL,
      status ENUM('pending','verified','revoked','expired') NOT NULL DEFAULT 'pending',
      expires_at DATETIME NOT NULL,
      verified_at DATETIME DEFAULT NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      UNIQUE KEY uniq_pending_tenant_user_signup (tenant_id, app_id, tenant_role_id, email),
      KEY idx_pending_tenant_user_status (status),
      KEY idx_pending_tenant_user_expires_at (expires_at),
      KEY idx_pending_tenant_user_token_family (token_family),
      CONSTRAINT fk_pending_tenant_user_tenant FOREIGN KEY (tenant_id) REFERENCES Tenants(tenant_id) ON DELETE CASCADE,
      CONSTRAINT fk_pending_tenant_user_app FOREIGN KEY (app_id) REFERENCES Applications(app_id) ON DELETE CASCADE,
      CONSTRAINT fk_pending_tenant_user_role FOREIGN KEY (tenant_role_id) REFERENCES TenantRoles(tenant_role_id) ON DELETE CASCADE
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);

  await pool.execute(`
    CREATE TABLE IF NOT EXISTS TenantUsers (
      tenant_user_id BIGINT PRIMARY KEY AUTO_INCREMENT,
      public_user_id VARCHAR(64) NOT NULL,
      tenant_id BIGINT NOT NULL,
      app_id BIGINT NOT NULL,
      tenant_role_id BIGINT NOT NULL,
      name VARCHAR(255) DEFAULT NULL,
      email VARCHAR(190) NOT NULL,
      password_hash VARCHAR(255) DEFAULT NULL,
      account_status ENUM('active','suspended','disabled','banned','deleted','locked') NOT NULL DEFAULT 'active',
      email_verified BOOLEAN NOT NULL DEFAULT TRUE,
      failed_login_attempts INT NOT NULL DEFAULT 0,
      last_failed_login_at DATETIME DEFAULT NULL,
      locked_until DATETIME DEFAULT NULL,
      status_changed_at DATETIME DEFAULT NULL,
      status_reason VARCHAR(190) DEFAULT NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      UNIQUE KEY uniq_tenant_user_public_id (public_user_id),
      UNIQUE KEY uniq_tenant_user_email_role (tenant_id, app_id, tenant_role_id, email),
      KEY idx_tenant_user_lookup (tenant_id, app_id, email),
      KEY idx_tenant_user_role (tenant_role_id),
      KEY idx_tenant_user_account_status (account_status),
      CONSTRAINT fk_tenant_user_tenant FOREIGN KEY (tenant_id) REFERENCES Tenants(tenant_id) ON DELETE CASCADE,
      CONSTRAINT fk_tenant_user_app FOREIGN KEY (app_id) REFERENCES Applications(app_id) ON DELETE CASCADE,
      CONSTRAINT fk_tenant_user_role FOREIGN KEY (tenant_role_id) REFERENCES TenantRoles(tenant_role_id) ON DELETE CASCADE
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);

  await pool.execute(`
    CREATE TABLE IF NOT EXISTS ApplicationRedirectUris (
      redirect_uri_id BIGINT PRIMARY KEY AUTO_INCREMENT,
      tenant_id BIGINT DEFAULT NULL,
      app_id BIGINT NOT NULL,
      redirect_uri VARCHAR(512) NOT NULL,
      status ENUM('active','disabled') NOT NULL DEFAULT 'active',
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      UNIQUE KEY uniq_app_redirect_uri (app_id, redirect_uri),
      KEY idx_app_redirect_tenant (tenant_id),
      KEY idx_app_redirect_app (app_id),
      CONSTRAINT fk_app_redirect_tenant FOREIGN KEY (tenant_id) REFERENCES Tenants(tenant_id) ON DELETE SET NULL,
      CONSTRAINT fk_app_redirect_app FOREIGN KEY (app_id) REFERENCES Applications(app_id) ON DELETE CASCADE
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);

  await pool.execute(`
    CREATE TABLE IF NOT EXISTS ApplicationAllowedOrigins (
      origin_id BIGINT PRIMARY KEY AUTO_INCREMENT,
      tenant_id BIGINT DEFAULT NULL,
      app_id BIGINT NOT NULL,
      allowed_origin VARCHAR(512) NOT NULL,
      status ENUM('active','disabled') NOT NULL DEFAULT 'active',
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      UNIQUE KEY uniq_app_allowed_origin (app_id, allowed_origin),
      KEY idx_app_origin_tenant (tenant_id),
      KEY idx_app_origin_app (app_id),
      CONSTRAINT fk_app_origin_tenant FOREIGN KEY (tenant_id) REFERENCES Tenants(tenant_id) ON DELETE SET NULL,
      CONSTRAINT fk_app_origin_app FOREIGN KEY (app_id) REFERENCES Applications(app_id) ON DELETE CASCADE
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);

  await pool.execute(`
    CREATE TABLE IF NOT EXISTS ApplicationLogoutRedirectUris (
      logout_redirect_uri_id BIGINT PRIMARY KEY AUTO_INCREMENT,
      tenant_id BIGINT DEFAULT NULL,
      app_id BIGINT NOT NULL,
      logout_redirect_uri VARCHAR(512) NOT NULL,
      status ENUM('active','disabled') NOT NULL DEFAULT 'active',
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      UNIQUE KEY uniq_app_logout_redirect_uri (app_id, logout_redirect_uri),
      KEY idx_app_logout_redirect_tenant (tenant_id),
      KEY idx_app_logout_redirect_app (app_id),
      CONSTRAINT fk_app_logout_redirect_tenant FOREIGN KEY (tenant_id) REFERENCES Tenants(tenant_id) ON DELETE SET NULL,
      CONSTRAINT fk_app_logout_redirect_app FOREIGN KEY (app_id) REFERENCES Applications(app_id) ON DELETE CASCADE
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);

  await pool.execute(`
    CREATE TABLE IF NOT EXISTS ApplicationDomains (
      domain_id BIGINT PRIMARY KEY AUTO_INCREMENT,
      tenant_id BIGINT DEFAULT NULL,
      app_id BIGINT NOT NULL,
      domain VARCHAR(255) NOT NULL,
      is_primary BOOLEAN NOT NULL DEFAULT FALSE,
      status ENUM('active','disabled') NOT NULL DEFAULT 'active',
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      UNIQUE KEY uniq_app_domain (app_id, domain),
      KEY idx_app_domain_tenant (tenant_id),
      KEY idx_app_domain_app (app_id),
      CONSTRAINT fk_app_domain_tenant FOREIGN KEY (tenant_id) REFERENCES Tenants(tenant_id) ON DELETE SET NULL,
      CONSTRAINT fk_app_domain_app FOREIGN KEY (app_id) REFERENCES Applications(app_id) ON DELETE CASCADE
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);

  await pool.execute(`
    CREATE TABLE IF NOT EXISTS ApplicationApiKeys (
      api_key_record_id BIGINT PRIMARY KEY AUTO_INCREMENT,
      api_key_id VARCHAR(128) NOT NULL,
      tenant_id BIGINT NOT NULL,
      app_id BIGINT NOT NULL,
      name VARCHAR(255) NOT NULL,
      api_key_secret_hash VARCHAR(255) NOT NULL,
      status ENUM('active','revoked','disabled') NOT NULL DEFAULT 'active',
      permission_scope_json LONGTEXT DEFAULT NULL,
      environment ENUM('development','staging','production') NOT NULL DEFAULT 'production',
      last_used_at DATETIME DEFAULT NULL,
      rotated_at DATETIME DEFAULT NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      UNIQUE KEY uniq_api_key_id (api_key_id),
      KEY idx_api_key_tenant (tenant_id),
      KEY idx_api_key_app (app_id),
      KEY idx_api_key_status (status),
      CONSTRAINT fk_api_key_tenant FOREIGN KEY (tenant_id) REFERENCES Tenants(tenant_id) ON DELETE CASCADE,
      CONSTRAINT fk_api_key_app FOREIGN KEY (app_id) REFERENCES Applications(app_id) ON DELETE CASCADE
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);

  await pool.execute(CREATE_SANDBOX_APPLICATION_API_KEYS_SQL);

  await pool.execute(`
    CREATE TABLE IF NOT EXISTS TenantEmailConfigs (
      tenant_email_config_id BIGINT PRIMARY KEY AUTO_INCREMENT,
      tenant_id BIGINT DEFAULT NULL,
      app_id BIGINT NOT NULL,
      send_mode ENUM('normal_email','smtp') NOT NULL DEFAULT 'normal_email',
      from_name VARCHAR(255) DEFAULT NULL,
      from_email VARCHAR(255) DEFAULT NULL,
      reply_to_email VARCHAR(255) DEFAULT NULL,
      incoming_email VARCHAR(255) DEFAULT NULL,
      incoming_host VARCHAR(255) DEFAULT NULL,
      incoming_port INT DEFAULT NULL,
      incoming_password_encrypted LONGTEXT DEFAULT NULL,
      outgoing_email VARCHAR(255) DEFAULT NULL,
      smtp_host VARCHAR(255) DEFAULT NULL,
      smtp_port INT DEFAULT NULL,
      smtp_username VARCHAR(255) DEFAULT NULL,
      smtp_password_encrypted LONGTEXT DEFAULT NULL,
      smtp_encryption VARCHAR(32) DEFAULT NULL,
      template_html_signup LONGTEXT DEFAULT NULL,
      template_html_login LONGTEXT DEFAULT NULL,
      template_html_forgot_password LONGTEXT DEFAULT NULL,
      template_html_email_verification LONGTEXT DEFAULT NULL,
      template_html_email_change_otp LONGTEXT DEFAULT NULL,
      status ENUM('active','disabled') NOT NULL DEFAULT 'active',
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      UNIQUE KEY uniq_tenant_email_config_app (app_id),
      KEY idx_tenant_email_config_status (status),
      KEY idx_tenant_email_config_tenant (tenant_id),
      CONSTRAINT fk_tenant_email_config_app FOREIGN KEY (app_id) REFERENCES Applications(app_id) ON DELETE CASCADE,
      CONSTRAINT fk_tenant_email_config_tenant FOREIGN KEY (tenant_id) REFERENCES Tenants(tenant_id) ON DELETE CASCADE
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);

  await pool.execute(`
    CREATE TABLE IF NOT EXISTS PasswordResetTokens (
      reset_token_id BIGINT PRIMARY KEY AUTO_INCREMENT,
      tenant_id BIGINT DEFAULT NULL,
      app_id BIGINT DEFAULT NULL,
      user_role ENUM('admin','developer','tenant_user') NOT NULL,
      user_id BIGINT NOT NULL,
      token_hash VARCHAR(255) NOT NULL,
      token_family VARCHAR(128) NOT NULL,
      status ENUM('active','used','revoked','expired') NOT NULL DEFAULT 'active',
      expires_at DATETIME NOT NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      used_at DATETIME DEFAULT NULL,
      revoked_at DATETIME DEFAULT NULL,
      UNIQUE KEY uniq_password_reset_token_hash (token_hash),
      KEY idx_password_reset_user (user_role, user_id),
      KEY idx_password_reset_tenant (tenant_id),
      KEY idx_password_reset_app (app_id),
      KEY idx_password_reset_family (token_family),
      CONSTRAINT fk_password_reset_tenant FOREIGN KEY (tenant_id) REFERENCES Tenants(tenant_id) ON DELETE SET NULL,
      CONSTRAINT fk_password_reset_app FOREIGN KEY (app_id) REFERENCES Applications(app_id) ON DELETE SET NULL
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);

  await pool.execute(`
    CREATE TABLE IF NOT EXISTS PendingDeveloperSignups (
      pending_signup_id BIGINT PRIMARY KEY AUTO_INCREMENT,
      email VARCHAR(190) NOT NULL,
      name VARCHAR(120) NOT NULL,
      tenant_name VARCHAR(120) NOT NULL,
      password_hash VARCHAR(255) NOT NULL,
      status ENUM('pending','verified','revoked','expired') NOT NULL DEFAULT 'pending',
      expires_at DATETIME NOT NULL,
      verified_at DATETIME DEFAULT NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      UNIQUE KEY uniq_pending_developer_signup_email (email),
      KEY idx_pending_developer_signup_status (status),
      KEY idx_pending_developer_signup_expires_at (expires_at)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);

  await pool.execute(`
    CREATE TABLE IF NOT EXISTS PendingEmailChanges (
      pending_email_change_id BIGINT PRIMARY KEY AUTO_INCREMENT,
      tenant_id BIGINT DEFAULT NULL,
      app_id BIGINT DEFAULT NULL,
      user_role ENUM('admin','developer','tenant_user') NOT NULL,
      user_id BIGINT NOT NULL,
      current_email VARCHAR(190) NOT NULL,
      new_email VARCHAR(190) NOT NULL,
      code_hash VARCHAR(255) NOT NULL,
      token_family VARCHAR(128) NOT NULL,
      status ENUM('pending','verified','revoked','expired') NOT NULL DEFAULT 'pending',
      expires_at DATETIME NOT NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      verified_at DATETIME DEFAULT NULL,
      revoked_at DATETIME DEFAULT NULL,
      UNIQUE KEY uniq_pending_email_change_code_hash (code_hash),
      KEY idx_pending_email_change_user (user_role, user_id),
      KEY idx_pending_email_change_new_email (new_email),
      KEY idx_pending_email_change_family (token_family),
      CONSTRAINT fk_pending_email_change_tenant FOREIGN KEY (tenant_id) REFERENCES Tenants(tenant_id) ON DELETE SET NULL,
      CONSTRAINT fk_pending_email_change_app FOREIGN KEY (app_id) REFERENCES Applications(app_id) ON DELETE SET NULL
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);

  await pool.execute(`
    CREATE TABLE IF NOT EXISTS LoginOtpTokens (
      login_otp_token_id BIGINT PRIMARY KEY AUTO_INCREMENT,
      tenant_id BIGINT DEFAULT NULL,
      app_id BIGINT DEFAULT NULL,
      user_role ENUM('admin','developer','tenant_user') NOT NULL,
      user_id BIGINT NOT NULL,
      email VARCHAR(190) NOT NULL,
      token_hash VARCHAR(255) NOT NULL,
      token_family VARCHAR(128) NOT NULL,
      status ENUM('active','used','revoked','expired') NOT NULL DEFAULT 'active',
      expires_at DATETIME NOT NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      used_at DATETIME DEFAULT NULL,
      revoked_at DATETIME DEFAULT NULL,
      attempt_count INT NOT NULL DEFAULT 0,
      max_attempts INT NOT NULL DEFAULT 5,
      UNIQUE KEY uniq_login_otp_token_hash (token_hash),
      KEY idx_login_otp_user (user_role, user_id),
      KEY idx_login_otp_email (email),
      KEY idx_login_otp_tenant (tenant_id),
      KEY idx_login_otp_app (app_id),
      KEY idx_login_otp_family (token_family),
      CONSTRAINT fk_login_otp_tenant FOREIGN KEY (tenant_id) REFERENCES Tenants(tenant_id) ON DELETE SET NULL,
      CONSTRAINT fk_login_otp_app FOREIGN KEY (app_id) REFERENCES Applications(app_id) ON DELETE SET NULL
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);

  await pool.execute(`
    CREATE TABLE IF NOT EXISTS VerificationTokens (
      verification_token_id BIGINT PRIMARY KEY AUTO_INCREMENT,
      tenant_id BIGINT DEFAULT NULL,
      app_id BIGINT DEFAULT NULL,
      user_role ENUM('admin','developer','tenant_user') NOT NULL,
      user_id BIGINT NOT NULL,
      token_hash VARCHAR(255) NOT NULL,
      token_family VARCHAR(128) NOT NULL,
      status ENUM('active','used','revoked','expired') NOT NULL DEFAULT 'active',
      expires_at DATETIME NOT NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      used_at DATETIME DEFAULT NULL,
      revoked_at DATETIME DEFAULT NULL,
      UNIQUE KEY uniq_verification_token_hash (token_hash),
      KEY idx_verification_user (user_role, user_id),
      KEY idx_verification_tenant (tenant_id),
      KEY idx_verification_app (app_id),
      KEY idx_verification_family (token_family),
      CONSTRAINT fk_verification_tenant FOREIGN KEY (tenant_id) REFERENCES Tenants(tenant_id) ON DELETE SET NULL,
      CONSTRAINT fk_verification_app FOREIGN KEY (app_id) REFERENCES Applications(app_id) ON DELETE SET NULL
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);

  await pool.execute(`
    CREATE TABLE IF NOT EXISTS SecurityEvents (
      security_event_id BIGINT PRIMARY KEY AUTO_INCREMENT,
      tenant_id BIGINT DEFAULT NULL,
      app_id BIGINT DEFAULT NULL,
      user_role ENUM('admin','developer','tenant_user') DEFAULT NULL,
      user_id BIGINT DEFAULT NULL,
      event_type VARCHAR(255) NOT NULL,
      severity ENUM('low','medium','high','critical') NOT NULL DEFAULT 'low',
      status ENUM('open','resolved','ignored') NOT NULL DEFAULT 'open',
      meta_json LONGTEXT DEFAULT NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      resolved_at DATETIME DEFAULT NULL,
      KEY idx_security_event_tenant (tenant_id),
      KEY idx_security_event_app (app_id),
      KEY idx_security_event_actor (user_role, user_id),
      KEY idx_security_event_status (status),
      CONSTRAINT fk_security_event_tenant FOREIGN KEY (tenant_id) REFERENCES Tenants(tenant_id) ON DELETE SET NULL,
      CONSTRAINT fk_security_event_app FOREIGN KEY (app_id) REFERENCES Applications(app_id) ON DELETE SET NULL
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);

  await pool.execute(`
    CREATE TABLE IF NOT EXISTS ApplicationWebhooks (
      application_webhook_id BIGINT PRIMARY KEY AUTO_INCREMENT,
      public_webhook_id VARCHAR(64) NOT NULL,
      tenant_id BIGINT NOT NULL,
      app_id BIGINT NOT NULL,
      name VARCHAR(255) NOT NULL,
      url VARCHAR(512) NOT NULL,
      secret_encrypted LONGTEXT NOT NULL,
      event_types_json LONGTEXT DEFAULT NULL,
      status ENUM('active','disabled') NOT NULL DEFAULT 'active',
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      disabled_at DATETIME DEFAULT NULL,
      rotated_at DATETIME DEFAULT NULL,
      UNIQUE KEY uniq_application_webhook_public_id (public_webhook_id),
      KEY idx_application_webhook_tenant_app (tenant_id, app_id),
      KEY idx_application_webhook_status (status),
      CONSTRAINT fk_application_webhook_tenant FOREIGN KEY (tenant_id) REFERENCES Tenants(tenant_id) ON DELETE CASCADE,
      CONSTRAINT fk_application_webhook_app FOREIGN KEY (app_id) REFERENCES Applications(app_id) ON DELETE CASCADE
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);

  await pool.execute(`
    CREATE TABLE IF NOT EXISTS AuthEvents (
      auth_event_id BIGINT PRIMARY KEY AUTO_INCREMENT,
      public_event_id VARCHAR(64) NOT NULL,
      tenant_id BIGINT DEFAULT NULL,
      app_id BIGINT DEFAULT NULL,
      actor_role ENUM('admin','developer','tenant_user') DEFAULT NULL,
      actor_id BIGINT DEFAULT NULL,
      event_type VARCHAR(255) NOT NULL,
      source ENUM('audit','public_endpoint','system','developer_test') NOT NULL DEFAULT 'system',
      endpoint_method VARCHAR(16) DEFAULT NULL,
      endpoint_path VARCHAR(512) DEFAULT NULL,
      status_code INT DEFAULT NULL,
      success TINYINT(1) DEFAULT NULL,
      meta_json LONGTEXT DEFAULT NULL,
      ip_address VARCHAR(64) DEFAULT NULL,
      user_agent VARCHAR(255) DEFAULT NULL,
      occurred_at DATETIME NOT NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      UNIQUE KEY uniq_auth_event_public_id (public_event_id),
      KEY idx_auth_event_tenant_app (tenant_id, app_id),
      KEY idx_auth_event_actor (actor_role, actor_id),
      KEY idx_auth_event_type (event_type),
      KEY idx_auth_event_created (created_at),
      CONSTRAINT fk_auth_event_tenant FOREIGN KEY (tenant_id) REFERENCES Tenants(tenant_id) ON DELETE SET NULL,
      CONSTRAINT fk_auth_event_app FOREIGN KEY (app_id) REFERENCES Applications(app_id) ON DELETE SET NULL
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);

  await pool.execute(`
    CREATE TABLE IF NOT EXISTS WebhookDeliveries (
      webhook_delivery_id BIGINT PRIMARY KEY AUTO_INCREMENT,
      public_delivery_id VARCHAR(64) DEFAULT NULL,
      application_webhook_id BIGINT DEFAULT NULL,
      auth_event_id BIGINT DEFAULT NULL,
      tenant_id BIGINT DEFAULT NULL,
      app_id BIGINT DEFAULT NULL,
      event_type VARCHAR(255) NOT NULL,
      webhook_url VARCHAR(512) NOT NULL,
      status ENUM('pending','delivering','delivered','failed','retrying') NOT NULL DEFAULT 'pending',
      attempts INT NOT NULL DEFAULT 0,
      request_headers_json LONGTEXT DEFAULT NULL,
      request_body_json LONGTEXT DEFAULT NULL,
      response_status INT DEFAULT NULL,
      response_body LONGTEXT DEFAULT NULL,
      error_message VARCHAR(512) DEFAULT NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      last_attempt_at DATETIME DEFAULT NULL,
      delivered_at DATETIME DEFAULT NULL,
      next_retry_at DATETIME DEFAULT NULL,
      UNIQUE KEY uniq_webhook_delivery_public_id (public_delivery_id),
      KEY idx_webhook_delivery_webhook (application_webhook_id),
      KEY idx_webhook_delivery_event (auth_event_id),
      KEY idx_webhook_delivery_tenant (tenant_id),
      KEY idx_webhook_delivery_app (app_id),
      KEY idx_webhook_delivery_status (status),
      CONSTRAINT fk_webhook_delivery_tenant FOREIGN KEY (tenant_id) REFERENCES Tenants(tenant_id) ON DELETE SET NULL,
      CONSTRAINT fk_webhook_delivery_app FOREIGN KEY (app_id) REFERENCES Applications(app_id) ON DELETE SET NULL,
      CONSTRAINT fk_webhook_delivery_webhook FOREIGN KEY (application_webhook_id) REFERENCES ApplicationWebhooks(application_webhook_id) ON DELETE SET NULL,
      CONSTRAINT fk_webhook_delivery_event FOREIGN KEY (auth_event_id) REFERENCES AuthEvents(auth_event_id) ON DELETE SET NULL
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);

  await pool.execute(`
    CREATE TABLE IF NOT EXISTS UsageEvents (
      usage_event_id BIGINT PRIMARY KEY AUTO_INCREMENT,
      tenant_id BIGINT NOT NULL,
      app_id BIGINT NOT NULL,
      tenant_role_id BIGINT DEFAULT NULL,
      tenant_user_id BIGINT DEFAULT NULL,
      event_type VARCHAR(120) NOT NULL,
      endpoint_key VARCHAR(190) DEFAULT NULL,
      idempotency_key VARCHAR(191) DEFAULT NULL,
      billing_year SMALLINT NOT NULL,
      billing_month TINYINT NOT NULL,
      occurred_at DATETIME NOT NULL,
      meta_json LONGTEXT DEFAULT NULL,
      processed_at DATETIME DEFAULT NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      UNIQUE KEY uniq_usage_event_idempotency (idempotency_key),
      KEY idx_usage_event_tenant_month (tenant_id, billing_year, billing_month),
      KEY idx_usage_event_app_month (app_id, billing_year, billing_month),
      KEY idx_usage_event_role_month (tenant_role_id, billing_year, billing_month),
      KEY idx_usage_event_endpoint (endpoint_key, billing_year, billing_month),
      KEY idx_usage_event_processed (processed_at),
      CONSTRAINT fk_usage_event_tenant FOREIGN KEY (tenant_id) REFERENCES Tenants(tenant_id) ON DELETE CASCADE,
      CONSTRAINT fk_usage_event_app FOREIGN KEY (app_id) REFERENCES Applications(app_id) ON DELETE CASCADE,
      CONSTRAINT fk_usage_event_role FOREIGN KEY (tenant_role_id) REFERENCES TenantRoles(tenant_role_id) ON DELETE SET NULL,
      CONSTRAINT fk_usage_event_user FOREIGN KEY (tenant_user_id) REFERENCES TenantUsers(tenant_user_id) ON DELETE SET NULL
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);

  await pool.execute(`
    CREATE TABLE IF NOT EXISTS RoleMonthlyActiveUsers (
      role_monthly_active_user_id BIGINT PRIMARY KEY AUTO_INCREMENT,
      tenant_id BIGINT NOT NULL,
      app_id BIGINT NOT NULL,
      tenant_role_id BIGINT NOT NULL,
      tenant_user_id BIGINT NOT NULL,
      billing_year SMALLINT NOT NULL,
      billing_month TINYINT NOT NULL,
      first_event_at DATETIME NOT NULL,
      last_event_at DATETIME DEFAULT NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      UNIQUE KEY uniq_role_monthly_active_user (tenant_id, app_id, tenant_role_id, tenant_user_id, billing_year, billing_month),
      KEY idx_role_monthly_active_app (app_id, billing_year, billing_month),
      KEY idx_role_monthly_active_role (tenant_role_id, billing_year, billing_month),
      CONSTRAINT fk_role_monthly_active_tenant FOREIGN KEY (tenant_id) REFERENCES Tenants(tenant_id) ON DELETE CASCADE,
      CONSTRAINT fk_role_monthly_active_app FOREIGN KEY (app_id) REFERENCES Applications(app_id) ON DELETE CASCADE,
      CONSTRAINT fk_role_monthly_active_role FOREIGN KEY (tenant_role_id) REFERENCES TenantRoles(tenant_role_id) ON DELETE CASCADE,
      CONSTRAINT fk_role_monthly_active_user FOREIGN KEY (tenant_user_id) REFERENCES TenantUsers(tenant_user_id) ON DELETE CASCADE
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);

  await pool.execute(`
    CREATE TABLE IF NOT EXISTS RoleMonthlyUsage (
      role_monthly_usage_id BIGINT PRIMARY KEY AUTO_INCREMENT,
      tenant_id BIGINT NOT NULL,
      app_id BIGINT NOT NULL,
      tenant_role_id BIGINT NOT NULL,
      billing_year SMALLINT NOT NULL,
      billing_month TINYINT NOT NULL,
      active_user_count BIGINT NOT NULL DEFAULT 0,
      first_event_at DATETIME DEFAULT NULL,
      last_event_at DATETIME DEFAULT NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      UNIQUE KEY uniq_role_monthly_usage (tenant_id, app_id, tenant_role_id, billing_year, billing_month),
      KEY idx_role_monthly_usage_app (app_id, billing_year, billing_month),
      KEY idx_role_monthly_usage_tenant (tenant_id, billing_year, billing_month),
      CONSTRAINT fk_role_monthly_usage_tenant FOREIGN KEY (tenant_id) REFERENCES Tenants(tenant_id) ON DELETE CASCADE,
      CONSTRAINT fk_role_monthly_usage_app FOREIGN KEY (app_id) REFERENCES Applications(app_id) ON DELETE CASCADE,
      CONSTRAINT fk_role_monthly_usage_role FOREIGN KEY (tenant_role_id) REFERENCES TenantRoles(tenant_role_id) ON DELETE CASCADE
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);

  await pool.execute(`
    CREATE TABLE IF NOT EXISTS EndpointUsageCounters (
      endpoint_usage_counter_id BIGINT PRIMARY KEY AUTO_INCREMENT,
      tenant_id BIGINT NOT NULL,
      app_id BIGINT NOT NULL,
      tenant_role_id BIGINT DEFAULT NULL,
      endpoint_key VARCHAR(190) NOT NULL,
      billing_year SMALLINT NOT NULL,
      billing_month TINYINT NOT NULL,
      call_count BIGINT NOT NULL DEFAULT 0,
      success_count BIGINT NOT NULL DEFAULT 0,
      failure_count BIGINT NOT NULL DEFAULT 0,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      UNIQUE KEY uniq_endpoint_usage_counter (tenant_id, app_id, tenant_role_id, endpoint_key, billing_year, billing_month),
      KEY idx_endpoint_usage_tenant (tenant_id, billing_year, billing_month),
      KEY idx_endpoint_usage_app (app_id, billing_year, billing_month),
      KEY idx_endpoint_usage_key (endpoint_key, billing_year, billing_month),
      CONSTRAINT fk_endpoint_usage_tenant FOREIGN KEY (tenant_id) REFERENCES Tenants(tenant_id) ON DELETE CASCADE,
      CONSTRAINT fk_endpoint_usage_app FOREIGN KEY (app_id) REFERENCES Applications(app_id) ON DELETE CASCADE,
      CONSTRAINT fk_endpoint_usage_role FOREIGN KEY (tenant_role_id) REFERENCES TenantRoles(tenant_role_id) ON DELETE SET NULL
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);

  await pool.execute(`
    CREATE TABLE IF NOT EXISTS TenantBillingProfiles (
      tenant_billing_profile_id BIGINT PRIMARY KEY AUTO_INCREMENT,
      tenant_id BIGINT NOT NULL,
      billing_currency VARCHAR(8) NOT NULL DEFAULT 'INR',
      billing_timezone VARCHAR(64) NOT NULL DEFAULT 'Asia/Kolkata',
      billing_status ENUM('active','grace_period','suspended') NOT NULL DEFAULT 'active',
      service_stopped_at DATETIME DEFAULT NULL,
      service_stop_reason ENUM('none','overdue_invoice','billing','admin','security','other') NOT NULL DEFAULT 'none',
      outstanding_amount_inr DECIMAL(12,2) NOT NULL DEFAULT 0.00,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      UNIQUE KEY uniq_tenant_billing_profile (tenant_id),
      KEY idx_tenant_billing_status (billing_status),
      CONSTRAINT fk_tenant_billing_profile_tenant FOREIGN KEY (tenant_id) REFERENCES Tenants(tenant_id) ON DELETE CASCADE
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);

  await pool.execute(`
    CREATE TABLE IF NOT EXISTS TenantInvoices (
      tenant_invoice_id BIGINT PRIMARY KEY AUTO_INCREMENT,
      tenant_id BIGINT NOT NULL,
      invoice_number VARCHAR(64) NOT NULL,
      billing_year SMALLINT NOT NULL,
      billing_month TINYINT NOT NULL,
      invoice_status ENUM('draft','issued','paid','overdue','cancelled','collection_failed') NOT NULL DEFAULT 'draft',
      currency VARCHAR(8) NOT NULL DEFAULT 'INR',
      subtotal_amount_inr DECIMAL(12,2) NOT NULL DEFAULT 0.00,
      minimum_fee_amount_inr DECIMAL(12,2) NOT NULL DEFAULT 0.00,
      total_amount_inr DECIMAL(12,2) NOT NULL DEFAULT 0.00,
      amount_paid_inr DECIMAL(12,2) NOT NULL DEFAULT 0.00,
      outstanding_amount_inr DECIMAL(12,2) NOT NULL DEFAULT 0.00,
      generated_at DATETIME NOT NULL,
      due_at DATETIME NOT NULL,
      paid_at DATETIME DEFAULT NULL,
      service_stopped_at DATETIME DEFAULT NULL,
      razorpay_order_id VARCHAR(190) DEFAULT NULL,
      razorpay_payment_id VARCHAR(190) DEFAULT NULL,
      razorpay_signature VARCHAR(255) DEFAULT NULL,
      payment_attempted_at DATETIME DEFAULT NULL,
      payment_error TEXT DEFAULT NULL,
      pricing_snapshot_json LONGTEXT DEFAULT NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      UNIQUE KEY uniq_tenant_invoice_number (invoice_number),
      UNIQUE KEY uniq_tenant_invoice_month (tenant_id, billing_year, billing_month),
      KEY idx_tenant_invoice_status (invoice_status),
      KEY idx_tenant_invoice_due_at (due_at),
      CONSTRAINT fk_tenant_invoice_tenant FOREIGN KEY (tenant_id) REFERENCES Tenants(tenant_id) ON DELETE CASCADE
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);

  await pool.execute(`
    CREATE TABLE IF NOT EXISTS TenantInvoiceLineItems (
      tenant_invoice_line_item_id BIGINT PRIMARY KEY AUTO_INCREMENT,
      tenant_invoice_id BIGINT NOT NULL,
      tenant_id BIGINT NOT NULL,
      app_id BIGINT DEFAULT NULL,
      tenant_role_id BIGINT DEFAULT NULL,
      line_type ENUM('minimum_fee','mau_tier','endpoint_usage','adjustment') NOT NULL,
      description VARCHAR(255) NOT NULL,
      quantity DECIMAL(14,2) NOT NULL DEFAULT 0.00,
      unit_price_inr DECIMAL(12,4) NOT NULL DEFAULT 0.0000,
      amount_inr DECIMAL(12,2) NOT NULL DEFAULT 0.00,
      tier_start BIGINT DEFAULT NULL,
      tier_end BIGINT DEFAULT NULL,
      billing_year SMALLINT NOT NULL,
      billing_month TINYINT NOT NULL,
      pricing_snapshot_json LONGTEXT DEFAULT NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      KEY idx_invoice_line_invoice (tenant_invoice_id),
      KEY idx_invoice_line_tenant_app (tenant_id, app_id, billing_year, billing_month),
      KEY idx_invoice_line_role (tenant_role_id),
      CONSTRAINT fk_invoice_line_invoice FOREIGN KEY (tenant_invoice_id) REFERENCES TenantInvoices(tenant_invoice_id) ON DELETE CASCADE,
      CONSTRAINT fk_invoice_line_tenant FOREIGN KEY (tenant_id) REFERENCES Tenants(tenant_id) ON DELETE CASCADE,
      CONSTRAINT fk_invoice_line_app FOREIGN KEY (app_id) REFERENCES Applications(app_id) ON DELETE SET NULL,
      CONSTRAINT fk_invoice_line_role FOREIGN KEY (tenant_role_id) REFERENCES TenantRoles(tenant_role_id) ON DELETE SET NULL
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);
}

async function createValidationSupportTables() {
  await pool.execute(`
    CREATE TABLE IF NOT EXISTS SigningKeys (
      signing_key_id BIGINT PRIMARY KEY AUTO_INCREMENT,
      kid VARCHAR(128) NOT NULL,
      algorithm ENUM('RS256') NOT NULL DEFAULT 'RS256',
      purpose ENUM('access_token','id_token','access_token_and_id_token') NOT NULL DEFAULT 'access_token_and_id_token',
      status ENUM('active','retired','disabled','compromised') NOT NULL DEFAULT 'disabled',
      public_key_pem LONGTEXT NOT NULL,
      private_key_encrypted LONGTEXT DEFAULT NULL,
      external_key_ref VARCHAR(255) DEFAULT NULL,
      active_at DATETIME DEFAULT NULL,
      retired_at DATETIME DEFAULT NULL,
      grace_expires_at DATETIME DEFAULT NULL,
      created_by_admin_id BIGINT DEFAULT NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      UNIQUE KEY uniq_signing_key_kid (kid),
      KEY idx_signing_key_status_purpose (status, purpose),
      KEY idx_signing_key_grace (grace_expires_at),
      CONSTRAINT fk_signing_key_admin FOREIGN KEY (created_by_admin_id) REFERENCES Admins(admin_id) ON DELETE SET NULL
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);

  await pool.execute(`
    CREATE TABLE IF NOT EXISTS IssuedTokens (
      issued_token_id BIGINT PRIMARY KEY AUTO_INCREMENT,
      jti VARCHAR(128) NOT NULL,
      token_type ENUM('access_token','id_token','service_token') NOT NULL,
      tenant_id BIGINT DEFAULT NULL,
      app_id BIGINT DEFAULT NULL,
      tenant_role_id BIGINT DEFAULT NULL,
      tenant_user_id BIGINT DEFAULT NULL,
      session_id BIGINT DEFAULT NULL,
      signing_key_id BIGINT DEFAULT NULL,
      kid VARCHAR(128) NOT NULL,
      issuer VARCHAR(255) NOT NULL,
      audience VARCHAR(255) NOT NULL,
      subject VARCHAR(255) NOT NULL,
      status ENUM('active','revoked','expired') NOT NULL DEFAULT 'active',
      issued_at DATETIME NOT NULL,
      expires_at DATETIME NOT NULL,
      revoked_at DATETIME DEFAULT NULL,
      revoked_reason VARCHAR(120) DEFAULT NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      UNIQUE KEY uniq_issued_token_jti (jti),
      KEY idx_issued_token_session (session_id),
      KEY idx_issued_token_scope (tenant_id, app_id, tenant_role_id, status),
      KEY idx_issued_token_expiry (status, expires_at),
      KEY idx_issued_token_kid (kid),
      CONSTRAINT fk_issued_token_tenant FOREIGN KEY (tenant_id) REFERENCES Tenants(tenant_id) ON DELETE SET NULL,
      CONSTRAINT fk_issued_token_app FOREIGN KEY (app_id) REFERENCES Applications(app_id) ON DELETE SET NULL,
      CONSTRAINT fk_issued_token_role FOREIGN KEY (tenant_role_id) REFERENCES TenantRoles(tenant_role_id) ON DELETE SET NULL,
      CONSTRAINT fk_issued_token_user FOREIGN KEY (tenant_user_id) REFERENCES TenantUsers(tenant_user_id) ON DELETE SET NULL,
      CONSTRAINT fk_issued_token_session FOREIGN KEY (session_id) REFERENCES Sessions(session_id) ON DELETE SET NULL,
      CONSTRAINT fk_issued_token_signing_key FOREIGN KEY (signing_key_id) REFERENCES SigningKeys(signing_key_id) ON DELETE SET NULL
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);

  await pool.execute(`
    CREATE TABLE IF NOT EXISTS AuthorizationCodes (
      authorization_code_id BIGINT PRIMARY KEY AUTO_INCREMENT,
      code_hash VARCHAR(255) NOT NULL,
      tenant_id BIGINT NOT NULL,
      app_id BIGINT NOT NULL,
      tenant_role_id BIGINT DEFAULT NULL,
      tenant_user_id BIGINT DEFAULT NULL,
      session_id BIGINT DEFAULT NULL,
      client_id VARCHAR(128) NOT NULL,
      redirect_uri VARCHAR(512) NOT NULL,
      code_challenge VARCHAR(255) NOT NULL,
      code_challenge_method ENUM('S256','plain') NOT NULL DEFAULT 'S256',
      nonce VARCHAR(255) DEFAULT NULL,
      state_hash VARCHAR(255) DEFAULT NULL,
      scopes_json LONGTEXT DEFAULT NULL,
      status ENUM('active','used','revoked','expired') NOT NULL DEFAULT 'active',
      expires_at DATETIME NOT NULL,
      used_at DATETIME DEFAULT NULL,
      revoked_at DATETIME DEFAULT NULL,
      ip_address VARCHAR(64) DEFAULT NULL,
      user_agent VARCHAR(255) DEFAULT NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      UNIQUE KEY uniq_authorization_code_hash (code_hash),
      KEY idx_authorization_code_status_expiry (status, expires_at),
      KEY idx_authorization_code_client (client_id),
      KEY idx_authorization_code_scope (tenant_id, app_id, tenant_role_id),
      CONSTRAINT fk_authorization_code_tenant FOREIGN KEY (tenant_id) REFERENCES Tenants(tenant_id) ON DELETE CASCADE,
      CONSTRAINT fk_authorization_code_app FOREIGN KEY (app_id) REFERENCES Applications(app_id) ON DELETE CASCADE,
      CONSTRAINT fk_authorization_code_role FOREIGN KEY (tenant_role_id) REFERENCES TenantRoles(tenant_role_id) ON DELETE SET NULL,
      CONSTRAINT fk_authorization_code_user FOREIGN KEY (tenant_user_id) REFERENCES TenantUsers(tenant_user_id) ON DELETE SET NULL,
      CONSTRAINT fk_authorization_code_session FOREIGN KEY (session_id) REFERENCES Sessions(session_id) ON DELETE SET NULL
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);

  await pool.execute(`
    CREATE TABLE IF NOT EXISTS RevocationEvents (
      revocation_event_id BIGINT PRIMARY KEY AUTO_INCREMENT,
      tenant_id BIGINT DEFAULT NULL,
      app_id BIGINT DEFAULT NULL,
      tenant_role_id BIGINT DEFAULT NULL,
      tenant_user_id BIGINT DEFAULT NULL,
      session_id BIGINT DEFAULT NULL,
      refresh_token_family VARCHAR(128) DEFAULT NULL,
      jti VARCHAR(128) DEFAULT NULL,
      event_type ENUM('session_revoked','user_disabled','user_banned','user_suspended','user_deleted','user_locked','role_disabled','app_disabled','app_archived','app_service_stopped','tenant_disabled','tenant_suspended','tenant_service_stopped','billing_service_stopped','refresh_family_revoked','refresh_family_compromised') NOT NULL,
      reason_code VARCHAR(120) DEFAULT NULL,
      reason_detail TEXT DEFAULT NULL,
      occurred_at DATETIME NOT NULL,
      meta_json LONGTEXT DEFAULT NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      KEY idx_revocation_feed_scope (tenant_id, app_id, revocation_event_id),
      KEY idx_revocation_feed_role (tenant_role_id, revocation_event_id),
      KEY idx_revocation_feed_user (tenant_user_id, revocation_event_id),
      KEY idx_revocation_feed_session (session_id),
      KEY idx_revocation_feed_jti (jti),
      KEY idx_revocation_feed_type_time (event_type, occurred_at),
      CONSTRAINT fk_revocation_event_tenant FOREIGN KEY (tenant_id) REFERENCES Tenants(tenant_id) ON DELETE SET NULL,
      CONSTRAINT fk_revocation_event_app FOREIGN KEY (app_id) REFERENCES Applications(app_id) ON DELETE SET NULL,
      CONSTRAINT fk_revocation_event_role FOREIGN KEY (tenant_role_id) REFERENCES TenantRoles(tenant_role_id) ON DELETE SET NULL,
      CONSTRAINT fk_revocation_event_user FOREIGN KEY (tenant_user_id) REFERENCES TenantUsers(tenant_user_id) ON DELETE SET NULL,
      CONSTRAINT fk_revocation_event_session FOREIGN KEY (session_id) REFERENCES Sessions(session_id) ON DELETE SET NULL
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);

  await pool.execute(`
    CREATE TABLE IF NOT EXISTS ValidationAuditLogs (
      validation_audit_log_id BIGINT PRIMARY KEY AUTO_INCREMENT,
      tenant_id BIGINT DEFAULT NULL,
      app_id BIGINT DEFAULT NULL,
      api_key_record_id BIGINT DEFAULT NULL,
      session_id BIGINT DEFAULT NULL,
      endpoint_key VARCHAR(190) NOT NULL,
      validation_mode ENUM('central_session','local_jwt','hybrid','oauth_introspection','revocation_feed') NOT NULL,
      subject VARCHAR(255) DEFAULT NULL,
      jti VARCHAR(128) DEFAULT NULL,
      result ENUM('allowed','denied','error') NOT NULL,
      reason_code VARCHAR(120) DEFAULT NULL,
      cache_ttl_seconds INT DEFAULT NULL,
      ip_address VARCHAR(64) DEFAULT NULL,
      user_agent VARCHAR(255) DEFAULT NULL,
      request_id VARCHAR(128) DEFAULT NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      KEY idx_validation_audit_scope_time (tenant_id, app_id, created_at),
      KEY idx_validation_audit_result (result, reason_code),
      KEY idx_validation_audit_jti (jti),
      KEY idx_validation_audit_session (session_id),
      KEY idx_validation_audit_api_key (api_key_record_id),
      CONSTRAINT fk_validation_audit_tenant FOREIGN KEY (tenant_id) REFERENCES Tenants(tenant_id) ON DELETE SET NULL,
      CONSTRAINT fk_validation_audit_app FOREIGN KEY (app_id) REFERENCES Applications(app_id) ON DELETE SET NULL,
      CONSTRAINT fk_validation_audit_api_key FOREIGN KEY (api_key_record_id) REFERENCES ApplicationApiKeys(api_key_record_id) ON DELETE SET NULL,
      CONSTRAINT fk_validation_audit_session FOREIGN KEY (session_id) REFERENCES Sessions(session_id) ON DELETE SET NULL
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);

  await pool.execute(`
    CREATE TABLE IF NOT EXISTS ApplicationSocialProviders (
      application_social_provider_id BIGINT PRIMARY KEY AUTO_INCREMENT,
      tenant_id BIGINT NOT NULL,
      app_id BIGINT NOT NULL,
      provider ENUM('google','apple','facebook') NOT NULL,
      client_id VARCHAR(255) DEFAULT NULL,
      client_secret_encrypted LONGTEXT DEFAULT NULL,
      apple_team_id VARCHAR(64) DEFAULT NULL,
      apple_key_id VARCHAR(64) DEFAULT NULL,
      apple_private_key_encrypted LONGTEXT DEFAULT NULL,
      scopes_json LONGTEXT DEFAULT NULL,
      status ENUM('active','disabled') NOT NULL DEFAULT 'active',
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      UNIQUE KEY uniq_app_social_provider (app_id, provider),
      KEY idx_app_social_provider_tenant (tenant_id),
      KEY idx_app_social_provider_status (status),
      CONSTRAINT fk_app_social_provider_tenant FOREIGN KEY (tenant_id) REFERENCES Tenants(tenant_id) ON DELETE CASCADE,
      CONSTRAINT fk_app_social_provider_app FOREIGN KEY (app_id) REFERENCES Applications(app_id) ON DELETE CASCADE
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);

  await pool.execute(`
    CREATE TABLE IF NOT EXISTS SocialIdentityLinkingTransactions (
      social_linking_transaction_id BIGINT PRIMARY KEY AUTO_INCREMENT,
      tenant_id BIGINT DEFAULT NULL,
      app_id BIGINT DEFAULT NULL,
      user_role ENUM('admin','developer','tenant_user') NOT NULL,
      user_id BIGINT NOT NULL,
      provider ENUM('google','apple','facebook') NOT NULL,
      provider_subject VARCHAR(255) NOT NULL,
      provider_email VARCHAR(190) DEFAULT NULL,
      state_hash VARCHAR(255) NOT NULL,
      status ENUM('pending','linked','cancelled','expired') NOT NULL DEFAULT 'pending',
      expires_at DATETIME NOT NULL,
      resolved_at DATETIME DEFAULT NULL,
      meta_json LONGTEXT DEFAULT NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      UNIQUE KEY uniq_social_link_state_hash (state_hash),
      KEY idx_social_link_user (user_role, user_id),
      KEY idx_social_link_provider_subject (provider, provider_subject),
      KEY idx_social_link_status_expiry (status, expires_at),
      CONSTRAINT fk_social_link_tenant FOREIGN KEY (tenant_id) REFERENCES Tenants(tenant_id) ON DELETE SET NULL,
      CONSTRAINT fk_social_link_app FOREIGN KEY (app_id) REFERENCES Applications(app_id) ON DELETE SET NULL
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);
}

async function bootstrapDatabase() {
  await pool.execute(`
    CREATE TABLE IF NOT EXISTS Tenants (
      tenant_id BIGINT PRIMARY KEY AUTO_INCREMENT,
      public_developer_id VARCHAR(64) NOT NULL,
      name VARCHAR(255) NOT NULL,
      owner_name VARCHAR(120) DEFAULT NULL,
      slug VARCHAR(255) DEFAULT NULL,
      default_domain VARCHAR(255) DEFAULT NULL,
      email VARCHAR(190) DEFAULT NULL,
      password_hash VARCHAR(255) DEFAULT NULL,
      account_status ENUM('active','suspended','disabled') NOT NULL DEFAULT 'active',
      unlimited_api_access TINYINT(1) NOT NULL DEFAULT 0,
      service_status ENUM('active','stopped') NOT NULL DEFAULT 'active',
      service_stopped_at DATETIME DEFAULT NULL,
      service_stop_reason ENUM('none','billing','admin','security','other') NOT NULL DEFAULT 'none',
      failed_login_attempts INT NOT NULL DEFAULT 0,
      last_failed_login_at DATETIME DEFAULT NULL,
      locked_until DATETIME DEFAULT NULL,
      status ENUM('active','disabled') NOT NULL DEFAULT 'active',
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      UNIQUE KEY uniq_tenant_public_developer_id (public_developer_id),
      UNIQUE KEY uniq_tenant_email (email),
      KEY idx_tenants_unlimited_api_access (unlimited_api_access),
      KEY idx_tenants_service_status (service_status)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);

  await pool.execute(`
    CREATE TABLE IF NOT EXISTS Applications (
      app_id BIGINT PRIMARY KEY AUTO_INCREMENT,
      tenant_id BIGINT NOT NULL,
      name VARCHAR(255) NOT NULL,
      app_type ENUM('web_spa','traditional_web','mobile','backend_api','machine_to_machine') NOT NULL DEFAULT 'web_spa',
      client_type ENUM('public','confidential') NOT NULL DEFAULT 'public',
      primary_base_url VARCHAR(255) DEFAULT NULL,
      allowed_redirect_uris_json LONGTEXT DEFAULT NULL,
      allowed_origins_json LONGTEXT DEFAULT NULL,
      status ENUM('active','disabled') NOT NULL DEFAULT 'active',
      client_id VARCHAR(128) DEFAULT NULL,
      client_secret_hash VARCHAR(255) DEFAULT NULL,
      client_secret_encrypted LONGTEXT DEFAULT NULL,
      environment ENUM('development','staging','production') NOT NULL DEFAULT 'production',
      supports_web BOOLEAN NOT NULL DEFAULT TRUE,
      supports_mobile BOOLEAN NOT NULL DEFAULT FALSE,
      email_setup_status ENUM('required','skipped','configured') NOT NULL DEFAULT 'required',
      setup_status ENUM('draft','configuring','active','disabled') NOT NULL DEFAULT 'draft',
      activated_at DATETIME DEFAULT NULL,
      api_credentials_generated_at DATETIME DEFAULT NULL,
      service_status ENUM('active','grace_period','stopped') NOT NULL DEFAULT 'active',
      service_stopped_at DATETIME DEFAULT NULL,
      service_stop_reason ENUM('none','overdue_invoice','billing','admin','security','tenant_stopped','other') NOT NULL DEFAULT 'none',
      auth_mode ENUM('central_session','local_jwt','hybrid') NOT NULL DEFAULT 'central_session',
      allow_central_validation TINYINT(1) NOT NULL DEFAULT 1,
      issue_jwt_access_tokens TINYINT(1) NOT NULL DEFAULT 0,
      issue_id_tokens TINYINT(1) NOT NULL DEFAULT 0,
      allow_revocation_feed TINYINT(1) NOT NULL DEFAULT 0,
      access_token_ttl_seconds INT NOT NULL DEFAULT 900,
      id_token_ttl_seconds INT NOT NULL DEFAULT 900,
      refresh_token_ttl_seconds INT NOT NULL DEFAULT 2592000,
      web_session_timeout_hours INT NOT NULL DEFAULT 10,
      mobile_session_timeout_months INT NOT NULL DEFAULT 6,
      require_email_verification BOOLEAN NOT NULL DEFAULT TRUE,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      UNIQUE KEY uniq_application_client_id (client_id),
      KEY idx_applications_setup_status (setup_status),
      KEY idx_applications_service_status (service_status),
      KEY idx_applications_auth_mode (auth_mode),
      KEY idx_applications_validation_state (tenant_id, status, setup_status, service_status),
      CONSTRAINT fk_applications_tenant FOREIGN KEY (tenant_id) REFERENCES Tenants(tenant_id) ON DELETE CASCADE
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);

  await pool.execute(`
    CREATE TABLE IF NOT EXISTS Admins (
      admin_id BIGINT PRIMARY KEY AUTO_INCREMENT,
      name VARCHAR(120) NOT NULL,
      email VARCHAR(190) NOT NULL,
      password_hash VARCHAR(255) NOT NULL,
      account_status ENUM('active','suspended','disabled') NOT NULL DEFAULT 'active',
      failed_login_attempts INT NOT NULL DEFAULT 0,
      last_failed_login_at DATETIME DEFAULT NULL,
      locked_until DATETIME DEFAULT NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      UNIQUE KEY uniq_admin_email (email)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);

  await pool.execute(`
    CREATE TABLE IF NOT EXISTS UserIdentities (
      identity_id BIGINT PRIMARY KEY AUTO_INCREMENT,
      tenant_id BIGINT DEFAULT NULL,
      user_role ENUM('admin','developer','tenant_user') NOT NULL,
      user_id BIGINT NOT NULL,
      provider ENUM('password','google','apple','facebook','passkey') NOT NULL,
      identifier VARCHAR(255) NOT NULL,
      provider_subject VARCHAR(255) DEFAULT NULL,
      provider_email VARCHAR(190) DEFAULT NULL,
      provider_email_verified TINYINT(1) NOT NULL DEFAULT 0,
      provider_metadata_json LONGTEXT DEFAULT NULL,
      is_verified BOOLEAN NOT NULL DEFAULT FALSE,
      linked_at DATETIME DEFAULT NULL,
      last_login_at DATETIME DEFAULT NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      UNIQUE KEY uniq_role_provider_identifier (user_role, provider, identifier),
      UNIQUE KEY uniq_identity_provider_subject (provider, provider_subject),
      KEY idx_identity_user (user_role, user_id),
      KEY idx_identity_tenant (tenant_id)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);

  await createAuthSupportTables();

  await pool.execute(`
    CREATE TABLE IF NOT EXISTS Sessions (
      session_id BIGINT PRIMARY KEY AUTO_INCREMENT,
      public_session_id VARCHAR(64) NOT NULL,
      tenant_id BIGINT DEFAULT NULL,
      app_id BIGINT DEFAULT NULL,
      tenant_role_id BIGINT DEFAULT NULL,
      role_code VARCHAR(4) DEFAULT NULL,
      platform ENUM('web','mobile') DEFAULT NULL,
      user_role ENUM('admin','developer','tenant_user') NOT NULL,
      user_id BIGINT NOT NULL,
      login_method ENUM('password','google','apple','facebook','passkey','otp') NOT NULL DEFAULT 'password',
      mfa_method ENUM('none','totp','recovery_code') NOT NULL DEFAULT 'none',
      mfa_verified_at DATETIME DEFAULT NULL,
      status ENUM('active','revoked','expired','compromised') NOT NULL DEFAULT 'active',
      refresh_token_family VARCHAR(128) DEFAULT NULL,
      session_jti VARCHAR(128) DEFAULT NULL,
      ip_address VARCHAR(64) DEFAULT NULL,
      user_agent VARCHAR(255) DEFAULT NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      last_used_at TIMESTAMP NULL DEFAULT NULL,
      expires_at DATETIME NOT NULL,
      revoked_at DATETIME DEFAULT NULL,
      revoked_reason ENUM('none','logout','logout_all','user_disabled','role_disabled','app_disabled','tenant_disabled','billing_stop','service_stop','compromised','expired','admin_action','other') NOT NULL DEFAULT 'none',
      last_validated_at DATETIME DEFAULT NULL,
      UNIQUE KEY uniq_session_public_id (public_session_id),
      KEY idx_session_user (user_role, user_id),
      KEY idx_session_tenant (tenant_id),
      KEY idx_session_tenant_role (tenant_role_id),
      KEY idx_session_status (status),
      KEY idx_session_platform (platform),
      KEY idx_session_scope_status (tenant_id, app_id, tenant_role_id, status),
      KEY idx_session_validation (status, expires_at),
      KEY idx_session_jti (session_jti),
      KEY idx_session_refresh_family (refresh_token_family),
      KEY idx_session_mfa (mfa_method, mfa_verified_at),
      CONSTRAINT fk_sessions_tenant FOREIGN KEY (tenant_id) REFERENCES Tenants(tenant_id) ON DELETE SET NULL,
      CONSTRAINT fk_sessions_tenant_role FOREIGN KEY (tenant_role_id) REFERENCES TenantRoles(tenant_role_id) ON DELETE SET NULL,
      CONSTRAINT fk_sessions_app FOREIGN KEY (app_id) REFERENCES Applications(app_id) ON DELETE SET NULL
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);

  await pool.execute(`
    CREATE TABLE IF NOT EXISTS RefreshTokens (
      token_id BIGINT PRIMARY KEY AUTO_INCREMENT,
      session_id BIGINT NOT NULL,
      token_hash VARCHAR(255) NOT NULL,
      token_family VARCHAR(128) NOT NULL,
      status ENUM('active','used','revoked','compromised') NOT NULL DEFAULT 'active',
      previous_token_id BIGINT DEFAULT NULL,
      replaced_by_token_id BIGINT DEFAULT NULL,
      expires_at DATETIME NOT NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      used_at DATETIME DEFAULT NULL,
      last_used_at DATETIME DEFAULT NULL,
      revoked_at DATETIME DEFAULT NULL,
      reuse_detected_at DATETIME DEFAULT NULL,
      reuse_detected_ip VARCHAR(64) DEFAULT NULL,
      revoked_reason ENUM('none','rotation','logout','logout_all','reuse_detected','session_revoked','user_disabled','role_disabled','app_disabled','tenant_disabled','billing_stop','service_stop','compromised','expired','admin_action','other') NOT NULL DEFAULT 'none',
      UNIQUE KEY uniq_refresh_hash (token_hash),
      KEY idx_refresh_session (session_id),
      KEY idx_refresh_family (token_family),
      KEY idx_refresh_status_expiry (status, expires_at),
      KEY idx_refresh_family_status (token_family, status),
      CONSTRAINT fk_refresh_session FOREIGN KEY (session_id) REFERENCES Sessions(session_id) ON DELETE CASCADE
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);

  await pool.execute(`
    CREATE TABLE IF NOT EXISTS AuditLogs (
      log_id BIGINT PRIMARY KEY AUTO_INCREMENT,
      tenant_id BIGINT DEFAULT NULL,
      app_id BIGINT DEFAULT NULL,
      actor_role ENUM('admin','developer','tenant_user') DEFAULT NULL,
      actor_id BIGINT DEFAULT NULL,
      event_type VARCHAR(255) NOT NULL,
      meta_json LONGTEXT DEFAULT NULL,
      ip_address VARCHAR(64) DEFAULT NULL,
      user_agent VARCHAR(255) DEFAULT NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      KEY idx_audit_tenant (tenant_id),
      KEY idx_audit_actor (actor_role, actor_id),
      KEY idx_audit_created (created_at),
      CONSTRAINT fk_audit_tenant FOREIGN KEY (tenant_id) REFERENCES Tenants(tenant_id) ON DELETE SET NULL,
      CONSTRAINT fk_audit_app FOREIGN KEY (app_id) REFERENCES Applications(app_id) ON DELETE SET NULL
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);

  await ensureApplicationsSchema();
  await ensureTenantsSchema();
  await ensureColumn("Sessions", "tenant_role_id", "BIGINT DEFAULT NULL");
  await ensureIndex("Sessions", "idx_session_tenant_role", "(tenant_role_id)");
  await ensureColumnDefinition("Sessions", "user_role", "ENUM('admin','developer','tenant_user') NOT NULL");
  await ensureColumnDefinition("Sessions", "login_method", "ENUM('password','google','apple','facebook','passkey','otp') NOT NULL DEFAULT 'password'");
  await ensureColumnDefinition("UserIdentities", "user_role", "ENUM('admin','developer','tenant_user') NOT NULL");
  await ensureColumnDefinition("PasswordResetTokens", "user_role", "ENUM('admin','developer','tenant_user') NOT NULL");
  await ensureColumnDefinition("PendingEmailChanges", "user_role", "ENUM('admin','developer','tenant_user') NOT NULL");
  await ensureColumnDefinition("LoginOtpTokens", "user_role", "ENUM('admin','developer','tenant_user') NOT NULL");
  await ensureColumnDefinition("VerificationTokens", "user_role", "ENUM('admin','developer','tenant_user') NOT NULL");
  await ensureColumnDefinition("SecurityEvents", "user_role", "ENUM('admin','developer','tenant_user') DEFAULT NULL");
  await ensureColumnDefinition("AuditLogs", "actor_role", "ENUM('admin','developer','tenant_user') DEFAULT NULL");
  await ensureColumnDefinition("AuthEvents", "actor_role", "ENUM('admin','developer','tenant_user') DEFAULT NULL");
  await ensureColumnDefinition("AuthEvents", "source", "ENUM('audit','public_endpoint','system','developer_test') NOT NULL DEFAULT 'system'");
  await ensureColumn("WebhookDeliveries", "public_delivery_id", "VARCHAR(64) DEFAULT NULL");
  await ensureColumn("WebhookDeliveries", "application_webhook_id", "BIGINT DEFAULT NULL");
  await ensureColumn("WebhookDeliveries", "auth_event_id", "BIGINT DEFAULT NULL");
  await ensureColumn("WebhookDeliveries", "error_message", "VARCHAR(512) DEFAULT NULL");
  await ensureColumnDefinition("WebhookDeliveries", "status", "ENUM('pending','delivering','delivered','failed','retrying') NOT NULL DEFAULT 'pending'");
  await ensureUniqueIndex("WebhookDeliveries", "uniq_webhook_delivery_public_id", "(public_delivery_id)");
  await ensureIndex("WebhookDeliveries", "idx_webhook_delivery_webhook", "(application_webhook_id)");
  await ensureIndex("WebhookDeliveries", "idx_webhook_delivery_event", "(auth_event_id)");
  await ensureForeignKey(
    "WebhookDeliveries",
    "fk_webhook_delivery_webhook",
    "FOREIGN KEY (application_webhook_id) REFERENCES ApplicationWebhooks(application_webhook_id) ON DELETE SET NULL"
  );
  await ensureForeignKey(
    "WebhookDeliveries",
    "fk_webhook_delivery_event",
    "FOREIGN KEY (auth_event_id) REFERENCES AuthEvents(auth_event_id) ON DELETE SET NULL"
  );
  await ensureColumn("Admins", "failed_login_attempts", "INT NOT NULL DEFAULT 0");
  await ensureColumn("Admins", "last_failed_login_at", "DATETIME DEFAULT NULL");
  await ensureColumn("Admins", "locked_until", "DATETIME DEFAULT NULL");

  await ensureTenantUsersSchema();
  await ensureSessionAndTokenValidationSchema();
  await ensureUserIdentitiesSocialSchema();
  await ensurePasskeySchema();
  await ensureTotpMfaSchema();
  await createValidationSupportTables();
  await ensureApplicationSocialProvidersSchema();
  await ensureBillingSchema();
  await ensureBillingAutopaySchema();
  await ensureTenantRolesSchema();
  await normalizeExistingTenantRoleCodes();
  await ensureColumnDefinition("TenantRoles", "role_code", "VARCHAR(4) NOT NULL");
  await ensureColumnDefinition("TenantRoles", "totp_mfa_policy", "ENUM('off','optional','required') NOT NULL DEFAULT 'optional'");
  await backfillApplicationSettingsIntoFirstTenantRole();
  await ensureTenantEmailConfigsSchema();
  await ensureTestDataRetentionSchema();
  await pool.execute(
    `UPDATE ApplicationApiKeys
     SET api_key_id = CONCAT(
       CASE WHEN environment = 'production' THEN 'nexera_live_' ELSE 'nexera_test_' END,
       LOWER(SUBSTRING(REPLACE(UUID(), '-', ''), 1, 11))
     )
     WHERE api_key_id IS NULL OR api_key_id = '' OR api_key_id LIKE 'key\\_%'`
  );

  await verifyValidationSchemaIntegrity();
  await ensureActiveSigningKey();

  if (await tableExists("Developers")) {
    await pool.execute(`
      UPDATE UserIdentities ui
      INNER JOIN Developers d ON ui.user_role = 'developer' AND ui.user_id = d.developer_id
      SET ui.user_id = d.tenant_id
    `);

    await pool.execute(`
      UPDATE Sessions s
      INNER JOIN Developers d ON s.user_role = 'developer' AND s.user_id = d.developer_id
      SET s.user_id = d.tenant_id
    `);

    await pool.execute(`
      UPDATE VerificationTokens vt
      INNER JOIN Developers d ON vt.user_role = 'developer' AND vt.user_id = d.developer_id
      SET vt.user_id = d.tenant_id,
          vt.tenant_id = d.tenant_id
    `);

    await pool.execute(`
      UPDATE PasswordResetTokens prt
      INNER JOIN Developers d ON prt.user_role = 'developer' AND prt.user_id = d.developer_id
      SET prt.user_id = d.tenant_id,
          prt.tenant_id = d.tenant_id
    `);

    await pool.execute(`
      UPDATE AuditLogs al
      INNER JOIN Developers d ON al.actor_role = 'developer' AND al.actor_id = d.developer_id
      SET al.actor_id = d.tenant_id,
          al.tenant_id = d.tenant_id
    `);

    await pool.execute(`
      UPDATE SecurityEvents se
      INNER JOIN Developers d ON se.user_role = 'developer' AND se.user_id = d.developer_id
      SET se.user_id = d.tenant_id,
          se.tenant_id = d.tenant_id
    `);

    await pool.execute(`DROP TABLE IF EXISTS Developers`);
  }
}

async function verifyValidationSchemaIntegrity() {
  const requiredSchema = [
    {
      tableName: "Applications",
      columns: [
        "auth_mode",
        "allow_central_validation",
        "issue_jwt_access_tokens",
        "issue_id_tokens",
        "allow_revocation_feed",
        "access_token_ttl_seconds",
        "id_token_ttl_seconds",
        "refresh_token_ttl_seconds",
        "service_status",
        "service_stop_reason",
      ],
    },
    {
      tableName: "Tenants",
      columns: ["public_developer_id"],
    },
    {
      tableName: "TenantRoles",
      columns: [
        "public_role_id",
        "role_code",
        "web_session_timeout_value",
        "web_session_timeout_unit",
        "mobile_session_timeout_value",
        "mobile_session_timeout_unit",
        "require_signup_otp",
        "totp_mfa_policy",
      ],
    },
    {
      tableName: "TenantUsers",
      columns: ["public_user_id", "account_status", "status_changed_at", "status_reason"],
    },
    {
      tableName: "UserIdentities",
      columns: [
        "provider",
        "provider_subject",
        "provider_email",
        "provider_email_verified",
        "provider_metadata_json",
        "linked_at",
        "last_login_at",
      ],
    },
    {
      tableName: "UserPasskeys",
      columns: [
        "public_passkey_id",
        "tenant_id",
        "app_id",
        "tenant_role_id",
        "user_role",
        "user_id",
        "credential_id",
        "credential_public_key",
        "counter",
        "rp_id",
        "origin",
        "transports_json",
        "device_type",
        "backed_up",
        "status",
      ],
    },
    {
      tableName: "PasskeyChallenges",
      columns: [
        "challenge_hash",
        "purpose",
        "tenant_id",
        "app_id",
        "tenant_role_id",
        "user_role",
        "user_id",
        "email",
        "platform",
        "rp_id",
        "origin",
        "status",
        "expires_at",
      ],
    },
    {
      tableName: "Sessions",
      columns: [
        "public_session_id",
        "tenant_id",
        "app_id",
        "tenant_role_id",
        "role_code",
        "platform",
        "user_role",
        "status",
        "refresh_token_family",
        "session_jti",
        "expires_at",
        "revoked_reason",
        "last_validated_at",
      ],
    },
    {
      tableName: "RefreshTokens",
      columns: [
        "session_id",
        "token_hash",
        "token_family",
        "status",
        "previous_token_id",
        "replaced_by_token_id",
        "expires_at",
        "used_at",
        "last_used_at",
        "reuse_detected_at",
        "reuse_detected_ip",
        "revoked_reason",
      ],
    },
    {
      tableName: "SigningKeys",
      columns: [
        "kid",
        "algorithm",
        "purpose",
        "status",
        "public_key_pem",
        "private_key_encrypted",
        "external_key_ref",
      ],
    },
    {
      tableName: "IssuedTokens",
      columns: [
        "jti",
        "token_type",
        "tenant_id",
        "app_id",
        "tenant_role_id",
        "tenant_user_id",
        "session_id",
        "signing_key_id",
        "kid",
        "issuer",
        "audience",
        "subject",
        "status",
        "issued_at",
        "expires_at",
      ],
    },
    {
      tableName: "AuthorizationCodes",
      columns: [
        "code_hash",
        "tenant_id",
        "app_id",
        "client_id",
        "redirect_uri",
        "code_challenge",
        "code_challenge_method",
        "status",
        "expires_at",
      ],
    },
    {
      tableName: "RevocationEvents",
      columns: [
        "tenant_id",
        "app_id",
        "tenant_role_id",
        "tenant_user_id",
        "session_id",
        "refresh_token_family",
        "jti",
        "event_type",
        "occurred_at",
      ],
    },
    {
      tableName: "ValidationAuditLogs",
      columns: [
        "tenant_id",
        "app_id",
        "api_key_record_id",
        "session_id",
        "endpoint_key",
        "validation_mode",
        "result",
        "request_id",
        "created_at",
      ],
    },
    {
      tableName: "ApplicationWebhooks",
      columns: [
        "public_webhook_id",
        "tenant_id",
        "app_id",
        "url",
        "secret_encrypted",
        "event_types_json",
        "status",
      ],
    },
    {
      tableName: "AuthEvents",
      columns: [
        "public_event_id",
        "tenant_id",
        "app_id",
        "actor_role",
        "event_type",
        "source",
        "endpoint_method",
        "endpoint_path",
        "status_code",
        "success",
        "meta_json",
        "occurred_at",
      ],
    },
    {
      tableName: "WebhookDeliveries",
      columns: [
        "public_delivery_id",
        "application_webhook_id",
        "auth_event_id",
        "tenant_id",
        "app_id",
        "event_type",
        "webhook_url",
        "status",
        "attempts",
        "request_headers_json",
        "request_body_json",
        "response_status",
        "response_body",
        "error_message",
        "next_retry_at",
      ],
    },
    {
      tableName: "ApplicationSocialProviders",
      columns: [
        "tenant_id",
        "app_id",
        "provider",
        "client_id",
        "client_secret_encrypted",
        "apple_team_id",
        "apple_key_id",
        "apple_private_key_encrypted",
        "status",
      ],
    },
    {
      tableName: "SocialIdentityLinkingTransactions",
      columns: [
        "tenant_id",
        "app_id",
        "user_role",
        "user_id",
        "provider",
        "provider_subject",
        "provider_email",
        "state_hash",
        "status",
        "expires_at",
      ],
    },
  ];

  const missing = [];

  for (const { tableName, columns } of requiredSchema) {
    if (!(await tableExists(tableName))) {
      missing.push(`table:${tableName}`);
      continue;
    }

    for (const columnName of columns) {
      if (!(await columnExists(tableName, columnName))) {
        missing.push(`column:${tableName}.${columnName}`);
      }
    }
  }

  if (missing.length > 0) {
    throw new Error(
      `Validation schema integrity check failed. Missing required tables/columns: ${missing.join(", ")}`
    );
  }
}

module.exports = {
  bootstrapDatabase,
  ensureBillingAutopaySchema,
  verifyValidationSchemaIntegrity,
};
