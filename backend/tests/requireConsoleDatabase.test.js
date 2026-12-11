const assert = require("node:assert/strict");
const test = require("node:test");

const requireConsoleDatabase = require("../middleware/requireConsoleDatabase");
const { isSandboxDatabase } = require("../middleware/requireConsoleDatabase");

test("single DB mode is not treated as a sandbox database", () => {
  assert.equal(
    isSandboxDatabase({
      DB_NAME: "nexera_archive_example",
      DB_ENV: "sandbox",
      DB_TEST_NAME: "writespa_nexeraapitest",
      DB_PROD_NAME: "nexera_archive_example",
    }),
    false
  );
});

test("console routes stay available in single DB mode", () => {
  let nextCalled = false;

  requireConsoleDatabase({}, {}, () => {
    nextCalled = true;
  });

  assert.equal(nextCalled, true);
});
