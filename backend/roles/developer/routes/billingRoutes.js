const express = require("express");
const { body, param } = require("express-validator");
const validate = require("../../../middleware/validate");
const pool = require("../../../config/db");
const { recordAuditLog } = require("../../../services/authService");
const { getIndiaYearMonth } = require("../../../services/usageEventService");
const { getRazorpayConfig } = require("../../../utils/razorpayClient");
const { disableAutopay, enableAutopay, getAutopay } = require("../../../services/billingAutopayService");
const { createManualInvoiceOrder, verifyManualInvoicePayment } = require("../../../services/invoicePaymentService");
const {
  buildTierBreakdown,
  ensureTenantBillingProfile,
  getApplicationPaymentState,
  getBillingConfig,
  getTenantBillingPolicy,
  getTenantInvoice,
  listTenantInvoices,
  restoreTenantService,
} = require("../../../services/billingService");
const { AUTH_USAGE_EVENT_TYPES } = require("../../../services/usageAggregationService");

const router = express.Router({ mergeParams: true });

async function getOwnedApplication(appId, tenantId) {
  if (!appId) {
    return null;
  }

  const [rows] = await pool.execute(
    `SELECT app_id, tenant_id, name, status, setup_status
     FROM Applications
     WHERE app_id = ? AND tenant_id = ?
     LIMIT 1`,
    [appId, tenantId]
  );

  return rows[0] || null;
}

function resolveRouteAppId(req) {
  return req.params.targetAppId || req.params.appId || null;
}

async function requireOwnedApplication(req, res) {
  const appId = resolveRouteAppId(req);
  if (!appId) {
    return null;
  }

  const app = await getOwnedApplication(appId, req.auth.tenantId);
  if (!app) {
    res.status(404).json({ error: "Application not found." });
    return false;
  }

  return app;
}

async function getBillingOverview(tenantId) {
  const profile = await ensureTenantBillingProfile(tenantId);
  const policy = await getTenantBillingPolicy(tenantId);
  const invoices = await listTenantInvoices(tenantId);
  const [applications] = await pool.execute(
    `SELECT app_id, name, status, setup_status, service_status, service_stop_reason, service_stopped_at
     FROM Applications
     WHERE tenant_id = ?
     ORDER BY created_at DESC, app_id DESC`,
    [tenantId]
  );

  return {
    profile,
    policy,
    applications,
    invoices,
    pricing: getBillingConfig(),
  };
}

async function getLatestUsagePeriod(tenantId) {
  const [rows] = await pool.execute(
    `SELECT billing_year, billing_month
     FROM RoleMonthlyUsage
     WHERE tenant_id = ?
     ORDER BY billing_year DESC, billing_month DESC
     LIMIT 1`,
    [tenantId]
  );

  if (rows[0]) {
    return {
      billingYear: Number(rows[0].billing_year),
      billingMonth: Number(rows[0].billing_month),
    };
  }

  const current = getIndiaYearMonth();
  return {
    billingYear: current.year,
    billingMonth: current.month,
  };
}

async function getBillingUsage(tenantId, billingYear, billingMonth) {
  const [roleRows] = await pool.execute(
    `SELECT rmu.app_id, a.name AS app_name, rmu.tenant_role_id, tr.role_name, tr.role_code,
            rmu.billing_year, rmu.billing_month, rmu.active_user_count, rmu.first_event_at, rmu.last_event_at
     FROM RoleMonthlyUsage rmu
     INNER JOIN Applications a ON a.app_id = rmu.app_id
     LEFT JOIN TenantRoles tr ON tr.tenant_role_id = rmu.tenant_role_id
     WHERE rmu.tenant_id = ? AND rmu.billing_year = ? AND rmu.billing_month = ?
     ORDER BY a.name ASC, tr.role_name ASC, rmu.tenant_role_id ASC`,
    [tenantId, billingYear, billingMonth]
  );

  const [endpointRows] = await pool.execute(
    `SELECT euc.app_id, a.name AS app_name, euc.tenant_role_id, tr.role_name, euc.endpoint_key,
            euc.call_count, euc.success_count, euc.failure_count
     FROM EndpointUsageCounters euc
     INNER JOIN Applications a ON a.app_id = euc.app_id
     LEFT JOIN TenantRoles tr ON tr.tenant_role_id = euc.tenant_role_id
     WHERE euc.tenant_id = ? AND euc.billing_year = ? AND euc.billing_month = ?
     ORDER BY euc.call_count DESC, a.name ASC, euc.endpoint_key ASC`,
    [tenantId, billingYear, billingMonth]
  );

  return {
    billingYear,
    billingMonth,
    roleUsage: roleRows,
    endpointUsage: endpointRows,
  };
}

