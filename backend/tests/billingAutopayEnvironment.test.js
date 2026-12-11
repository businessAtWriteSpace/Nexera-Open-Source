const assert = require("node:assert/strict");
const test = require("node:test");
const { getBillingAutopayMode } = require("../utils/billingAutopayEnvironment");

test("AutoPay requires production runtime and database configuration", (t) => {
  const settings = {
    NODE_ENV: "development",
    NEXERA_LOCAL_DEV: "true",
    DB_ENV: "test",
    DB_NAME: "example_Test",
    DB_TEST_NAME: "example_Test",
    DB_PROD_NAME: "example_Prod",
  };
  const original = new Map(Object.keys(settings).map(key => [key, process.env[key]]));
  t.after(() => {
    for (const [key, value] of original) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  Object.assign(process.env, settings);
  assert.equal(getBillingAutopayMode(), null);

  Object.assign(process.env, { NODE_ENV: "production", DB_ENV: "production", DB_NAME: "example_Prod" });
  assert.equal(getBillingAutopayMode(), null);

  process.env.NEXERA_LOCAL_DEV = "false";
  assert.equal(getBillingAutopayMode(), "live");

  process.env.DB_NAME = " EXAMPLE_TEST ";
  assert.equal(getBillingAutopayMode(), null);

  process.env.DB_NAME = "example_Other";
  assert.equal(getBillingAutopayMode(), null);

  Object.assign(process.env, { DB_NAME: "example_Prod", DB_ENV: "staging" });
  assert.equal(getBillingAutopayMode(), null);
});
