const pool = require("../config/db");
const { getIndiaYearMonth } = require("./usageEventService");
const {
  countUnprocessedUsageEventsForPeriod,
  runUsageAggregationWorker,
} = require("./usageAggregationService");
const {
  revokeAllForApplication,
  revokeAllForTenant,
} = require("./refreshTokenService");
const { recordOperationalEvent } = require("./operationsService");
const { TEST_AUTOPAY_INVOICE_PREFIX } = require("../utils/billingAutopayEnvironment");
const { emitRevocationEvent } = require("./revocationService");

const BILLING_USAGE_AGGREGATION_MAX_BATCHES = Number(process.env.BILLING_USAGE_AGGREGATION_MAX_BATCHES || 200);
const BILLING_USAGE_AGGREGATION_BATCH_SIZE = Number(process.env.BILLING_USAGE_AGGREGATION_BATCH_SIZE || 500);

function normalizeIndiaDate(date = new Date()) {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Kolkata",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(date);
}

function parseBooleanEnv(value, fallback = false) {
  if (value === undefined || value === null) {
    return fallback;
  }

  const normalized = String(value).trim().toUpperCase();
  if (["1", "YES", "TRUE", "ON"].includes(normalized)) return true;
  if (["0", "NO", "FALSE", "OFF"].includes(normalized)) return false;
  return fallback;
}