function getRecentBillingPeriods(count = 3) {
  const current = getIndiaYearMonth();
  const periods = [];

  for (let index = 0; index < count; index += 1) {
    const date = new Date(Date.UTC(current.year, current.month - 1 - index, 1));
    const period = getIndiaYearMonth(date);
    periods.push({
      billingYear: period.year,
      billingMonth: period.month,
    });
  }

  return periods;
}

function getInvoiceableApplicationState(application) {
  return (
    application?.status === "active" &&
    application?.setup_status === "active" &&
    application?.service_status === "active"
  );
}

function getApplicationBillingEstimate(application, activeUserCount, config, policy) {
  const tierBreakdown = buildTierBreakdown(activeUserCount, config.mauTiers);
  const mauChargesInr = tierBreakdown.reduce((total, item) => total + Number(item.amountInr || 0), 0);
  const invoiceable = getInvoiceableApplicationState(application);
  const billingExempt = policy?.billingSettingsAvailable === false;
  const minimumFeeInr = invoiceable && !billingExempt && (activeUserCount > 0 || config.minimumMonthlyFeeInr > 0)
    ? config.minimumMonthlyFeeInr
    : 0;
  const amountInr = invoiceable && !billingExempt
    ? Number((minimumFeeInr + mauChargesInr).toFixed(2))
    : 0;

  return {
    amountInr,
    minimumFeeInr,
    mauChargesInr: invoiceable && !billingExempt ? Number(mauChargesInr.toFixed(2)) : 0,
    tierBreakdown: invoiceable && !billingExempt ? tierBreakdown : [],
    invoiceable,
    billingExempt,
  };
}

async function getRealtimeApplicationMauTotal({ tenantId, appId, billingYear, billingMonth }) {
  const authEventTypes = Array.from(AUTH_USAGE_EVENT_TYPES);
  const authEventPlaceholders = authEventTypes.map(() => "?").join(", ");

  const [rows] = await pool.execute(
    `SELECT COUNT(*) AS active_user_count
     FROM (
       SELECT tenant_role_id, tenant_user_id
       FROM RoleMonthlyActiveUsers
       WHERE tenant_id = ?
         AND app_id = ?
         AND billing_year = ?
         AND billing_month = ?
       UNION
       SELECT tenant_role_id, tenant_user_id
       FROM UsageEvents
       WHERE tenant_id = ?
         AND app_id = ?
         AND billing_year = ?
         AND billing_month = ?
         AND processed_at IS NULL
         AND created_via_test_credentials = 0
         AND tenant_role_id IS NOT NULL
         AND tenant_user_id IS NOT NULL
         AND event_type IN (${authEventPlaceholders})
     ) current_active_users`,
    [tenantId, appId, billingYear, billingMonth, tenantId, appId, billingYear, billingMonth, ...authEventTypes]
  );

  return Number(rows[0]?.active_user_count || 0);
}

