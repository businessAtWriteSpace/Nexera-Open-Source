const pool = require("../config/db");
const mailer = require("../nodemailer");
const provider = require("../utils/razorpayAutopay");
const { TEST_AUTOPAY_INVOICE_PREFIX } = require("../utils/billingAutopayEnvironment");
const {
  canStartAutopay, eligibleTenant, getAutopay, getMandate, hasCollectionAccount,
} = require("./billingAutopayService");
const { amountPaise, DEBIT_IN_FLIGHT, settleAutopayInvoice, withLockedInvoice } = require("./invoicePaymentService");
const { recordOperationalEvent } = require("./operationsService");

const FOLLOW_UP_SECONDS = 5 * 60;
const UNKNOWN_SUBMISSION_GRACE_SECONDS = 10 * 60;
const NOTICE_SECONDS = 37 * 60 * 60;
const MANUAL_PAYMENT_WINDOW_SECONDS = 48 * 60 * 60;
const testInvoicePattern = `${TEST_AUTOPAY_INVOICE_PREFIX}%`;
let activeWork;
let workerTimer;

function recordFailure(error, tenantId) {
  recordOperationalEvent("billing_failure", {
    source: "autopay", tenantId, reason: error?.code || "autopay_provider_error",
  });
}

function hasTimeToCharge(invoice, paymentAfter) {
  return paymentAfter + MANUAL_PAYMENT_WINDOW_SECONDS < Number(invoice.due_at_epoch);
}

async function setManualFallback(conn, invoice, status, message) {
  await conn.execute(
    `UPDATE TenantInvoices
     SET autopay_status = ?, autopay_merchant_fingerprint = ?, payment_error = ?, autopay_last_checked_at = NOW()
     WHERE tenant_invoice_id = ?`,
    [status, provider.getAutopayMerchantFingerprint(), message, invoice.tenant_invoice_id]
  );
}

async function getEligibleMandate(conn, invoice) {
  const mandate = await getMandate(invoice.tenant_id, conn, true);
  if (mandate?.status !== "active" || mandate.merchant_fingerprint !== provider.getAutopayMerchantFingerprint() ||
      !mandate.activated_at || new Date(mandate.activated_at) >= new Date(invoice.generated_at)) return null;
  const [[tenant]] = await conn.execute(
    "SELECT status, account_status, service_status, unlimited_api_access FROM Tenants WHERE tenant_id = ?",
    [invoice.tenant_id]
  );
  return eligibleTenant(tenant) ? mandate : null;
}