function parseNumberEnv(value, fallback = 0) {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function parseTierLimit(value, fallback = null) {
  const normalized = String(value || "").trim().toUpperCase();
  if (!normalized || normalized === "UNLIMITED") {
    return null;
  }

  const parsed = Number(normalized);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

function getBillingConfig() {
  const paymentRequiredInProduction = process.env.NODE_ENV === "production";

  return {
    paymentRequiredInProduction,
    noCardRequired: true,
    billingTimezone: process.env.BILLING_TIMEZONE || "Asia/Kolkata",
    minimumMonthlyFeeInr: Math.max(0, parseNumberEnv(process.env.BILLING_MINIMUM_MONTHLY_FEE_INR, 0)),
    invoiceGenerationDay: Math.min(28, Math.max(1, parseNumberEnv(process.env.BILLING_INVOICE_GENERATION_DAY, 5))),
    invoiceDueDay: Math.min(28, Math.max(1, parseNumberEnv(process.env.BILLING_INVOICE_DUE_DAY, 15))),
    suspendOnOverdue: parseBooleanEnv(process.env.BILLING_SUSPEND_ON_OVERDUE, true),
    mauTiers: [
      {
        tier: 1,
        limit: parseTierLimit(process.env.BILLING_MAU_TIER_1_LIMIT, 10000),
        priceInr: Math.max(0, parseNumberEnv(process.env.BILLING_MAU_TIER_1_PRICE_INR, 0)),
      },
      {
        tier: 2,
        limit: parseTierLimit(process.env.BILLING_MAU_TIER_2_LIMIT, 40000),
        priceInr: Math.max(0, parseNumberEnv(process.env.BILLING_MAU_TIER_2_PRICE_INR, 0)),
      },
      {
        tier: 3,
        limit: parseTierLimit(process.env.BILLING_MAU_TIER_3_LIMIT, 50000),
        priceInr: Math.max(0, parseNumberEnv(process.env.BILLING_MAU_TIER_3_PRICE_INR, 0)),
      },
      {
        tier: 4,
        limit: parseTierLimit(process.env.BILLING_MAU_TIER_4_LIMIT, 100000),
        priceInr: Math.max(0, parseNumberEnv(process.env.BILLING_MAU_TIER_4_PRICE_INR, 0)),
      },
      {
        tier: 5,
        limit: parseTierLimit(process.env.BILLING_MAU_TIER_5_LIMIT, null),
        priceInr: Math.max(0, parseNumberEnv(process.env.BILLING_MAU_TIER_5_PRICE_INR, 0)),
      },
    ],
  };
}

async function getTenantBillingPolicy(tenantId, conn = pool) {
  const [rows] = await conn.execute(
    `SELECT tenant_id, unlimited_api_access
     FROM Tenants
     WHERE tenant_id = ?
     LIMIT 1`,
    [tenantId]
  );

  const tenant = rows[0] || null;
  const unlimitedApiAccess = Boolean(Number(tenant?.unlimited_api_access || 0));
  const paymentRequired = process.env.NODE_ENV === "production" && !unlimitedApiAccess;

  return {
    tenantId,
    nodeEnv: process.env.NODE_ENV || "development",
    paymentRequired,
    noCardRequired: true,
    billingNotRequired: !paymentRequired,
    billingSettingsAvailable: !unlimitedApiAccess,
  };
}

function formatInvoiceNumber(tenantId, billingYear, billingMonth) {
  return `INV-${tenantId}-${billingYear}${String(billingMonth).padStart(2, "0")}`;
}

function createBillingError(message, code, statusCode = 409) {
  const error = new Error(message);
  error.code = code;
  error.statusCode = statusCode;
  return error;
}

function getInvoiceDueDateForBillingPeriod({ billingYear, billingMonth, invoiceDueDay }) {
  const normalizedYear = Number(billingYear);
  const normalizedMonth = Number(billingMonth);
  const dueDay = Math.min(28, Math.max(1, Number(invoiceDueDay) || 15));

  if (!Number.isInteger(normalizedYear) || !Number.isInteger(normalizedMonth) || normalizedMonth < 1 || normalizedMonth > 12) {
    throw createBillingError("Invalid billing period.", "INVALID_BILLING_PERIOD", 400);
  }

  const dueYear = normalizedMonth === 12 ? normalizedYear + 1 : normalizedYear;
  const dueMonthIndex = normalizedMonth % 12;
  const dueMonth = dueMonthIndex + 1;
  return `${dueYear}-${String(dueMonth).padStart(2, "0")}-${String(dueDay).padStart(2, "0")} 00:00:00`;
}

function getPreviousIndiaBillingPeriod(date = new Date()) {
  const current = getIndiaYearMonth(date);
  if (current.month === 1) {
    return { year: current.year - 1, month: 12 };
  }

  return { year: current.year, month: current.month - 1 };
}

async function getTenantOutstandingInvoiceAmount(tenantId, conn = pool) {
  const [rows] = await conn.execute(
    `SELECT COALESCE(SUM(outstanding_amount_inr), 0) AS outstanding_amount_inr
     FROM TenantInvoices
     WHERE tenant_id = ?
       AND invoice_number NOT LIKE ?
       AND invoice_status NOT IN ('paid','cancelled')
       AND outstanding_amount_inr > 0`,
    [tenantId, TEST_AUTOPAY_INVOICE_PREFIX + "%"]
  );

  return Number(rows[0]?.outstanding_amount_inr || 0);
}

async function ensureUsageAggregatedForBillingPeriod({ billingYear, billingMonth }) {
  let remaining = await countUnprocessedUsageEventsForPeriod({ billingYear, billingMonth });
  let processedEvents = 0;
  let batches = 0;

  while (remaining > 0 && batches < BILLING_USAGE_AGGREGATION_MAX_BATCHES) {
    const result = await runUsageAggregationWorker({
      maxBatches: 1,
      batchSize: BILLING_USAGE_AGGREGATION_BATCH_SIZE,
    });
    const processedInBatch = Number(result.processedEvents || 0);

    processedEvents += processedInBatch;
    batches += 1;

    const nextRemaining = await countUnprocessedUsageEventsForPeriod({ billingYear, billingMonth });
    if (nextRemaining === remaining && processedInBatch === 0) {
      break;
    }
    remaining = nextRemaining;
  }

  if (remaining > 0) {
    throw createBillingError(
      "Usage aggregation is not complete for this billing period. Retry invoice generation after aggregation catches up.",
      "USAGE_AGGREGATION_INCOMPLETE"
    );
  }

  return { processedEvents, batches, remainingUnprocessedEvents: remaining };
}

function createPricingSnapshot() {
  const config = getBillingConfig();
  return JSON.stringify(
    {
      currency: "INR",
      billingTimezone: config.billingTimezone,
      minimumMonthlyFeeInr: config.minimumMonthlyFeeInr,
      invoiceGenerationDay: config.invoiceGenerationDay,
      invoiceDueDay: config.invoiceDueDay,
      suspendOnOverdue: config.suspendOnOverdue,
      tiers: config.mauTiers,
    },
    null,
    2
  );
}

async function ensureTenantBillingProfile(tenantId, conn = pool) {
  const [rows] = await conn.execute(
    `SELECT *
     FROM TenantBillingProfiles
     WHERE tenant_id = ?
     LIMIT 1`,
    [tenantId]
  );

  if (rows[0]) {
    return rows[0];
  }

  const [result] = await conn.execute(
    `INSERT INTO TenantBillingProfiles
      (tenant_id, billing_currency, billing_timezone, billing_status)
     VALUES (?, 'INR', ?, 'active')`,
    [tenantId, getBillingConfig().billingTimezone]
  );

  const [createdRows] = await conn.execute(
    `SELECT *
     FROM TenantBillingProfiles
     WHERE tenant_billing_profile_id = ?
     LIMIT 1`,
    [result.insertId]
  );

  return createdRows[0] || null;
}

async function getApplicationPaymentState({ tenantId, appId, conn = pool }) {
  const policy = await getTenantBillingPolicy(tenantId, conn);
  const [applicationRows] = await conn.execute(
    `SELECT app_id, tenant_id, name, service_status, service_stop_reason, service_stopped_at
     FROM Applications
     WHERE tenant_id = ? AND app_id = ?
     LIMIT 1`,
    [tenantId, appId]
  );

  return {
    ...policy,
    appId,
    application: applicationRows[0] || null,
    hasValidLinkedPaymentMethod: false,
    defaultPaymentMethod: null,
    linkedPaymentMethodCount: 0,
    activationAllowed: true,
  };
}

async function ensureApplicationPaymentReady({ tenantId, appId }) {
  return getApplicationPaymentState({ tenantId, appId });
}

async function reconcileApplicationPaymentState({ tenantId, appId, conn = pool }) {
  const policy = await getTenantBillingPolicy(tenantId, conn);
  return { stopped: false, restored: true, paymentRequired: policy.paymentRequired, appId };
}

async function listTenantInvoices(tenantId) {
  const [rows] = await pool.execute(
    `SELECT tenant_invoice_id, tenant_id, invoice_number, billing_year, billing_month, invoice_status, currency,
            subtotal_amount_inr, minimum_fee_amount_inr, total_amount_inr, amount_paid_inr, outstanding_amount_inr,
            generated_at, due_at, paid_at, service_stopped_at,
            razorpay_order_id, razorpay_payment_id, payment_attempted_at, payment_error, pricing_snapshot_json,
            created_at, updated_at
     FROM TenantInvoices
     WHERE tenant_id = ? AND invoice_number NOT LIKE ?
     ORDER BY billing_year DESC, billing_month DESC, created_at DESC`,
    [tenantId, TEST_AUTOPAY_INVOICE_PREFIX + "%"]
  );

  return rows;
}

async function getTenantInvoice(tenantId, tenantInvoiceId) {
  const [rows] = await pool.execute(
    `SELECT tenant_invoice_id, tenant_id, invoice_number, billing_year, billing_month, invoice_status, currency,
            subtotal_amount_inr, minimum_fee_amount_inr, total_amount_inr, amount_paid_inr, outstanding_amount_inr,
            generated_at, due_at, paid_at, service_stopped_at,
            razorpay_order_id, razorpay_payment_id, payment_attempted_at, payment_error, pricing_snapshot_json,
            created_at, updated_at
     FROM TenantInvoices
     WHERE tenant_id = ? AND tenant_invoice_id = ? AND invoice_number NOT LIKE ?
     LIMIT 1`,
    [tenantId, tenantInvoiceId, TEST_AUTOPAY_INVOICE_PREFIX + "%"]
  );

  if (!rows[0]) {
    return null;
  }

  const [lineItems] = await pool.execute(
    `SELECT tenant_invoice_line_item_id, tenant_invoice_id, tenant_id, app_id, tenant_role_id, line_type, description,
            quantity, unit_price_inr, amount_inr, tier_start, tier_end, billing_year, billing_month,
            pricing_snapshot_json, created_at
     FROM TenantInvoiceLineItems
     WHERE tenant_invoice_id = ?
     ORDER BY tenant_invoice_line_item_id ASC`,
    [tenantInvoiceId]
  );

  return {
    invoice: rows[0],
    lineItems,
  };
}

async function getMonthUsageSummary(tenantId, billingYear, billingMonth) {
  const [rows] = await pool.execute(
    `SELECT app_id, tenant_role_id, active_user_count, first_event_at, last_event_at
     FROM RoleMonthlyUsage
     WHERE tenant_id = ? AND billing_year = ? AND billing_month = ?`,
    [tenantId, billingYear, billingMonth]
  );

  const byApp = new Map();
  for (const row of rows) {
    const key = String(row.app_id);
    const current = byApp.get(key) || { appId: row.app_id, activeUserCount: 0, roles: [] };
    current.activeUserCount += Number(row.active_user_count || 0);
    current.roles.push(row);
    byApp.set(key, current);
  }

  return Array.from(byApp.values());
}

async function getActiveBillingApplications(tenantId, conn = pool) {
  const [rows] = await conn.execute(
    `SELECT app_id, tenant_id, name, setup_status, status, service_status
     FROM Applications
     WHERE tenant_id = ?
       AND status = 'active'
       AND setup_status = 'active'
       AND service_status = 'active'
     ORDER BY created_at ASC, app_id ASC`,
    [tenantId]
  );

  return rows;
}

function buildTierBreakdown(activeUserCount, tiers = getBillingConfig().mauTiers) {
  const sortedTiers = [...tiers];
  let remaining = Math.max(0, Number(activeUserCount) || 0);
  let lowerBound = 1;
  const items = [];

  for (const tier of sortedTiers) {
    if (remaining <= 0) {
      break;
    }

    const tierLimit = tier.limit;
    const tierRange = tierLimit ? Math.max(0, tierLimit - lowerBound + 1) : remaining;
    const quantity = tierLimit ? Math.min(remaining, tierRange) : remaining;
    const amount = Number((quantity * tier.priceInr).toFixed(2));
    const upperBound = tierLimit || lowerBound + quantity - 1;

    items.push({
      tier: tier.tier,
      start: lowerBound,
      end: upperBound,
      quantity,
      unitPriceInr: tier.priceInr,
      amountInr: amount,
    });

    remaining -= quantity;
    lowerBound = tierLimit ? tierLimit + 1 : lowerBound + quantity;
  }

  return items;
}

async function generateTenantInvoiceForMonth({ tenantId, billingYear, billingMonth, skipUsageAggregation = false }) {
  const config = getBillingConfig();
  const pricingSnapshot = createPricingSnapshot();
  const dueDate = getInvoiceDueDateForBillingPeriod({
    billingYear,
    billingMonth,
    invoiceDueDay: config.invoiceDueDay,
  });

  const policy = await getTenantBillingPolicy(tenantId);
  if (!policy.paymentRequired) {
    return {
      invoiceId: null,
      created: false,
      skipped: true,
      reason: "billing_not_required",
      billingNotRequired: true,
    };
  }

  const [preExistingRows] = await pool.execute(
    `SELECT tenant_invoice_id
     FROM TenantInvoices
     WHERE tenant_id = ? AND billing_year = ? AND billing_month = ?
     LIMIT 1`,
    [tenantId, billingYear, billingMonth]
  );

  if (preExistingRows.length) {
    return {
      invoiceId: preExistingRows[0].tenant_invoice_id,
      created: false,
      skipped: true,
      reason: "existing_invoice_immutable",
    };
  }

  if (!skipUsageAggregation) {
    await ensureUsageAggregatedForBillingPeriod({ billingYear, billingMonth });
  }

  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();

    await ensureTenantBillingProfile(tenantId, conn);

    const [existingRows] = await conn.execute(
      `SELECT tenant_invoice_id
       FROM TenantInvoices
       WHERE tenant_id = ? AND billing_year = ? AND billing_month = ?
       LIMIT 1`,
      [tenantId, billingYear, billingMonth]
    );

    if (existingRows.length) {
      await conn.commit();
      return {
        invoiceId: existingRows[0].tenant_invoice_id,
        created: false,
        skipped: true,
        reason: "existing_invoice_immutable",
      };
    }

    const usageSummary = await getMonthUsageSummary(tenantId, billingYear, billingMonth);
    const activeApplications = await getActiveBillingApplications(tenantId, conn);
    const usageSummaryByApp = new Map(usageSummary.map((entry) => [String(entry.appId), entry]));
    const invoiceApplications = activeApplications
      .map((application) => ({
        application,
        usage: usageSummaryByApp.get(String(application.app_id)) || {
          appId: application.app_id,
          activeUserCount: 0,
          roles: [],
        },
      }))
      .filter(({ usage }) => Number(usage.activeUserCount || 0) > 0 || config.minimumMonthlyFeeInr > 0);

    if (!invoiceApplications.length) {
      await conn.commit();
      return { invoiceId: null, created: false, skipped: true, reason: "no_invoiceable_usage" };
    }

    const minimumFeeTotal = Number((invoiceApplications.length * config.minimumMonthlyFeeInr).toFixed(2));

    const [invoiceResult] = await conn.execute(
      `INSERT INTO TenantInvoices
        (tenant_id, invoice_number, billing_year, billing_month, invoice_status, currency, subtotal_amount_inr,
         minimum_fee_amount_inr, total_amount_inr, amount_paid_inr, outstanding_amount_inr, generated_at, due_at,
         pricing_snapshot_json)
       VALUES (?, ?, ?, ?, 'issued', 'INR', 0.00, ?, ?, 0.00, ?, NOW(), ?, ?)`,
      [
        tenantId,
        formatInvoiceNumber(tenantId, billingYear, billingMonth),
        billingYear,
        billingMonth,
        minimumFeeTotal,
        minimumFeeTotal,
        minimumFeeTotal,
        dueDate,
        pricingSnapshot,
      ]
    );

    let subtotal = 0;
    let lineCount = 0;

    for (const { application, usage } of invoiceApplications) {
      if (config.minimumMonthlyFeeInr > 0) {
        subtotal += config.minimumMonthlyFeeInr;
        lineCount += 1;
        await conn.execute(
          `INSERT INTO TenantInvoiceLineItems
            (tenant_invoice_id, tenant_id, app_id, tenant_role_id, line_type, description, quantity, unit_price_inr,
             amount_inr, billing_year, billing_month, pricing_snapshot_json)
           VALUES (?, ?, ?, NULL, 'minimum_fee', ?, 1, ?, ?, ?, ?, ?)`,
          [
            invoiceResult.insertId,
            tenantId,
            application.app_id,
            `Minimum monthly platform fee for application ${application.name || application.app_id}`,
            config.minimumMonthlyFeeInr,
            config.minimumMonthlyFeeInr,
            billingYear,
            billingMonth,
            pricingSnapshot,
          ]
        );
      }

      const tiers = buildTierBreakdown(usage.activeUserCount, config.mauTiers);
      for (const tier of tiers) {
        subtotal += tier.amountInr;
        lineCount += 1;
        await conn.execute(
          `INSERT INTO TenantInvoiceLineItems
            (tenant_invoice_id, tenant_id, app_id, tenant_role_id, line_type, description, quantity, unit_price_inr,
             amount_inr, tier_start, tier_end, billing_year, billing_month, pricing_snapshot_json)
           VALUES (?, ?, ?, NULL, 'mau_tier', ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            invoiceResult.insertId,
            tenantId,
            application.app_id,
            `MAU tier ${tier.tier} for application ${application.name || application.app_id}`,
            tier.quantity,
            tier.unitPriceInr,
            tier.amountInr,
            tier.start,
            tier.end,
            billingYear,
            billingMonth,
            pricingSnapshot,
          ]
        );
      }
    }

    const totalAmount = Number(subtotal.toFixed(2));
    await conn.execute(
      `UPDATE TenantInvoices
       SET subtotal_amount_inr = ?,
           minimum_fee_amount_inr = ?,
           total_amount_inr = ?,
           outstanding_amount_inr = ?,
           pricing_snapshot_json = ?
       WHERE tenant_invoice_id = ?`,
      [subtotal, minimumFeeTotal, totalAmount, totalAmount, pricingSnapshot, invoiceResult.insertId]
    );

    await conn.execute(
      `UPDATE TenantBillingProfiles
       SET outstanding_amount_inr = COALESCE(outstanding_amount_inr, 0) + ?
       WHERE tenant_id = ?`,
      [totalAmount, tenantId]
    );

    await conn.commit();

    return {
      invoiceId: invoiceResult.insertId,
      created: true,
      lineCount,
      totalAmount,
      minimumFeeApplicationCount: invoiceApplications.length,
    };
  } catch (error) {
    await conn.rollback();
    if (error?.code === "ER_DUP_ENTRY") {
      const [duplicateRows] = await pool.execute(
        `SELECT tenant_invoice_id
         FROM TenantInvoices
         WHERE tenant_id = ? AND billing_year = ? AND billing_month = ?
         LIMIT 1`,
        [tenantId, billingYear, billingMonth]
      );

      if (duplicateRows.length) {
        return {
          invoiceId: duplicateRows[0].tenant_invoice_id,
          created: false,
          skipped: true,
          reason: "existing_invoice_immutable",
        };
      }
    }
    throw error;
  } finally {
    conn.release();
  }
}

async function generateMonthlyInvoicesForBillingPeriod({ billingYear, billingMonth }) {
  const [tenants] = await pool.execute(`SELECT tenant_id FROM Tenants ORDER BY tenant_id ASC`);
  const results = [];
  let aggregationState = null;

  for (const tenant of tenants) {
    const policy = await getTenantBillingPolicy(tenant.tenant_id);
    if (!policy.paymentRequired) {
      results.push({ tenantId: tenant.tenant_id, created: false, skipped: true, reason: "billing_not_required" });
      continue;
    }

    if (!aggregationState) {
      aggregationState = await ensureUsageAggregatedForBillingPeriod({ billingYear, billingMonth });
    }

    const result = await generateTenantInvoiceForMonth({
      tenantId: tenant.tenant_id,
      billingYear,
      billingMonth,
      skipUsageAggregation: true,
    });
    results.push({ tenantId: tenant.tenant_id, aggregationState, ...result });
  }

  return results;
}

async function syncTenantBillingState(tenantId) {
  const conn = await pool.getConnection();

  try {
    await conn.beginTransaction();

    const profile = await ensureTenantBillingProfile(tenantId, conn);
    const policy = await getTenantBillingPolicy(tenantId, conn);
    const outstandingAmount = await getTenantOutstandingInvoiceAmount(tenantId, conn);

    await conn.execute(
      `UPDATE TenantBillingProfiles
       SET outstanding_amount_inr = ?
       WHERE tenant_id = ?`,
      [outstandingAmount, tenantId]
    );

    if (outstandingAmount <= 0) {
      await conn.execute(
        `UPDATE TenantBillingProfiles
         SET billing_status = 'active',
             service_stopped_at = NULL,
             service_stop_reason = 'none'
         WHERE tenant_id = ?`,
        [tenantId]
      );

      await conn.execute(
        `UPDATE Applications
         SET service_status = 'active',
             service_stopped_at = NULL,
             service_stop_reason = 'none'
         WHERE tenant_id = ?
           AND service_status = 'stopped'
           AND service_stop_reason = 'overdue_invoice'`,
        [tenantId]
      );

      await conn.execute(
        `UPDATE Tenants
         SET service_status = 'active',
             service_stopped_at = NULL,
             service_stop_reason = 'none'
         WHERE tenant_id = ?
           AND service_status = 'stopped'
           AND service_stop_reason = 'billing'`,
        [tenantId]
      );
    }

    const [stoppedRows] = await conn.execute(
      `SELECT COUNT(*) AS stopped_count
       FROM Applications
       WHERE tenant_id = ?
         AND service_status = 'stopped'
         AND service_stop_reason = 'overdue_invoice'`,
      [tenantId]
    );

    const [updatedProfileRows] = await conn.execute(
      `SELECT *
       FROM TenantBillingProfiles
       WHERE tenant_id = ?
       LIMIT 1`,
      [tenantId]
    );

    await conn.commit();
    return {
      ...profile,
      ...(updatedProfileRows[0] || {}),
      outstanding_amount_inr: outstandingAmount,
      outstandingAmountInr: outstandingAmount,
      paymentRequired: policy.paymentRequired,
      noCardRequired: policy.noCardRequired,
      billingNotRequired: policy.billingNotRequired,
      billingSettingsAvailable: policy.billingSettingsAvailable,
      stoppedForMissingPayment: Number(stoppedRows[0]?.stopped_count || 0),
    };
  } catch (error) {
    await conn.rollback();
    throw error;
  } finally {
    conn.release();
  }
}

async function stopTenantServiceForOverdueInvoices({ tenantId, reason = "overdue_invoice" }) {
  const stoppedAt = new Date();
  const conn = await pool.getConnection();
  let previousTenant;
  let appsToStop;
  try {
    await conn.beginTransaction();
    const [[profile]] = await conn.execute(
      "SELECT billing_status, service_stop_reason FROM TenantBillingProfiles WHERE tenant_id = ? FOR UPDATE",
      [tenantId]
    );
    [[previousTenant]] = await conn.execute(
      "SELECT service_status, service_stop_reason FROM Tenants WHERE tenant_id = ? FOR UPDATE",
      [tenantId]
    );
    const [[overdue]] = await conn.execute(
      `SELECT tenant_invoice_id FROM TenantInvoices
       WHERE tenant_id = ? AND invoice_number NOT LIKE ? AND invoice_status IN ('issued','overdue')
         AND outstanding_amount_inr > 0 AND due_at < NOW()
       LIMIT 1 FOR UPDATE`,
      [tenantId, TEST_AUTOPAY_INVOICE_PREFIX + "%"]
    );
    const alreadyStopped = previousTenant?.service_status === "stopped";
    const separatelySuspended = profile?.billing_status === "suspended" && profile.service_stop_reason !== reason;
    if (!previousTenant || alreadyStopped || separatelySuspended || !overdue) {
      await conn.commit();
      return { stoppedAt: null, reason, stoppedApplications: 0 };
    }

    [appsToStop] = await conn.execute(
      `SELECT app_id, name, service_status, service_stop_reason FROM Applications
       WHERE tenant_id = ? AND status = 'active' AND service_status <> 'stopped' FOR UPDATE`,
      [tenantId]
    );
    await conn.execute(
      `UPDATE TenantBillingProfiles SET billing_status = 'suspended', service_stopped_at = ?, service_stop_reason = ?
       WHERE tenant_id = ?`,
      [stoppedAt, reason, tenantId]
    );
    await conn.execute(
      `UPDATE Tenants SET service_status = 'stopped', service_stopped_at = ?, service_stop_reason = 'billing'
       WHERE tenant_id = ?`,
      [stoppedAt, tenantId]
    );
    await conn.execute(
      `UPDATE Applications SET service_status = 'stopped', service_stopped_at = ?, service_stop_reason = ?
       WHERE tenant_id = ? AND status = 'active' AND service_status <> 'stopped'`,
      [stoppedAt, reason, tenantId]
    );
    await conn.commit();
  } catch (error) {
    await conn.rollback();
    throw error;
  } finally {
    conn.release();
  }

  await revokeAllForTenant({
    tenantId,
    reasonCode: "billing_stop",
    reasonDetail: reason,
    meta: { stoppedAt: stoppedAt.toISOString() },
  });

  await emitRevocationEvent({
    tenantId,
    eventType: "tenant_service_stopped",
    reasonCode: "billing_stop",
    reasonDetail: reason,
    meta: {
      previousServiceStatus: previousTenant.service_status,
      previousServiceStopReason: previousTenant.service_stop_reason,
    },
    occurredAt: stoppedAt,
  });

  await emitRevocationEvent({
    tenantId,
    eventType: "billing_service_stopped",
    reasonCode: "billing_stop",
    reasonDetail: reason,
    occurredAt: stoppedAt,
  });

  for (const app of appsToStop) {
    await revokeAllForApplication(app.app_id, {
      reasonCode: "billing_stop",
      reasonDetail: reason,
      meta: { stoppedAt: stoppedAt.toISOString(), appName: app.name },
    });

    await emitRevocationEvent({
      tenantId,
      appId: app.app_id,
      eventType: "app_service_stopped",
      reasonCode: "billing_stop",
      reasonDetail: reason,
      meta: {
        appName: app.name,
        previousServiceStatus: app.service_status,
        previousServiceStopReason: app.service_stop_reason,
      },
      occurredAt: stoppedAt,
    });
  }

  return { stoppedAt, reason, stoppedApplications: appsToStop.length };
}

async function restoreTenantService(tenantId) {
  let state;
  try {
    state = await syncTenantBillingState(tenantId);
  } catch (error) {
    recordOperationalEvent("service_stop_restore_failure", {
      tenantId,
      source: "restore_tenant_service",
      reason: error?.code || error?.message || "restore_failed",
    });
    throw error;
  }

  const outstandingAmount = Number(state.outstandingAmountInr || state.outstanding_amount_inr || 0);

  return {
    restored: outstandingAmount <= 0 && Number(state.stoppedForMissingPayment || 0) === 0,
    ...state,
  };
}

async function runBillingMaintenance() {
  const config = getBillingConfig();
  const { year, month } = getIndiaYearMonth();
  const today = Number(
    new Intl.DateTimeFormat("en-IN", { timeZone: config.billingTimezone, day: "2-digit" }).format(new Date())
  );

  const results = {
    invoicesGenerated: 0,
    invoicesReviewed: 0,
    servicesStopped: 0,
    graceStatesUpdated: 0,
  };

  const [billingProfiles] = await pool.execute(`SELECT tenant_id, billing_status FROM TenantBillingProfiles`);

  for (const profile of billingProfiles) {
    const state = await syncTenantBillingState(profile.tenant_id);
    results.graceStatesUpdated += 1;
    results.servicesStopped += Number(state.stoppedForMissingPayment || 0);
  }

  if (today === config.invoiceGenerationDay) {
    const billingPeriod = getPreviousIndiaBillingPeriod();
    const generated = await generateMonthlyInvoicesForBillingPeriod({
      billingYear: billingPeriod.year,
      billingMonth: billingPeriod.month,
    });
    results.invoicesGenerated = generated.filter((entry) => entry.created).length;
  }

  const [overdueInvoices] = await pool.execute(
    `SELECT tenant_id
     FROM TenantInvoices
     WHERE invoice_status IN ('issued','overdue')
       AND invoice_number NOT LIKE ?
       AND outstanding_amount_inr > 0
       AND due_at < NOW()
     GROUP BY tenant_id`,
    [TEST_AUTOPAY_INVOICE_PREFIX + "%"]
  );

  for (const row of overdueInvoices) {
    const policy = await getTenantBillingPolicy(row.tenant_id);
    if (!policy.paymentRequired) {
      continue;
    }

    results.invoicesReviewed += 1;
    await pool.execute(
      `UPDATE TenantInvoices
       SET invoice_status = 'overdue'
       WHERE tenant_id = ?
         AND invoice_number NOT LIKE ?
         AND invoice_status IN ('issued','overdue')
         AND outstanding_amount_inr > 0
         AND due_at < NOW()`,
      [row.tenant_id, TEST_AUTOPAY_INVOICE_PREFIX + "%"]
    );
    if (config.suspendOnOverdue) {
      const stopped = await stopTenantServiceForOverdueInvoices({ tenantId: row.tenant_id, reason: "overdue_invoice" });
      results.servicesStopped += Number(Boolean(stopped.stoppedAt));
    }
  }

  return {
    ...results,
    billingYear: year,
    billingMonth: month,
    billingTimezone: config.billingTimezone,
  };
}

module.exports = {
  buildTierBreakdown,
  createPricingSnapshot,
  ensureUsageAggregatedForBillingPeriod,
  ensureTenantBillingProfile,
  ensureApplicationPaymentReady,
  generateMonthlyInvoicesForBillingPeriod,
  generateTenantInvoiceForMonth,
  getApplicationPaymentState,
  getBillingConfig,
  getInvoiceDueDateForBillingPeriod,
  getPreviousIndiaBillingPeriod,
  getTenantInvoice,
  getTenantBillingPolicy,
  getTenantOutstandingInvoiceAmount,
  listTenantInvoices,
  normalizeIndiaDate,
  restoreTenantService,
  runBillingMaintenance,
  stopTenantServiceForOverdueInvoices,
  syncTenantBillingState,
};