async function getApplicationApiUsage(tenantId, appId) {
  const [applicationRows] = await pool.execute(
    `SELECT app_id, tenant_id, name, status, setup_status, service_status, service_stop_reason, service_stopped_at
     FROM Applications
     WHERE tenant_id = ? AND app_id = ?
     LIMIT 1`,
    [tenantId, appId]
  );

  const application = applicationRows[0] || null;
  if (!application) {
    return null;
  }

  const config = getBillingConfig();
  const policy = await getTenantBillingPolicy(tenantId);
  const currentPeriod = getIndiaYearMonth();
  const currentMauTotal = await getRealtimeApplicationMauTotal({
    tenantId,
    appId,
    billingYear: currentPeriod.year,
    billingMonth: currentPeriod.month,
  });
  const currentBilling = getApplicationBillingEstimate(application, currentMauTotal, config, policy);
  const periods = getRecentBillingPeriods(3);
  const summary = [];

  for (const period of periods) {
    const [usageRows] = await pool.execute(
      `SELECT COALESCE(SUM(active_user_count), 0) AS active_user_count
       FROM RoleMonthlyUsage
       WHERE tenant_id = ?
         AND app_id = ?
         AND billing_year = ?
         AND billing_month = ?`,
      [tenantId, appId, period.billingYear, period.billingMonth]
    );

    const [invoiceRows] = await pool.execute(
      `SELECT COALESCE(SUM(li.amount_inr), 0) AS invoice_amount_inr,
              MAX(i.tenant_invoice_id) AS tenant_invoice_id,
              MAX(i.invoice_number) AS invoice_number,
              MAX(i.invoice_status) AS invoice_status,
              MAX(i.due_at) AS due_at,
              MAX(i.outstanding_amount_inr) AS outstanding_amount_inr
       FROM TenantInvoices i
       INNER JOIN TenantInvoiceLineItems li ON li.tenant_invoice_id = i.tenant_invoice_id
       WHERE i.tenant_id = ?
         AND li.app_id = ?
         AND i.billing_year = ?
         AND i.billing_month = ?`,
      [tenantId, appId, period.billingYear, period.billingMonth]
    );

    summary.push({
      billingYear: period.billingYear,
      billingMonth: period.billingMonth,
      appId,
      appName: application.name,
      mauTotal: Number(usageRows[0]?.active_user_count || 0),
      invoiceAmountInr: Number(invoiceRows[0]?.invoice_amount_inr || 0),
      tenantInvoiceId: invoiceRows[0]?.tenant_invoice_id || null,
      invoiceNumber: invoiceRows[0]?.invoice_number || null,
      invoiceStatus: invoiceRows[0]?.invoice_status || null,
      dueAt: invoiceRows[0]?.due_at || null,
      outstandingAmountInr: Number(invoiceRows[0]?.outstanding_amount_inr || 0),
    });
  }

  return {
    application: {
      appId: application.app_id,
      name: application.name,
      status: application.status,
      setupStatus: application.setup_status,
      serviceStatus: application.service_status,
      serviceStopReason: application.service_stop_reason,
      serviceStoppedAt: application.service_stopped_at,
    },
    overview: {
      billingTimezone: config.billingTimezone,
      minimumMonthlyFeeInr: config.minimumMonthlyFeeInr,
      billingStatus: application.service_status,
      currentBillingYear: currentPeriod.year,
      currentBillingMonth: currentPeriod.month,
      currentMauTotal,
      currentBillingAmountInr: currentBilling.amountInr,
      currentMinimumFeeInr: currentBilling.minimumFeeInr,
      currentMauChargesInr: currentBilling.mauChargesInr,
      currentTierBreakdown: currentBilling.tierBreakdown,
      currentApplicationInvoiceable: currentBilling.invoiceable,
      billingExempt: currentBilling.billingExempt,
      realtimeIncludesUnprocessedEvents: true,
    },
    periods: summary,
  };
}

router.get("/", async (req, res, next) => {
  try {
    const app = await requireOwnedApplication(req, res);
    if (app === false) {
      return;
    }

    res.json(await getBillingOverview(req.auth.tenantId));
  } catch (error) {
    next(error);
  }
});

router.get("/usage", async (req, res, next) => {
  try {
    const app = await requireOwnedApplication(req, res);
    if (app === false) {
      return;
    }

    const billingYear = req.query.billingYear ? Number(req.query.billingYear) : null;
    const billingMonth = req.query.billingMonth ? Number(req.query.billingMonth) : null;
    const period =
      Number.isInteger(billingYear) && Number.isInteger(billingMonth)
        ? { billingYear, billingMonth }
        : await getLatestUsagePeriod(req.auth.tenantId);

    res.json(await getBillingUsage(req.auth.tenantId, period.billingYear, period.billingMonth));
  } catch (error) {
    next(error);
  }
});

router.get("/applications/:targetAppId/api-usage", async (req, res, next) => {
  try {
    const app = await requireOwnedApplication(req, res);
    if (app === false || !app) {
      return res.status(400).json({ error: "Application id is required." });
    }

    const payload = await getApplicationApiUsage(req.auth.tenantId, app.app_id);
    if (!payload) {
      return res.status(404).json({ error: "Application not found." });
    }

    res.json(payload);
  } catch (error) {
    next(error);
  }
});

router.get("/summary", async (req, res, next) => {
  try {
    res.json(await getBillingOverview(req.auth.tenantId));
  } catch (error) {
    next(error);
  }
});

router.get("/applications/:targetAppId/payment-state", async (req, res, next) => {
  try {
    const app = await requireOwnedApplication(req, res);
    if (app === false || !app) {
      return res.status(400).json({ error: "Application id is required." });
    }

    res.json(await getApplicationPaymentState({ tenantId: req.auth.tenantId, appId: app.app_id }));
  } catch (error) {
    next(error);
  }
});

router.get("/invoices", async (req, res, next) => {
  try {
    const app = await requireOwnedApplication(req, res);
    if (app === false) {
      return;
    }

    res.json({ invoices: await listTenantInvoices(req.auth.tenantId) });
  } catch (error) {
    next(error);
  }
});

router.get(
  "/invoices/:tenantInvoiceId",
  validate([
    param("tenantInvoiceId").isInt({ min: 1 }).withMessage("Invoice id is required."),
  ]),
  async (req, res, next) => {
    try {
      const app = await requireOwnedApplication(req, res);
      if (app === false) {
        return;
      }

      const invoice = await getTenantInvoice(req.auth.tenantId, req.params.tenantInvoiceId);
      if (!invoice) {
        return res.status(404).json({ error: "Invoice not found." });
      }

      res.json(invoice);
    } catch (error) {
      next(error);
    }
  }
);