async function prepareDebit(conn, invoice) {
  const now = Math.floor(Date.now() / 1000);
  await conn.execute(
    "UPDATE TenantInvoices SET autopay_last_checked_at = NOW() WHERE tenant_invoice_id = ?",
    [invoice.tenant_invoice_id]
  );
  const mandate = canStartAutopay() ? await getEligibleMandate(conn, invoice) : null;
  if (!mandate || (invoice.autopay_mandate_reference && invoice.autopay_mandate_reference !== mandate.mandate_reference)) {
    if (invoice.autopay_status === "notice_pending") {
      await setManualFallback(conn, invoice, "skipped", "AutoPay is off for this invoice. Use Pay Now to pay manually.");
    }
    return null;
  }
  const amount = amountPaise(invoice);
  if (amount < provider.MIN_AUTOPAY_AMOUNT_PAISE ||
      amount > Math.min(Number(mandate.max_amount_paise), provider.MAX_AUTOPAY_AMOUNT_PAISE)) {
    await setManualFallback(conn, invoice, "skipped", "This invoice is outside your AutoPay limit. Use Pay Now to pay manually.");
    return null;
  }
  const orderId = invoice.autopay_order_id;
  const paymentAfter = orderId ? now : now + NOTICE_SECONDS;
  if (!hasTimeToCharge(invoice, paymentAfter)) {
    await setManualFallback(conn, invoice, "skipped", "AutoPay could not complete in time. Use Pay Now to pay manually.");
    return null;
  }
  if (orderId && Number(invoice.autopay_amount_paise) !== amount) {
    await setManualFallback(conn, invoice, "skipped", "Your invoice amount changed. Use Pay Now to pay manually.");
    return null;
  }

  if (orderId) {
    const notice = await provider.inspectDebitNotice({ orderId, tokenId: mandate.token_id, amountPaise: amount });
    if (notice.status === "failed" ||
        (notice.status === "delivered" && !hasTimeToCharge(invoice, notice.paymentAfter))) {
      await setManualFallback(conn, invoice, "skipped", "The AutoPay notice could not be completed in time. Use Pay Now to pay manually.");
      return null;
    }
    if (notice.status !== "delivered" || now < notice.paymentAfter) return null;
  }

  const confirmed = await provider.inspectMandate({
    linkId: mandate.registration_id,
    reference: mandate.mandate_reference,
    maxAmountPaise: Number(mandate.max_amount_paise),
    customerId: mandate.customer_id,
    tokenId: mandate.token_id,
  });
  if (confirmed.status !== "active" || !confirmed.customer?.email || !confirmed.customer?.contact ||
      confirmed.customerId !== mandate.customer_id || confirmed.tokenId !== mandate.token_id ||
      amount > confirmed.maxAmountPaise) {
    if (confirmed.status === "inactive") {
      await conn.execute("DELETE FROM TenantAutopayMandates WHERE tenant_id = ?", [invoice.tenant_id]);
    }
    await setManualFallback(conn, invoice, "skipped", "Razorpay could not confirm your AutoPay authorization. Use Pay Now to pay manually.");
    return null;
  }
  if (!orderId) {
    let order;
    try {
      order = await provider.createDebitOrder({
        reference: `nx-auto-${invoice.tenant_invoice_id}`,
        amountPaise: amount,
        tokenId: mandate.token_id,
        paymentAfter,
      });
    } catch (error) {
      // Order creation can send a live notice before a timeout. Leave the
      // invoice for manual payment since the order itself cannot debit.
      recordFailure(error, invoice.tenant_id);
      await setManualFallback(conn, invoice, "skipped", "AutoPay could not schedule a debit. Use Pay Now to pay manually.");
      return null;
    }
    await conn.execute(
      `UPDATE TenantInvoices
       SET autopay_status = 'notice_pending', autopay_order_id = ?, autopay_amount_paise = ?,
           autopay_mandate_reference = ?, autopay_merchant_fingerprint = ?
       WHERE tenant_invoice_id = ?`,
      [order.orderId, amount, mandate.mandate_reference, mandate.merchant_fingerprint, invoice.tenant_invoice_id]
    );
    return null;
  }

  // Commit the single submission claim before requesting a debit. A timeout is
  // reconciled against this same order, never retried with another debit.
  await conn.execute(
    `UPDATE TenantInvoices SET autopay_status = 'submitting', payment_attempted_at = NOW(), payment_error = NULL
     WHERE tenant_invoice_id = ?`,
    [invoice.tenant_invoice_id]
  );
  return {
    orderId, amountPaise: amount, customerId: mandate.customer_id, tokenId: mandate.token_id, customer: confirmed.customer,
  };
}

async function initiateDebit({ tenant_id: tenantId, tenant_invoice_id: invoiceId }) {
  let debit;
  try {
    debit = await withLockedInvoice(tenantId, invoiceId, async (conn, invoice) => {
      if (invoice.invoice_status !== "issued" || invoice.currency !== "INR" || invoice.razorpay_order_id ||
          amountPaise(invoice) <= 0 || !["not_attempted", "notice_pending"].includes(invoice.autopay_status)) return null;
      return prepareDebit(conn, invoice);
    });
  } catch (error) {
    await pool.execute("UPDATE TenantInvoices SET autopay_last_checked_at = NOW() WHERE tenant_invoice_id = ?", [invoiceId]);
    throw error;
  }
  if (!debit) return;
  try {
    const result = await provider.submitDebit(debit);
    await pool.execute(
      `UPDATE TenantInvoices SET autopay_status = 'processing', autopay_payment_id = ?
       WHERE tenant_invoice_id = ? AND autopay_order_id = ? AND autopay_status = 'submitting'`,
      [result.paymentId, invoiceId, debit.orderId]
    );
  } catch (error) {
    if (error.definitive === true) {
      await withLockedInvoice(tenantId, invoiceId, async (conn, invoice) => {
        if (invoice.autopay_status === "submitting" && invoice.autopay_order_id === debit.orderId) {
          await setManualFallback(conn, invoice, "failed", "AutoPay failed. Use Pay Now to pay this invoice.");
        }
      });
      return;
    }
    throw error;
  }
}

