const TEST_AUTOPAY_INVOICE_PREFIX = "TEST-AUTOPAY-";
const productionEnvironments = new Set(["production", "prod", "live"]);

function getBillingAutopayMode() {
  const env = process.env;
  if (env.NODE_ENV !== "production" || env.NEXERA_LOCAL_DEV === "true") return null;
  const databaseMode = String(env.DB_ENV || env.APP_ENV || env.NODE_ENV).trim().toLowerCase();
  const productionDatabase = String(env.DB_PROD_NAME || "").trim().toLowerCase();
  const database = String(env.DB_NAME || env.DB_PROD_NAME || "").trim().toLowerCase();
  const testDatabase = String(env.DB_TEST_NAME || "").trim().toLowerCase();
  if (!productionEnvironments.has(databaseMode) || (testDatabase && database === testDatabase) ||
      (productionDatabase && database !== productionDatabase)) return null;
  return "live";
}

function isAutopayTestInvoice(invoice) {
  return typeof invoice?.invoice_number === "string" && invoice.invoice_number.startsWith(TEST_AUTOPAY_INVOICE_PREFIX);
}

module.exports = {
  TEST_AUTOPAY_INVOICE_PREFIX,
  getBillingAutopayMode,
  isAutopayTestInvoice,
};
