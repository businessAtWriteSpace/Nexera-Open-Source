const crypto = require("node:crypto");
const pool = require("../config/db");
const { createRazorpayClient, getRazorpayConfig } = require("../utils/razorpayClient");
const { getAutopayMerchantFingerprint } = require("../utils/razorpayAutopay");
const { isAutopayTestInvoice } = require("../utils/billingAutopayEnvironment");
const { restoreTenantService } = require("./billingService");

const DEBIT_IN_FLIGHT = new Set(["submitting", "processing"]);

function paymentError(message, code, status = 409) {
  return Object.assign(new Error(message), { code, status });
}

function amountPaise(invoice) {
  return Math.round(Number(invoice.outstanding_amount_inr) * 100);
}

async function withLockedInvoice(tenantId, invoiceId, operation) {
  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();
    const [[invoice]] = await conn.execute(
      `SELECT *, UNIX_TIMESTAMP(due_at) AS due_at_epoch
       FROM TenantInvoices WHERE tenant_id = ? AND tenant_invoice_id = ? FOR UPDATE`,
      [tenantId, invoiceId]
    );
    if (!invoice) throw paymentError("Invoice not found.", "INVOICE_NOT_FOUND", 404);
    if (isAutopayTestInvoice(invoice)) {
      throw paymentError("This retired invoice cannot be paid.", "INVOICE_RETIRED", 403);
    }
    const result = await operation(conn, invoice);
    await conn.commit();
    return result;
  } catch (error) {
    await conn.rollback();
    throw error;
  } finally {
    conn.release();
  }
}

function verifyCheckoutSignature({ razorpayOrderId, razorpayPaymentId, razorpaySignature }) {
  const config = getRazorpayConfig();
  if (!config || !/^[0-9a-f]{64}$/i.test(razorpaySignature)) return false;
  const expected = crypto.createHmac("sha256", config.key_secret)
    .update(`${razorpayOrderId}|${razorpayPaymentId}`)
    .digest();
  return crypto.timingSafeEqual(expected, Buffer.from(razorpaySignature, "hex"));
}

function requireRazorpay() {
  const client = createRazorpayClient();
  if (!client) throw paymentError("Razorpay keys are not configured.", "RAZORPAY_UNAVAILABLE", 503);
  client.api.rq.defaults.timeout = 10_000;
  return client;
}

function requireOutstandingInvoice(invoice) {
  const amount = amountPaise(invoice);
  if (!Number.isSafeInteger(amount) || amount <= 0 ||
      !["issued", "overdue", "collection_failed"].includes(invoice.invoice_status)) {
    throw paymentError("This invoice has no payable outstanding amount.", "INVOICE_NOT_PAYABLE", 400);
  }
  return amount;
}

function isMatchingPayment(payment, orderId, amount, currency) {
  return payment && payment.order_id === orderId && Number(payment.amount) === amount &&
    payment.currency === currency && typeof payment.id === "string" && payment.id.startsWith("pay_");
}

function isCapturedPayment(payment) {
  return payment.status === "captured" && payment.captured === true && Number(payment.amount_refunded || 0) === 0;
}

async function fetchMatchingPayment(client, paymentId, orderId, amount, currency) {
  const payment = await client.payments.fetch(paymentId);
  if (!isMatchingPayment(payment, orderId, amount, currency) || payment.id !== paymentId) {
    throw paymentError("Razorpay payment does not match this invoice.", "INVOICE_PAYMENT_MISMATCH", 400);
  }
  return payment;
}

async function captureAuthorizedPayment(client, payment, orderId, amount, currency) {
  if (payment.status !== "authorized" || payment.captured === true || Number(payment.amount_refunded || 0) !== 0) {
    return payment;
  }
  try {
    await client.payments.capture(payment.id, amount, currency);
  } catch {
    // An automatic capture can win the race. Only accept a fresh read of the exact payment.
  }
  return fetchMatchingPayment(client, payment.id, orderId, amount, currency);
}

