const test = require("node:test");
const assert = require("node:assert/strict");
const pool = require("../config/db");
const mailer = require("../nodemailer");
const provider = require("../utils/razorpayAutopay");
const mandates = require("../services/billingAutopayService");
const invoicePayments = require("../services/invoicePaymentService");
const operational = require("../services/operationsService");

const workerPath = require.resolve("../services/billingAutopayWorker");
const merchant = "merchant-fixture";
const orderId = "order_autopay";
const paymentId = "pay_autopay";
const startingEpoch = Date.parse("2026-12-10T12:00:02Z") / 1000;
const paymentAfter = startingEpoch + 37 * 60 * 60;
const mandate = {
  mandate_reference: "mock-mandate",
  registration_id: "inv_autopay",
  merchant_fingerprint: merchant,
  status: "active",
  max_amount_paise: 5000,
  customer_id: "cust_autopay",
  token_id: "token_autopay",
  activated_at: new Date("2026-12-10T12:00:00Z"),
};

function setup(t, { dueAt = startingEpoch + 7 * 24 * 60 * 60 } = {}) {
  const invoice = {
    tenant_id: 71,
    tenant_invoice_id: 13,
    invoice_number: "INV-ordinary",
    invoice_status: "issued",
    currency: "INR",
    outstanding_amount_inr: "10.00",
    autopay_status: "not_attempted",
    generated_at: new Date("2026-12-10T12:00:01Z"),
    due_at_epoch: dueAt,
  };
  let clock = startingEpoch;
  let noticeStatus = "pending";
  const providerOperations = [];
  const failures = [];
  t.mock.method(Date, "now", () => clock * 1000);
  t.mock.method(mandates, "canStartAutopay", () => true);
  t.mock.method(mandates, "hasCollectionAccount", () => true);
  t.mock.method(mandates, "getMandate", async () => mandate);
  t.mock.method(operational, "recordOperationalEvent", (event, details) => failures.push({ event, details }));
  t.mock.method(mailer, "sendMail", async () => assert.fail("No invoice was selected for fallback email"));
  t.mock.method(provider, "getAutopayMerchantFingerprint", () => merchant);
  t.mock.method(provider, "inspectMandate", async () => ({
    status: "active", maxAmountPaise: 5000, tokenId: mandate.token_id, customerId: mandate.customer_id,
    customer: { email: "tenant@example.test", contact: "9999900000" },
  }));
  t.mock.method(provider, "createDebitOrder", async (args) => {
    assert.deepEqual(args, { reference: "nx-auto-13", amountPaise: 1000, tokenId: mandate.token_id, paymentAfter });
    providerOperations.push("order");
    return { orderId };
  });
  t.mock.method(provider, "inspectDebitNotice", async (args) => {
    assert.deepEqual(args, { orderId, tokenId: mandate.token_id, amountPaise: 1000 });
    return { status: noticeStatus, paymentAfter };
  });
  t.mock.method(provider, "submitDebit", async (args) => {
    assert.equal(invoice.autopay_status, "submitting");
    assert.equal(args.orderId, orderId);
    providerOperations.push("debit");
    return { paymentId };
  });
  t.mock.method(provider, "inspectDebit", async (args) => {
    assert.deepEqual(args, { orderId, paymentId, amountPaise: 1000 });
    providerOperations.push("capture");
    return { status: "captured", paymentId };
  });
  t.mock.method(invoicePayments, "settleAutopayInvoice", async (args) => {
    assert.deepEqual(args, { tenantId: invoice.tenant_id, invoiceId: invoice.tenant_invoice_id, orderId, paymentId });
    invoice.autopay_status = "paid";
    providerOperations.push("settle");
  });
  t.mock.method(invoicePayments, "withLockedInvoice", async (tenantId, invoiceId, operation) => {
    assert.equal(tenantId, invoice.tenant_id);
    assert.equal(invoiceId, invoice.tenant_invoice_id);
    return operation({
      async execute(sql, parameters) {
        if (sql.includes("FROM Tenants")) return [[{ status: "active", account_status: "active", service_status: "active" }]];
        if (sql.includes("autopay_status = 'notice_pending'")) {
          Object.assign(invoice, {
            autopay_status: "notice_pending", autopay_order_id: parameters[0], autopay_amount_paise: parameters[1],
            autopay_mandate_reference: parameters[2],
          });
        } else if (sql.includes("autopay_status = 'submitting'")) {
          invoice.autopay_status = "submitting";
        } else if (sql.includes("SET autopay_status = ?")) {
          invoice.autopay_status = parameters[0];
          invoice.payment_error = parameters[2];
        }
        return [{ affectedRows: 1 }];
      },
    }, invoice);
  });
  t.mock.method(pool, "execute", async (sql, parameters) => {
    if (sql.includes("AS submitted_at_epoch")) {
      assert.match(sql, /invoice_number NOT LIKE \?/);
      assert.deepEqual(parameters, ["TEST-AUTOPAY-%", merchant]);
      return [invoice.autopay_status === "processing" ? [invoice] : []];
    }
    if (sql.includes("LEFT JOIN TenantAutopayMandates")) {
      assert.match(sql, /i\.invoice_number NOT LIKE \?/);
      assert.deepEqual(parameters, ["TEST-AUTOPAY-%", merchant, 1, merchant]);
      return [["not_attempted", "notice_pending"].includes(invoice.autopay_status) ? [invoice] : []];
    }
    if (sql.includes("FROM TenantAutopayMandates")) {
      assert.deepEqual(parameters, [merchant]);
      return [[]];
    }
    if (sql.includes("autopay_fallback_notified_at IS NULL")) {
      assert.match(sql, /invoice_number NOT LIKE \?/);
      assert.deepEqual(parameters, ["TEST-AUTOPAY-%", merchant]);
      return [[]];
    }
    if (sql.includes("autopay_status = 'processing'")) {
      invoice.autopay_status = "processing";
      invoice.autopay_payment_id = parameters[0];
      return [{ affectedRows: 1 }];
    }
    if (sql.includes("SET autopay_last_checked_at")) return [{ affectedRows: 1 }];
    assert.fail("Unexpected AutoPay worker query");
  });

  delete require.cache[workerPath];
  t.after(() => { delete require.cache[workerPath]; });
  return {
    ...require(workerPath), invoice, providerOperations, failures,
    setClock(value) { clock = value; },
    setNoticeStatus(value) { noticeStatus = value; },
  };
}

