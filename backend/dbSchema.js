const fs = require("fs/promises");
const fsSync = require("fs");
const path = require("path");
const mysql = require("mysql2/promise");
const dotenv = require("dotenv");
const { getDatabaseTransportFromEnv } = require("./utils/databaseTransport");

const TARGET_OUTPUT_FILES = {
  active: "schema-snapshot.json",
  test: "schema-snapshot.json",
  prod: "schema-snapshot.json",
  combined: "schema-snapshot.json",
};

const envPaths = [
  process.env.NODE_ENV === "production" ? path.join(__dirname, ".env.prod") : null,
  path.join(__dirname, ".env"),
].filter(Boolean);

for (const envPath of envPaths) {
  if (fsSync.existsSync(envPath)) {
    dotenv.config({ path: envPath });
    break;
  }
}

function parseEnvValue(rawValue) {
  if (rawValue === undefined || rawValue === null) {
    return rawValue;
  }

  const value = String(rawValue).trim();
  if (!value) {
    return value;
  }

  if (
    (value.startsWith('"') && value.endsWith('"')) ||
    (value.startsWith("'") && value.endsWith("'"))
  ) {
    return value.slice(1, -1);
  }

  const commentIndex = value.indexOf(" #");
  return commentIndex >= 0 ? value.slice(0, commentIndex).trim() : value;
}

function getCliOptions() {
  const options = {
    target: parseEnvValue(process.env.DB_SCHEMA_TARGET) || "active",
    outputDir: parseEnvValue(process.env.DB_SCHEMA_OUTPUT_DIR) || __dirname,
  };

  for (const arg of process.argv.slice(2)) {
    if (arg === "--all") {
      options.target = "all";
      continue;
    }

    if (arg.startsWith("--target=")) {
      options.target = arg.slice("--target=".length);
      continue;
    }

    if (arg.startsWith("--database=")) {
      options.database = arg.slice("--database=".length);
      continue;
    }

    if (arg.startsWith("--output=")) {
      options.output = arg.slice("--output=".length);
      continue;
    }

    if (arg.startsWith("--output-dir=")) {
      options.outputDir = arg.slice("--output-dir=".length);
    }
  }

  options.target = String(options.target || "active").trim().toLowerCase();
  return options;
}

function getTargetNames(options) {
  if (options.database) {
    return ["custom"];
  }

  if (options.target === "all" || options.target === "combined") {
    return ["active"];
  }

  if (["active", "test", "prod"].includes(options.target)) {
    return [options.target];
  }

  throw new Error("Invalid schema target. Use combined, active, test, prod, all, or --database=<db_name>.");
}

function resolveTargetEnvValue(target, key, fallback = null) {
  if (target === "prod") {
    return parseEnvValue(process.env[`DB_PROD_${key}`]) || fallback;
  }

  if (target === "test") {
    return parseEnvValue(process.env[`DB_TEST_${key}`]) || fallback;
  }

  return fallback;
}

function resolveActiveDatabaseName() {
  const configuredDatabase = parseEnvValue(process.env.DB_NAME);
  if (configuredDatabase) {
    return configuredDatabase;
  }

  const dbEnv = String(
    parseEnvValue(process.env.DB_ENV || process.env.APP_ENV || process.env.NODE_ENV) || ""
  ).toLowerCase();

  if (["prod", "production", "live"].includes(dbEnv)) {
    return parseEnvValue(process.env.DB_PROD_NAME);
  }

  if (["dev", "development", "local", "sandbox", "test", "testing", "staging"].includes(dbEnv)) {
    return parseEnvValue(process.env.DB_TEST_NAME);
  }

  return parseEnvValue(process.env.DB_TEST_NAME);
}

function getDbConfig(target = "active", options = {}) {
  const prefix = target === "prod" ? "DB_PROD" : target === "test" ? "DB_TEST" : "DB";
  const transport = getDatabaseTransportFromEnv(process.env, prefix);
  const user = resolveTargetEnvValue(target, "USER", parseEnvValue(process.env.DB_USER));
  const password = resolveTargetEnvValue(target, "PASSWORD", parseEnvValue(process.env.DB_PASSWORD));
  const database =
    options.database ||
    (target === "prod"
      ? parseEnvValue(process.env.DB_NAME) || parseEnvValue(process.env.DB_PROD_NAME)
      : target === "test"
        ? parseEnvValue(process.env.DB_NAME) || parseEnvValue(process.env.DB_TEST_NAME)
        : resolveActiveDatabaseName());

  if ((!transport.host && !transport.socketPath) || !user || !database) {
    throw new Error(
      `Missing required DB config for ${target}. Check DB_HOST or DB_SOCKET_PATH, plus DB_USER and DB_NAME.`
    );
  }

  return { ...transport, user, password, database, target };
}

async function queryAll(connection, sql, params = []) {
  const [rows] = await connection.query(sql, params);
  return rows;
}

function resolveOutputPath(target, options, config) {
  if (options.output) {
    return path.resolve(process.cwd(), options.output);
  }

  const outputFile = TARGET_OUTPUT_FILES[target] || `schema-snapshot.${config.database}.json`;
  return path.join(path.resolve(process.cwd(), options.outputDir), outputFile);
}

