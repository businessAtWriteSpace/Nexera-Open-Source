const mysql = require("mysql2/promise");
const nodemailer = require("nodemailer");
const { createKeynivoAccountMail } = require("./accountMail");
const { createKeynivoAccountCredentialsService } = require("./accountCredentialsService");
const { createKeynivoAccountService } = require("./accountService");
const { createKeynivoAccountDeletionService } = require("./accountDeletionService");
const { createKeynivoSocialFlow, providerSettings } = require("./socialAccountFlow");
const { createKeynivoCloudVaultService } = require("./cloudVaultService");
const { isProductionRuntime } = require("../../utils/securityConfig");
const { assertSelectedKeynivoProductionDatabase, resolveKeynivoProductionDatabaseConfig } = require("./productionDatabase");
const { assertSelectedKeynivoTestDatabase, loadKeynivoTestDatabaseConfig } = require("./testDatabase");

function createConnectionRunner(pool, database, assertSelectedDatabase) {
  return async (operation) => {
    const connection = await pool.getConnection();
    try {
      await assertSelectedDatabase(connection, database);
      return await operation(connection);
    } finally {
      connection.release();
    }
  };
}

function createTestConnectionRunner(pool, database) {
  return createConnectionRunner(pool, database, assertSelectedKeynivoTestDatabase);
}

function createKeynivoAccountRuntime(env, { createMailTransport = nodemailer.createTransport } = {}) {
  const productionEnabled = env.KEYNIVO_PROD_ACCOUNTS_ENABLED === "true";
  const testEnabled = env.KEYNIVO_TEST_ACCOUNTS_ENABLED === "true";
  if (productionEnabled === testEnabled) return null;

  const scope = productionEnabled ? "PROD" : "TEST";
  const secret = (env[`KEYNIVO_${scope}_AUTH_SECRET`] || "").trim();
  if (Buffer.byteLength(secret) < 32) return null;

  try {
    const config = productionEnabled
      ? resolveKeynivoProductionDatabaseConfig(env)
      : loadKeynivoTestDatabaseConfig({ env, requireProductionDatabase: true });
    const mail = createKeynivoAccountMail(env, createMailTransport);
    const sendVerification = productionEnabled && env.KEYNIVO_PROD_EMAIL_PASSWORD_ENABLED === "false"
      ? null
      : mail?.sendVerification ?? null;
    if (!productionEnabled && !sendVerification) return null;

    const pool = mysql.createPool({ ...config, connectionLimit: 4, queueLimit: 8, timezone: "Z" });
    const assertSelectedDatabase = productionEnabled
      ? assertSelectedKeynivoProductionDatabase
      : assertSelectedKeynivoTestDatabase;
    const withConnection = createConnectionRunner(pool, config.database, assertSelectedDatabase);
    const service = createKeynivoAccountService({ withConnection, sendVerification, secret });
    const credentials = sendVerification && createKeynivoAccountCredentialsService({
      withConnection, secret, sendEmailChange: mail.sendEmailChange, sendPasswordReset: mail.sendPasswordReset,
    });
    const deletion = createKeynivoAccountDeletionService({
      withConnection, secret, sendCode: mail?.sendDeletionCode,
      statusEnabled: testEnabled && !isProductionRuntime(env), directEnabled: productionEnabled || !isProductionRuntime(env),
    });
    const social = createKeynivoSocialFlow({
      withConnection, secret, providers: providerSettings(env, scope), completeSocialFlow: service.completeSocialFlow,
    });
    const cloudKey = (env[`KEYNIVO_${scope}_CLOUD_BACKUP_KEY`] || "").trim().toLowerCase();
    const otherScope = productionEnabled ? "TEST" : "PROD";
    const otherCloudKey = (env[`KEYNIVO_${otherScope}_CLOUD_BACKUP_KEY`] || "").trim().toLowerCase();
    const cloudEnabled = (productionEnabled || !isProductionRuntime(env)) &&
      env[`KEYNIVO_${scope}_CLOUD_BACKUP_ENABLED`] === "true" && /^[a-f0-9]{64}$/.test(cloudKey) &&
      cloudKey !== secret.toLowerCase() && cloudKey !== otherCloudKey;
    const cloud = cloudEnabled ? createKeynivoCloudVaultService({
      withConnection, authSecret: secret, encryptionKey: Buffer.from(cloudKey, "hex"), social,
      allowUnlinkLastMethod: !productionEnabled,
    }) : null;
    return { ...service, social, deletion, cloud, credentials, emailPasswordAvailable: Boolean(sendVerification) };
  } catch (error) {
    console.warn("Keynivo accounts could not be configured.", error.name);
    return null;
  }
}

module.exports = { createKeynivoAccountRuntime, createTestConnectionRunner };
