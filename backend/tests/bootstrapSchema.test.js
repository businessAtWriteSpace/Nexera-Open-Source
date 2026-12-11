const test = require("node:test");
const assert = require("node:assert/strict");
const pool = require("../config/db");
const { verifyValidationSchemaIntegrity } = require("../services/bootstrapService");

async function withMockPool(handler, fn) {
  const originalExecute = pool.execute;
  pool.execute = handler;
  try {
    return await fn();
  } finally {
    pool.execute = originalExecute;
  }
}

function createSchemaIntegrityHandler({ missingColumns = new Set(), missingTables = new Set() } = {}) {
  return async (sql, params = []) => {
    if (sql.includes("information_schema.TABLES")) {
      return [[{ table_count: missingTables.has(params[0]) ? 0 : 1 }]];
    }

    if (sql.includes("information_schema.COLUMNS")) {
      const key = `${params[0]}.${params[1]}`;
      return [[{ column_count: missingColumns.has(key) ? 0 : 1 }]];
    }

    throw new Error(`Unexpected SQL in bootstrap schema test: ${sql}`);
  };
}

test("bootstrap schema integrity check passes when Section 2 validation tables and columns exist", async () => {
  await withMockPool(createSchemaIntegrityHandler(), async () => {
    await assert.doesNotReject(() => verifyValidationSchemaIntegrity());
  });
});

test("bootstrap schema integrity check fails closed when a required Section 2 column is missing", async () => {
  await withMockPool(
    createSchemaIntegrityHandler({
      missingColumns: new Set(["TenantRoles.public_role_id"]),
    }),
    async () => {
      await assert.rejects(
        () => verifyValidationSchemaIntegrity(),
        /column:TenantRoles\.public_role_id/
      );
    }
  );
});