test("UPI AutoPay waits for delivered notice and the eligible debit time, then reconciles capture", async (t) => {
  const { runAutopayWorker, invoice, providerOperations, failures, setClock, setNoticeStatus } = setup(t);
  await runAutopayWorker();
  assert.equal(invoice.autopay_status, "notice_pending");

  await runAutopayWorker();
  assert.equal(invoice.autopay_status, "notice_pending");
  setNoticeStatus("delivered");
  setClock(paymentAfter - 1);
  await runAutopayWorker();
  assert.deepEqual(providerOperations, ["order"]);

  setClock(paymentAfter);
  await runAutopayWorker();
  assert.equal(invoice.autopay_status, "processing");
  await runAutopayWorker();
  assert.equal(invoice.autopay_status, "paid");
  assert.deepEqual(providerOperations, ["order", "debit", "capture", "settle"]);
  assert.deepEqual(failures, []);
});

test("UPI AutoPay routes a failed pre-debit notice to manual payment", async (t) => {
  const { runAutopayWorker, invoice, providerOperations, failures, setNoticeStatus } = setup(t);
  await runAutopayWorker();
  setNoticeStatus("failed");
  await runAutopayWorker();

  assert.equal(invoice.autopay_status, "skipped");
  assert.match(invoice.payment_error, /Pay Now/);
  assert.deepEqual(providerOperations, ["order"]);
  assert.deepEqual(failures, []);
});

test("UPI AutoPay keeps the manual payment window before the invoice cutoff", async (t) => {
  const { runAutopayWorker, invoice, providerOperations, failures } = setup(t, { dueAt: paymentAfter + 48 * 60 * 60 });
  await runAutopayWorker();

  assert.equal(invoice.autopay_status, "skipped");
  assert.match(invoice.payment_error, /AutoPay could not complete in time/);
  assert.deepEqual(providerOperations, []);
  assert.deepEqual(failures, []);
});