async function checkCapture({ conn, invoice, orderId, paymentId, signature = null, source }) {
  const isAutopay = source === "autopay";
  if (invoice.invoice_status === "paid" && invoice.razorpay_payment_id === paymentId) return;
  const amount = requireOutstandingInvoice(invoice);
  const orderMatches = isAutopay
    ? (DEBIT_IN_FLIGHT.has(invoice.autopay_status) || invoice.autopay_status === "failed") &&
      (!invoice.razorpay_order_id || invoice.razorpay_order_id === orderId) && invoice.autopay_order_id === orderId &&
      Number(invoice.autopay_amount_paise) === amount
    : !DEBIT_IN_FLIGHT.has(invoice.autopay_status) && invoice.razorpay_order_id === orderId;
  if (!orderMatches) {
    throw paymentError("Payment order does not match this invoice.", "INVOICE_ORDER_MISMATCH", 400);
  }
  const [update] = await conn.execute(
    `UPDATE TenantInvoices
     SET invoice_status = 'paid', amount_paid_inr = amount_paid_inr + outstanding_amount_inr,
         outstanding_amount_inr = 0.00, paid_at = NOW(), razorpay_order_id = ?,
         razorpay_payment_id = ?, razorpay_signature = ?, payment_error = NULL
     WHERE tenant_invoice_id = ? AND tenant_id = ?`,
    [orderId, paymentId, signature, invoice.tenant_invoice_id, invoice.tenant_id]
  );
  if (update.affectedRows !== 1) throw paymentError("Invoice could not be settled.", "INVOICE_SETTLEMENT_FAILED");
  if (isAutopay) {
    await conn.execute(
      "UPDATE TenantInvoices SET autopay_status = 'paid', autopay_payment_id = ? WHERE tenant_invoice_id = ?",
      [paymentId, invoice.tenant_invoice_id]
    );
  }
}

async function saveManualOrder(conn, invoice, orderId) {
  await conn.execute(
    `UPDATE TenantInvoices SET razorpay_order_id = ?, payment_attempted_at = NOW(), payment_error = NULL
     WHERE tenant_invoice_id = ? AND tenant_id = ?`,
    [orderId, invoice.tenant_invoice_id, invoice.tenant_id]
  );
  if (invoice.autopay_status === "notice_pending") {
    await conn.execute(
      "UPDATE TenantInvoices SET autopay_status = 'skipped' WHERE tenant_invoice_id = ?",
      [invoice.tenant_invoice_id]
    );
  }
}

