const express = require("express");
const crypto = require("crypto");
const { body, param } = require("express-validator");
const validate = require("../../../middleware/validate");
const pool = require("../../../config/db");
const { recordAuditLog } = require("../../../services/authService");
const { getIndiaYearMonth } = require("../../../services/usageEventService");
const { createRazorpayClient, getRazorpayConfig } = require("../../../utils/razorpayClient");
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

function verifyOrderPaymentSignature({ razorpayOrderId, razorpayPaymentId, razorpaySignature }) {
  const config = getRazorpayConfig();
  if (!config) {
    return false;
  }

  const generatedSignature = crypto
    .createHmac("sha256", config.key_secret)
    .update(`${razorpayOrderId}|${razorpayPaymentId}`)
    .digest("hex");

  return generatedSignature === razorpaySignature;
}

function getPaymentErrorMessage(error) {
  return String(error?.error?.description || error?.message || "Unable to process invoice payment.").slice(0, 1000);
}

async function recordInvoicePaymentError({ tenantId, tenantInvoiceId, message }) {
  await pool.execute(
    `UPDATE TenantInvoices
     SET payment_attempted_at = NOW(),
         payment_error = ?
     WHERE tenant_id = ? AND tenant_invoice_id = ?`,
    [String(message || "Payment attempt failed.").slice(0, 1000), tenantId, tenantInvoiceId]
  );
}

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