async function collectSnapshot(target, options) {
  const config = getDbConfig(target, options);
  const { target: _target, ...connectionConfig } = config;
  const connection = await mysql.createConnection({
    ...connectionConfig,
    charset: "utf8mb4",
  });

  try {
    const tables = await queryAll(
      connection,
      `
        SELECT
          TABLE_NAME,
          TABLE_TYPE,
          ENGINE,
          TABLE_ROWS,
          TABLE_COLLATION,
          TABLE_COMMENT,
          CREATE_TIME,
          UPDATE_TIME
        FROM information_schema.TABLES
        WHERE TABLE_SCHEMA = ?
        ORDER BY TABLE_NAME
      `,
      [config.database]
    );

    const columns = await queryAll(
      connection,
      `
        SELECT
          TABLE_NAME,
          COLUMN_NAME,
          ORDINAL_POSITION,
          COLUMN_DEFAULT,
          IS_NULLABLE,
          DATA_TYPE,
          COLUMN_TYPE,
          CHARACTER_MAXIMUM_LENGTH,
          NUMERIC_PRECISION,
          NUMERIC_SCALE,
          DATETIME_PRECISION,
          COLUMN_KEY,
          EXTRA,
          COLUMN_COMMENT
        FROM information_schema.COLUMNS
        WHERE TABLE_SCHEMA = ?
        ORDER BY TABLE_NAME, ORDINAL_POSITION
      `,
      [config.database]
    );

    const indexes = await queryAll(
      connection,
      `
        SELECT
          TABLE_NAME,
          INDEX_NAME,
          NON_UNIQUE,
          SEQ_IN_INDEX,
          COLUMN_NAME,
          COLLATION,
          CARDINALITY,
          SUB_PART,
          INDEX_TYPE,
          NULLABLE
        FROM information_schema.STATISTICS
        WHERE TABLE_SCHEMA = ?
        ORDER BY TABLE_NAME, INDEX_NAME, SEQ_IN_INDEX
      `,
      [config.database]
    );

    const foreignKeys = await queryAll(
      connection,
      `
        SELECT
          kcu.CONSTRAINT_NAME,
          kcu.TABLE_NAME,
          kcu.COLUMN_NAME,
          kcu.ORDINAL_POSITION,
          kcu.REFERENCED_TABLE_NAME,
          kcu.REFERENCED_COLUMN_NAME,
          rc.UPDATE_RULE,
          rc.DELETE_RULE
        FROM information_schema.KEY_COLUMN_USAGE kcu
        JOIN information_schema.REFERENTIAL_CONSTRAINTS rc
          ON rc.CONSTRAINT_SCHEMA = kcu.CONSTRAINT_SCHEMA
         AND rc.CONSTRAINT_NAME = kcu.CONSTRAINT_NAME
         AND rc.TABLE_NAME = kcu.TABLE_NAME
        WHERE kcu.TABLE_SCHEMA = ?
          AND kcu.REFERENCED_TABLE_NAME IS NOT NULL
        ORDER BY kcu.TABLE_NAME, kcu.CONSTRAINT_NAME, kcu.ORDINAL_POSITION
      `,
      [config.database]
    );

    const views = await queryAll(
      connection,
      `
        SELECT
          TABLE_NAME,
          CHECK_OPTION,
          IS_UPDATABLE,
          SECURITY_TYPE
        FROM information_schema.VIEWS
        WHERE TABLE_SCHEMA = ?
        ORDER BY TABLE_NAME
      `,
      [config.database]
    );

    const triggers = await queryAll(
      connection,
      `
        SELECT
          TRIGGER_NAME,
          EVENT_OBJECT_TABLE,
          EVENT_MANIPULATION,
          ACTION_TIMING,
          ACTION_STATEMENT
        FROM information_schema.TRIGGERS
        WHERE TRIGGER_SCHEMA = ?
        ORDER BY EVENT_OBJECT_TABLE, TRIGGER_NAME
      `,
      [config.database]
    );

    const routines = await queryAll(
      connection,
      `
        SELECT
          ROUTINE_NAME,
          ROUTINE_TYPE,
          DATA_TYPE,
          ROUTINE_DEFINITION
        FROM information_schema.ROUTINES
        WHERE ROUTINE_SCHEMA = ?
        ORDER BY ROUTINE_TYPE, ROUTINE_NAME
      `,
      [config.database]
    );

    const createStatements = {};
    for (const table of tables) {
      const statementType = table.TABLE_TYPE === "VIEW" ? "VIEW" : "TABLE";
      const [ddlRows] = await connection.query(
        `SHOW CREATE ${statementType} \`${table.TABLE_NAME}\``
      );
      createStatements[table.TABLE_NAME] =
        ddlRows?.[0]?.["Create Table"] ||
        ddlRows?.[0]?.["Create View"] ||
        null;
    }

    return {
      target,
      database: config.database,
      generatedAt: new Date().toISOString(),
      summary: {
        tableCount: tables.filter((table) => table.TABLE_TYPE === "BASE TABLE").length,
        viewCount: views.length,
        triggerCount: triggers.length,
        routineCount: routines.length,
        columnCount: columns.length,
        foreignKeyCount: foreignKeys.length,
        indexEntryCount: indexes.length,
      },
      tables,
      columns,
      indexes,
      foreignKeys,
      views,
      triggers,
      routines,
      createStatements,
    };
  } finally {
    await connection.end();
  }
}

async function generateSnapshot(target, options) {
  const snapshot = await collectSnapshot(target, options);
  const outputPath = resolveOutputPath(target, options, { database: snapshot.database });
  await fs.writeFile(outputPath, `${JSON.stringify(snapshot, null, 2)}\n`, "utf8");

  console.log(`Schema snapshot for ${target} (${snapshot.database}) written to ${outputPath}`);
  console.log(JSON.stringify(snapshot.summary, null, 2));
}

async function main() {
  const options = getCliOptions();
  const targets = getTargetNames(options);

  for (const target of targets) {
    await generateSnapshot(target, options);
  }
}

main().catch((error) => {
  console.error("Failed to generate schema snapshot:", error.message);
  process.exit(1);
});
