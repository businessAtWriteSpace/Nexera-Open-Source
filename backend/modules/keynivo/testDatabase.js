const { readFileSync } = require("node:fs");
const { isAbsolute, resolve } = require("node:path");
const { parse } = require("dotenv");
const { getDatabaseTransport } = require("../../utils/databaseTransport");

const backendDirectory = resolve(__dirname, "../..");
const nonProductionEnvironments = new Set(["dev", "development", "local", "sandbox", "test", "testing", "staging"]);
const databaseNamePattern = /^[\w$-]{1,64}$/;
const labeledDatabase = /^[ \t]*#?[ \t]*(DB_NAME[ \t]*=.*?)[ \t]*#[ \t]*DB[ \t]+for[ \t]+(Test|Prod)[ \t]*$/gim;

class KeynivoTestDatabaseError extends Error {}

function value(raw) {
  return String(raw ?? "").trim();
}

function readPrivateEnv(path, optional = false) {
  try {
    return readFileSync(path, "utf8");
  } catch (error) {
    if (optional && error.code === "ENOENT") return "";
    throw new KeynivoTestDatabaseError("Could not read the Keynivo test database environment file.");
  }
}

function parseKeynivoBaseEnv(contents) {
  const base = parse(contents);
  const matches = [...contents.matchAll(labeledDatabase)];
  if (!matches.length) return base;

  const names = new Map(matches.map(([, assignment, label]) => [label.toLowerCase(), value(parse(assignment).DB_NAME)]));
  const testName = names.get("test");
  const prodName = names.get("prod");
  if (matches.length !== 2 || !databaseNamePattern.test(testName || "") ||
      !databaseNamePattern.test(prodName || "") || testName.toLowerCase() === prodName.toLowerCase()) {
    throw new KeynivoTestDatabaseError("DB for Test and DB for Prod must each label one distinct DB_NAME assignment.");
  }
  if ((value(base.DB_TEST_NAME) && value(base.DB_TEST_NAME) !== testName) ||
      (value(base.DB_PROD_NAME) && value(base.DB_PROD_NAME) !== prodName)) {
    throw new KeynivoTestDatabaseError("The labeled databases disagree with DB_TEST_NAME or DB_PROD_NAME.");
  }

  base.DB_TEST_NAME = testName;
  base.DB_PROD_NAME = prodName;
  // The explicit label identifies this active local DB_NAME as the test schema.
  // Keep every other active name eligible for the production protection check.
  if (value(base.DB_NAME).toLowerCase() === testName.toLowerCase()) delete base.DB_NAME;
  return base;
}

function protectedDatabaseNames(env) {
  const mode = value(env.DB_ENV || env.APP_ENV || env.NODE_ENV).toLowerCase();
  return [value(env.DB_PROD_NAME), nonProductionEnvironments.has(mode) ? "" : value(env.DB_NAME)]
    .filter(Boolean)
    .map((name) => name.toLowerCase());
}

function resolveKeynivoTestDatabaseConfig(env, protectedNames = []) {
  const database = value(env.DB_TEST_NAME);
  if (!databaseNamePattern.test(database)) {
    throw new KeynivoTestDatabaseError("Set DB_TEST_NAME to the designated physical Nexera test database.");
  }

  if ([...protectedDatabaseNames(env), ...protectedNames].some((name) => database.toLowerCase() === name.toLowerCase())) {
    throw new KeynivoTestDatabaseError("DB_TEST_NAME must differ from the production database and the active deployment database.");
  }

  const testSocket = value(env.DB_TEST_SOCKET_PATH);
  const testHost = value(env.DB_TEST_HOST);
  const testPort = value(env.DB_TEST_PORT);
  const baseSocket = value(env.DB_SOCKET_PATH);
  const socketPath = testSocket || (!(testHost || testPort) ? baseSocket : "");
  const baseHost = value(env.DB_HOST);
  const basePort = Number(value(env.DB_PORT) || "3306");
  const baseUser = value(env.DB_USER);
  const host = testHost || baseHost;
  const port = testPort ? Number(testPort) : basePort;
  const user = value(env.DB_TEST_USER) || (!testSocket ? baseUser : "");
  const sharesBaseConnection = socketPath ? !testSocket : !baseSocket && host === baseHost && port === basePort;
  const shareCredentials = sharesBaseConnection && user === baseUser;
  const password = String(env.DB_TEST_PASSWORD ?? (shareCredentials ? env.DB_PASSWORD : "") ?? "");
  if (socketPath && !isAbsolute(socketPath)) {
    throw new KeynivoTestDatabaseError("DB_TEST_SOCKET_PATH must be an absolute Unix socket path.");
  }
  if ((!host && !socketPath) || !user || (!socketPath && (!Number.isInteger(port) || port < 1 || port > 65535))) {
    throw new KeynivoTestDatabaseError("Set a valid host, user and port for the Nexera test database.");
  }

  return {
    ...getDatabaseTransport({ host, port, socketPath, tlsCaFile: value(env.DB_TEST_TLS_CA_FILE) || value(env.DB_TLS_CA_FILE) }),
    user,
    password,
    database,
    connectTimeout: 5000,
    multipleStatements: false,
    supportBigNumbers: true,
    bigNumberStrings: true,
  };
}

function loadKeynivoTestDatabaseConfig({ envFile, env = process.env, requireProductionDatabase = false } = {}) {
  const baseContents = readPrivateEnv(resolve(backendDirectory, ".env"), true);
  const base = parseKeynivoBaseEnv(baseContents);
  const test = parse(readPrivateEnv(envFile ? resolve(envFile) : resolve(backendDirectory, ".env.test"), !envFile));
  if (requireProductionDatabase && ![base, test, env].some((source) => databaseNamePattern.test(value(source.DB_PROD_NAME)))) {
    throw new KeynivoTestDatabaseError("Identify the physical production database before enabling Keynivo test accounts.");
  }
  const labeledTestName = new RegExp(labeledDatabase).test(baseContents) ? base.DB_TEST_NAME.toLowerCase() : "";
  const sources = [base, test, env].map((source) => {
    // dotenv may have restored the active DB_NAME already identified as Test in the file.
    if (!labeledTestName || labeledTestName !== value(source.DB_NAME).toLowerCase()) return source;
    return { ...source, DB_NAME: undefined };
  });
  const protectedNames = sources.flatMap(protectedDatabaseNames);
  return resolveKeynivoTestDatabaseConfig(Object.assign({}, ...sources), protectedNames);
}

async function assertSelectedKeynivoTestDatabase(connection, expectedDatabase) {
  if (!expectedDatabase) throw new KeynivoTestDatabaseError("An explicit test database is required.");
  const [rows] = await connection.execute("SELECT DATABASE() AS databaseName");
  if (rows[0]?.databaseName !== expectedDatabase) {
    throw new KeynivoTestDatabaseError("The connected database does not match DB_TEST_NAME. No Keynivo write was attempted.");
  }
}

module.exports = {
  KeynivoTestDatabaseError,
  loadKeynivoTestDatabaseConfig,
  parseKeynivoBaseEnv,
  resolveKeynivoTestDatabaseConfig,
  assertSelectedKeynivoTestDatabase,
};