async function reconcileDebit(invoice) {
  const { tenant_id: tenantId, tenant_invoice_id: invoiceId, autopay_order_id: orderId } = invoice;
  await pool.execute("UPDATE TenantInvoices SET autopay_last_checked_at = NOW() WHERE tenant_invoice_id = ?", [invoiceId]);
  const result = await provider.inspectDebit({
    orderId,
    paymentId: invoice.autopay_payment_id,
    amountPaise: Number(invoice.autopay_amount_paise),
  });
  if (result.status === "captured") {
    await settleAutopayInvoice({ tenantId, invoiceId, orderId, paymentId: result.paymentId });
  } else if (result.status === "failed" ||
      (result.status === "unsubmitted" && !invoice.autopay_payment_id && invoice.submitted_at_epoch &&
        Date.now() / 1000 - Number(invoice.submitted_at_epoch) > UNKNOWN_SUBMISSION_GRACE_SECONDS)) {
    await withLockedInvoice(tenantId, invoiceId, async (conn, current) => {
      if (DEBIT_IN_FLIGHT.has(current.autopay_status) && current.autopay_order_id === orderId) {
        await setManualFallback(conn, current, "failed", "AutoPay failed. Use Pay Now to pay this invoice.");
      }
    });
  }
}

async function notifyManualPayment(tenantId, invoiceId) {
  const notice = await withLockedInvoice(tenantId, invoiceId, async (conn, invoice) => {
    if (!["failed", "skipped"].includes(invoice.autopay_status) || !invoice.payment_error ||
        invoice.autopay_fallback_notified_at || amountPaise(invoice) <= 0 ||
        !["issued", "overdue"].includes(invoice.invoice_status)) return null;
    const [[tenant]] = await conn.execute("SELECT email FROM Tenants WHERE tenant_id = ?", [tenantId]);
    if (!tenant?.email) return null;
    await conn.execute(
      "UPDATE TenantInvoices SET autopay_fallback_notified_at = NOW() WHERE tenant_invoice_id = ?",
      [invoiceId]
    );
    const due = new Date(Number(invoice.due_at_epoch) * 1000);
    const amount = new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR" }).format(amountPaise(invoice) / 100);
    const dueText = Number.isNaN(due.getTime()) ? "" : ` The due date is ${new Intl.DateTimeFormat("en-IN", {
      dateStyle: "medium", timeZone: process.env.BILLING_TIMEZONE || "Asia/Kolkata",
    }).format(due)}.`;
    return {
      from: { name: process.env.EMAIL_FROM_NAME || "WriteSpace Nexera", address: process.env.EMAIL_USER || process.env.SMTP_USER || "no-reply@nexera.local" },
      to: tenant.email,
      subject: `Payment needed for Nexera invoice ${invoice.invoice_number}`,
      text: `Invoice ${invoice.invoice_number} has a balance of ${amount}.${dueText} ${invoice.payment_error}\n\nSign in to Nexera to open Billing and pay the invoice.`,
    };
  });
  if (!notice) return;
  try {
    await mailer.sendMail(notice);
  } catch (error) {
    await pool.execute(
      "UPDATE TenantInvoices SET autopay_fallback_notified_at = NULL WHERE tenant_invoice_id = ?",
      [invoiceId]
    );
    throw error;
  }
}

async function processRows(rows, processRow) {
  for (const row of rows) {
    try {
      await processRow(row);
    } catch (error) {
      recordFailure(error, row.tenant_id);
    }
  }
}

async function reconcileAutopayInvoices() {
  if (!hasCollectionAccount()) return;
  try {
    const [rows] = await pool.execute(
      `SELECT tenant_id, tenant_invoice_id, autopay_order_id, autopay_payment_id, autopay_amount_paise,
              UNIX_TIMESTAMP(payment_attempted_at) AS submitted_at_epoch
       FROM TenantInvoices
       WHERE invoice_number NOT LIKE ? AND autopay_merchant_fingerprint = ? AND outstanding_amount_inr > 0 AND (
         autopay_status IN ('submitting', 'processing') OR
         (autopay_status = 'failed' AND autopay_order_id IS NOT NULL AND payment_attempted_at >= NOW() - INTERVAL 7 DAY)
       )
         AND (autopay_last_checked_at IS NULL OR autopay_last_checked_at <= NOW() - INTERVAL 5 MINUTE)
       ORDER BY autopay_last_checked_at, tenant_invoice_id LIMIT 30`,
      [testInvoicePattern, provider.getAutopayMerchantFingerprint()]
    );
    await processRows(rows, reconcileDebit);
  } catch (error) {
    if (canStartAutopay() || !["ER_BAD_FIELD_ERROR", "ER_NO_SUCH_TABLE"].includes(error.code)) recordFailure(error);
  }
}