function tenantAutopayRoute(operation) {
  return async (req, res, next) => {
    if (req.params.appId || String(req.auth.tenantId) !== String(req.auth.userId)) {
      return res.status(403).json({ error: "AutoPay is managed by the tenant owner." });
    }
    try {
      const autopay = await operation(req);
      res.set("Cache-Control", "no-store").json({ autopay });
    } catch (error) {
      next(error);
    }
  };
}

router.get("/autopay", tenantAutopayRoute((req) => getAutopay(req.auth.tenantId)));
router.post(
  "/autopay",
  validate([
    body("maxAmountInr").isFloat({ min: 1, max: 15000 }).withMessage("Enter a valid AutoPay limit."),
    body("contact").isString().isLength({ min: 10, max: 32 }).withMessage("Enter a valid Indian mobile number."),
  ]),
  tenantAutopayRoute((req) => enableAutopay({
    tenantId: req.auth.tenantId,
    maxAmountInr: req.body.maxAmountInr,
    contact: req.body.contact,
  }))
);
router.delete("/autopay", tenantAutopayRoute((req) => disableAutopay(req.auth.tenantId)));

router.post(
  "/invoices/:tenantInvoiceId/payment/order",
  validate([param("tenantInvoiceId").isInt({ min: 1 }).withMessage("Invoice id is required.")]),
  async (req, res, next) => {
    try {
      if (await requireOwnedApplication(req, res) === false) return;
      const { tenantId, userId } = req.auth;
      const { tenantInvoiceId } = req.params;
      const { order, invoice, paid } = await createManualInvoiceOrder({ tenantId, invoiceId: tenantInvoiceId });
      if (paid) return res.json({ paid: true });

      await recordAuditLog({
        tenantId,
        appId: resolveRouteAppId(req),
        actorRole: "developer",
        actorId: userId,
        eventType: "developer.billing_invoice_payment_order_created",
        meta: { tenantInvoiceId, invoiceNumber: invoice.invoice_number, razorpayOrderId: order.id, amountInr: Number(order.amount) / 100 },
        ipAddress: req.ip,
        userAgent: req.get("user-agent"),
      });

      return res.status(201).json({
        key: getRazorpayConfig().key_id,
        orderId: order.id,
        amount: order.amount,
        currency: order.currency,
        invoice: {
          tenantInvoiceId: invoice.tenant_invoice_id,
          invoiceNumber: invoice.invoice_number,
          outstandingAmountInr: Number(order.amount) / 100,
        },
        checkout: {
          name: "Nexera",
          description: `Payment for ${invoice.invoice_number || "invoice"}`,
          prefill: { name: req.auth.name || "", email: req.auth.email || "" },
          theme: { color: "#1ea672" },
        },
      });
    } catch (error) {
      next(error);
    }
  }
);

router.post(
  "/invoices/:tenantInvoiceId/payment/verify",
  validate([
    param("tenantInvoiceId").isInt({ min: 1 }).withMessage("Invoice id is required."),
    body("razorpayOrderId").isString().trim().isLength({ min: 3, max: 190 }),
    body("razorpayPaymentId").isString().trim().isLength({ min: 3, max: 190 }),
    body("razorpaySignature").isString().trim().isHexadecimal().isLength({ min: 64, max: 64 }),
  ]),
  async (req, res, next) => {
    try {
      if (await requireOwnedApplication(req, res) === false) return;
      const { tenantId, userId } = req.auth;
      const { tenantInvoiceId } = req.params;
      const { razorpayOrderId, razorpayPaymentId, razorpaySignature } = req.body;
      const serviceState = await verifyManualInvoicePayment({
        tenantId, invoiceId: tenantInvoiceId, razorpayOrderId, razorpayPaymentId, razorpaySignature,
      });
      const invoice = await getTenantInvoice(tenantId, tenantInvoiceId);
      await recordAuditLog({
        tenantId,
        appId: resolveRouteAppId(req),
        actorRole: "developer",
        actorId: userId,
        eventType: "developer.billing_invoice_payment_verified",
        meta: { tenantInvoiceId, invoiceNumber: invoice?.invoice.invoice_number, razorpayOrderId, razorpayPaymentId },
        ipAddress: req.ip,
        userAgent: req.get("user-agent"),
      });
      res.json({ message: "Invoice payment verified.", paid: true, serviceState, invoice });
    } catch (error) {
      next(error);
    }
  }
);

router.post("/restore", async (req, res, next) => {
  try {
    const app = await requireOwnedApplication(req, res);
    if (app === false) {
      return;
    }

    const result = await restoreTenantService(req.auth.tenantId);
    res.json(result);
  } catch (error) {
    next(error);
  }
});

module.exports = router;