async function createManualInvoiceOrder({ tenantId, invoiceId }) {
  const client = requireRazorpay();
  const result = await withLockedInvoice(tenantId, invoiceId, async (conn, invoice) => {
    if (invoice.invoice_status === "paid") return { paid: true, invoice };
    if (DEBIT_IN_FLIGHT.has(invoice.autopay_status)) {
      throw paymentError("AutoPay is processing this invoice. Check its status before paying again.", "AUTOPAY_PROCESSING");
    }
    const amount = requireOutstandingInvoice(invoice);
    const currency = invoice.currency || "INR";
    // Razorpay allows only one capture per order. Reuse the failed debit's
    // order so a late bank authorization cannot collect a second payment.
    const retryingAutopay = invoice.autopay_status === "failed" && Boolean(invoice.autopay_order_id);
    if (retryingAutopay && (invoice.autopay_merchant_fingerprint !== getAutopayMerchantFingerprint() ||
        Number(invoice.autopay_amount_paise) !== amount ||
        (invoice.razorpay_order_id && invoice.razorpay_order_id !== invoice.autopay_order_id))) {
      throw paymentError("An earlier AutoPay needs reconciliation. Contact support before paying again.", "AUTOPAY_RECONCILIATION_REQUIRED");
    }
    const orderId = invoice.razorpay_order_id || (retryingAutopay ? invoice.autopay_order_id : null);
    if (orderId) {
      const [order, payments] = await Promise.all([
        client.orders.fetch(orderId),
        client.orders.fetchPayments(orderId),
      ]);
      if (order.id !== orderId || Number(order.amount) !== amount || order.currency !== currency ||
          !Array.isArray(payments?.items)) {
        throw paymentError("Unable to verify the invoice payment order.", "INVOICE_ORDER_MISMATCH", 502);
      }
      const matched = payments.items.filter((payment) => isMatchingPayment(payment, orderId, amount, currency));
      let captured = matched.find(isCapturedPayment);
      const authorized = !captured && order.status !== "paid" && matched.find((payment) => payment.status === "authorized");
      if (authorized) captured = await captureAuthorizedPayment(client, authorized, orderId, amount, currency);
      if (captured && isCapturedPayment(captured)) {
        await checkCapture({ conn, invoice, orderId, paymentId: captured.id, source: retryingAutopay ? "autopay" : "manual" });
        return { paid: true, invoice };
      }
      if (order.status === "paid" || matched.some((payment) => payment.status !== "failed")) {
        throw paymentError("Razorpay is still processing this invoice payment. Check again shortly.", "PAYMENT_PROCESSING");
      }
      if (!invoice.razorpay_order_id) await saveManualOrder(conn, invoice, orderId);
      return { order, invoice };
    }

    const order = await client.orders.create({
      amount,
      currency,
      receipt: (invoice.invoice_number || `invoice_${invoice.tenant_invoice_id}`).slice(0, 40),
      notes: { tenant_invoice_id: String(invoice.tenant_invoice_id), purpose: "nexera_manual_invoice_payment" },
    });
    if (!order?.id || Number(order.amount) !== amount || order.currency !== currency) {
      throw paymentError("Unable to create payment order. Please retry.", "RAZORPAY_ORDER_CREATE_FAILED", 502);
    }
    await saveManualOrder(conn, invoice, order.id);
    return { order, invoice };
  });
  if (result.paid) await restoreTenantService(tenantId);
  return result;
}

async function verifyManualInvoicePayment({ tenantId, invoiceId, razorpayOrderId, razorpayPaymentId, razorpaySignature }) {
  if (!verifyCheckoutSignature({ razorpayOrderId, razorpayPaymentId, razorpaySignature })) {
    throw paymentError("Unable to verify Razorpay payment signature.", "INVALID_PAYMENT_SIGNATURE", 400);
  }
  const client = requireRazorpay();
  await withLockedInvoice(tenantId, invoiceId, async (conn, invoice) => {
    if (invoice.invoice_status === "paid" && invoice.razorpay_order_id === razorpayOrderId &&
        invoice.razorpay_payment_id === razorpayPaymentId) return;
    if (DEBIT_IN_FLIGHT.has(invoice.autopay_status) || invoice.razorpay_order_id !== razorpayOrderId) {
      throw paymentError("Payment order does not match this invoice.", "INVOICE_ORDER_MISMATCH", 400);
    }
    const amount = requireOutstandingInvoice(invoice);
    const currency = invoice.currency || "INR";
    const received = await fetchMatchingPayment(client, razorpayPaymentId, razorpayOrderId, amount, currency);
    const payment = await captureAuthorizedPayment(client, received, razorpayOrderId, amount, currency);
    if (!isCapturedPayment(payment)) {
      throw paymentError("Razorpay has not confirmed this payment yet. Check again shortly.", "PAYMENT_PROCESSING");
    }
    await checkCapture({
      conn, invoice, orderId: razorpayOrderId, paymentId: razorpayPaymentId, signature: razorpaySignature, source: "manual",
    });
  });
  return restoreTenantService(tenantId);
}

async function settleAutopayInvoice({ tenantId, invoiceId, orderId, paymentId }) {
  await withLockedInvoice(tenantId, invoiceId, (conn, invoice) =>
    checkCapture({ conn, invoice, orderId, paymentId, source: "autopay" })
  );
  return restoreTenantService(tenantId);
}

module.exports = {
  amountPaise,
  createManualInvoiceOrder,
  DEBIT_IN_FLIGHT,
  paymentError,
  settleAutopayInvoice,
  verifyManualInvoicePayment,
  withLockedInvoice,
};