router.post(
  "/invoices/:tenantInvoiceId/payment/order",
  validate([
    param("tenantInvoiceId").isInt({ min: 1 }).withMessage("Invoice id is required."),
  ]),
  async (req, res, next) => {
    try {
      const app = await requireOwnedApplication(req, res);
      if (app === false) {
        return;
      }

      const invoiceResult = await getTenantInvoice(req.auth.tenantId, req.params.tenantInvoiceId);
      const invoice = invoiceResult?.invoice;
      if (!invoice) {
        return res.status(404).json({ error: "Invoice not found." });
      }

      const outstandingAmount = Number(invoice.outstanding_amount_inr || invoice.outstandingAmountInr || 0);
      if (outstandingAmount <= 0) {
        return res.status(400).json({ error: "This invoice has no outstanding amount." });
      }

      const razorpay = createRazorpayClient();
      const config = getRazorpayConfig();
      if (!razorpay || !config) {
        await recordInvoicePaymentError({
          tenantId: req.auth.tenantId,
          tenantInvoiceId: invoice.tenant_invoice_id,
          message: "Razorpay keys are not configured.",
        });
        return res.status(503).json({ error: "Razorpay keys are not configured." });
      }

      const amountPaise = Math.round(outstandingAmount * 100);
      let order;
      try {
        order = await razorpay.orders.create({
          amount: amountPaise,
          currency: invoice.currency || "INR",
          receipt: invoice.invoice_number || `invoice_${invoice.tenant_invoice_id}`,
          notes: {
            tenant_id: String(req.auth.tenantId),
            tenant_invoice_id: String(invoice.tenant_invoice_id),
            invoice_number: invoice.invoice_number || "",
            purpose: "nexera_manual_invoice_payment",
          },
        });
      } catch (error) {
        const paymentError = getPaymentErrorMessage(error);
        await recordInvoicePaymentError({
          tenantId: req.auth.tenantId,
          tenantInvoiceId: invoice.tenant_invoice_id,
          message: paymentError,
        });

        await recordAuditLog({
          tenantId: req.auth.tenantId,
          appId: resolveRouteAppId(req),
          actorRole: "developer",
          actorId: req.auth.userId,
          eventType: "developer.billing_invoice_payment_order_failed",
          meta: {
            tenantInvoiceId: invoice.tenant_invoice_id,
            invoiceNumber: invoice.invoice_number,
            amountInr: outstandingAmount,
            error: paymentError,
          },
          ipAddress: req.ip,
          userAgent: req.get("user-agent"),
        });

        return res.status(502).json({
          error: "Unable to create payment order. Please retry.",
          code: "RAZORPAY_ORDER_CREATE_FAILED",
          detail: paymentError,
        });
      }

      await pool.execute(
        `UPDATE TenantInvoices
         SET razorpay_order_id = ?,
             payment_attempted_at = NOW(),
             payment_error = NULL
         WHERE tenant_id = ? AND tenant_invoice_id = ?`,
        [order.id, req.auth.tenantId, invoice.tenant_invoice_id]
      );

      await recordAuditLog({
        tenantId: req.auth.tenantId,
        appId: resolveRouteAppId(req),
        actorRole: "developer",
        actorId: req.auth.userId,
        eventType: "developer.billing_invoice_payment_order_created",
        meta: {
          tenantInvoiceId: invoice.tenant_invoice_id,
          invoiceNumber: invoice.invoice_number,
          razorpayOrderId: order.id,
          amountInr: outstandingAmount,
        },
        ipAddress: req.ip,
        userAgent: req.get("user-agent"),
      });

      res.status(201).json({
        key: config.key_id,
        orderId: order.id,
        amount: order.amount,
        currency: order.currency,
        invoice: {
          tenantInvoiceId: invoice.tenant_invoice_id,
          invoiceNumber: invoice.invoice_number,
          outstandingAmountInr: outstandingAmount,
        },
        checkout: {
          name: "Nexera",
          description: `Payment for ${invoice.invoice_number || "invoice"}`,
          prefill: {
            name: req.auth.name || "",
            email: req.auth.email || "",
          },
          theme: {
            color: "#1ea672",
          },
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
    body("razorpaySignature").isString().trim().isLength({ min: 10, max: 255 }),
  ]),
  async (req, res, next) => {
    try {
      const app = await requireOwnedApplication(req, res);
      if (app === false) {
        return;
      }

      const invoiceResult = await getTenantInvoice(req.auth.tenantId, req.params.tenantInvoiceId);
      const invoice = invoiceResult?.invoice;
      if (!invoice) {
        return res.status(404).json({ error: "Invoice not found." });
      }

      const outstandingAmount = Number(invoice.outstanding_amount_inr || 0);
      if (outstandingAmount <= 0) {
        return res.status(400).json({ error: "This invoice has no outstanding amount." });
      }

      if (!invoice.razorpay_order_id) {
        await recordInvoicePaymentError({
          tenantId: req.auth.tenantId,
          tenantInvoiceId: invoice.tenant_invoice_id,
          message: "Payment verification attempted before creating an invoice payment order.",
        });
        return res.status(400).json({ error: "Create a payment order before verifying this invoice." });
      }

      if (invoice.razorpay_order_id !== req.body.razorpayOrderId) {
        await recordInvoicePaymentError({
          tenantId: req.auth.tenantId,
          tenantInvoiceId: invoice.tenant_invoice_id,
          message: "Razorpay order does not match this invoice.",
        });
        return res.status(400).json({ error: "Razorpay order does not match this invoice." });
      }

      const signatureValid = verifyOrderPaymentSignature({
        razorpayOrderId: req.body.razorpayOrderId,
        razorpayPaymentId: req.body.razorpayPaymentId,
        razorpaySignature: req.body.razorpaySignature,
      });

      if (!signatureValid) {
        await recordInvoicePaymentError({
          tenantId: req.auth.tenantId,
          tenantInvoiceId: invoice.tenant_invoice_id,
          message: "Unable to verify Razorpay payment signature.",
        });
        return res.status(400).json({ error: "Unable to verify Razorpay payment signature." });
      }

      const paidAmount = Number(invoice.amount_paid_inr || 0) + outstandingAmount;
      await pool.execute(
        `UPDATE TenantInvoices
         SET invoice_status = 'paid',
             amount_paid_inr = ?,
             outstanding_amount_inr = 0.00,
             paid_at = NOW(),
             razorpay_order_id = ?,
             razorpay_payment_id = ?,
             razorpay_signature = ?,
             payment_error = NULL
         WHERE tenant_id = ? AND tenant_invoice_id = ?`,
        [
          paidAmount,
          req.body.razorpayOrderId,
          req.body.razorpayPaymentId,
          req.body.razorpaySignature,
          req.auth.tenantId,
          invoice.tenant_invoice_id,
        ]
      );

      if (outstandingAmount > 0) {
        await pool.execute(
          `UPDATE TenantBillingProfiles
           SET outstanding_amount_inr = GREATEST(0, COALESCE(outstanding_amount_inr, 0) - ?)
           WHERE tenant_id = ?`,
          [outstandingAmount, req.auth.tenantId]
        );
      }

      const serviceState = await restoreTenantService(req.auth.tenantId);

      await recordAuditLog({
        tenantId: req.auth.tenantId,
        appId: resolveRouteAppId(req),
        actorRole: "developer",
        actorId: req.auth.userId,
        eventType: "developer.billing_invoice_payment_verified",
        meta: {
          tenantInvoiceId: invoice.tenant_invoice_id,
          invoiceNumber: invoice.invoice_number,
          razorpayOrderId: req.body.razorpayOrderId,
          razorpayPaymentId: req.body.razorpayPaymentId,
          amountInr: paidAmount,
        },
        ipAddress: req.ip,
        userAgent: req.get("user-agent"),
      });

      res.json({
        message: "Invoice payment verified.",
        paid: true,
        serviceState,
        invoice: await getTenantInvoice(req.auth.tenantId, invoice.tenant_invoice_id),
      });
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