async function runAutopayWorker() {
  if (!hasCollectionAccount()) return;
  await reconcileAutopayInvoices();
  const merchant = provider.getAutopayMerchantFingerprint();
  try {
    const [mandates] = await pool.execute(
      `SELECT tenant_id FROM TenantAutopayMandates
       WHERE merchant_fingerprint = ? AND status IN ('pending', 'revoking') AND
             (last_checked_at IS NULL OR last_checked_at <= NOW() - INTERVAL 5 MINUTE)
       ORDER BY last_checked_at, tenant_id LIMIT 15`,
      [merchant]
    );
    await processRows(mandates, async ({ tenant_id: tenantId }) => {
      await pool.execute("UPDATE TenantAutopayMandates SET last_checked_at = NOW() WHERE tenant_id = ?", [tenantId]);
      await getAutopay(tenantId);
    });

    const [invoices] = await pool.execute(
      `SELECT i.tenant_id, i.tenant_invoice_id
       FROM TenantInvoices i
       LEFT JOIN TenantAutopayMandates m ON m.tenant_id = i.tenant_id
       WHERE i.invoice_number NOT LIKE ? AND i.invoice_status = 'issued' AND i.currency = 'INR' AND i.outstanding_amount_inr > 0 AND
             i.razorpay_order_id IS NULL AND
             (i.autopay_last_checked_at IS NULL OR i.autopay_last_checked_at <= NOW() - INTERVAL 5 MINUTE) AND (
               (i.autopay_status = 'notice_pending' AND i.autopay_merchant_fingerprint = ?) OR
               (? = 1 AND i.autopay_status = 'not_attempted' AND i.due_at > NOW() AND
                 m.status = 'active' AND m.merchant_fingerprint = ? AND m.activated_at < i.generated_at)
             )
       ORDER BY i.autopay_last_checked_at, i.due_at, i.tenant_invoice_id LIMIT 30`,
      [testInvoicePattern, merchant, Number(canStartAutopay()), merchant]
    );
    await processRows(invoices, initiateDebit);

    const [fallbacks] = await pool.execute(
      `SELECT tenant_id, tenant_invoice_id FROM TenantInvoices
       WHERE invoice_number NOT LIKE ? AND autopay_merchant_fingerprint = ? AND autopay_status IN ('failed', 'skipped') AND
             payment_error IS NOT NULL AND autopay_fallback_notified_at IS NULL AND
             razorpay_order_id IS NULL AND outstanding_amount_inr > 0 AND invoice_status IN ('issued', 'overdue')
       ORDER BY due_at DESC, tenant_invoice_id LIMIT 30`,
      [testInvoicePattern, merchant]
    );
    await processRows(fallbacks, ({ tenant_id: tenantId, tenant_invoice_id: invoiceId }) => notifyManualPayment(tenantId, invoiceId));
  } catch (error) {
    if (canStartAutopay() || !["ER_BAD_FIELD_ERROR", "ER_NO_SUCH_TABLE"].includes(error.code)) recordFailure(error);
  }
}

function startAutopayWorker() {
  if (workerTimer || !hasCollectionAccount()) return;
  const tick = () => {
    if (!activeWork) {
      activeWork = runAutopayWorker().catch(recordFailure).finally(() => { activeWork = null; });
    }
  };
  workerTimer = setInterval(tick, FOLLOW_UP_SECONDS * 1000);
  workerTimer.unref();
  tick();
}

async function stopAutopayWorker() {
  clearInterval(workerTimer);
  workerTimer = null;
  await activeWork;
}

module.exports = { reconcileAutopayInvoices, runAutopayWorker, startAutopayWorker, stopAutopayWorker };
