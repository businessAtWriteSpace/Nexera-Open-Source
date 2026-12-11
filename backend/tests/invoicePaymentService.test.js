const test = require("node:test");
const assert = require("node:assert/strict");
const { createHmac } = require("node:crypto");
const pool = require("../config/db");
const razorpay = require("../utils/razorpayClient");
const autopay = require("../utils/razorpayAutopay");
const billing = require("../services/billingService");

const servicePath = require.resolve("../services/invoicePaymentService");
const tenantId = 18;
const invoiceId = 33;
const orderId = "order_autopay1";
const paymentId = "pay_autopay1";
const amount = 49_000;
const fingerprint = "mock-merchant";
const payment = { id: paymentId, order_id: orderId, currency: "INR", amount };
const authorized = { ...payment, status: "authorized", captured: false };
const captured = { ...payment, status: "captured", captured: true };

function paymentFixture(t, {
  autopayStatus = "failed", orderStatus = "attempted", payments = [], invoiceNumber,
  manualOrder = false, paymentReads = [], captureError,
} = {}) {
  const invoice = {
    tenant_invoice_id: invoiceId,
    tenant_id: tenantId,
    invoice_number: invoiceNumber,
    invoice_status: "issued",
    currency: "INR",
    outstanding_amount_inr: "490.00",
    razorpay_order_id: manualOrder ? orderId : null,
    autopay_order_id: orderId,
    autopay_amount_paise: amount,
    autopay_status: autopayStatus,
    autopay_merchant_fingerprint: fingerprint,
  };
  const order = { id: orderId, amount, currency: "INR", status: orderStatus };
  const updates = [];
  const providerReads = [];
  const captureCalls = [];
  const timeline = [];
  const key = "unit-test-signature-key";
  t.mock.method(pool, "getConnection", async () => ({
    async beginTransaction() { timeline.push("begin"); },
    async execute(sql, parameters) {
      if (sql.includes("SELECT")) {
        assert.match(sql, /FOR UPDATE/);
        assert.deepEqual(parameters, [tenantId, invoiceId]);
        return [[invoice]];
      }
      updates.push({ sql, parameters });
      return [{ affectedRows: 1 }];
    },
    async commit() { timeline.push("commit"); },
    async rollback() { timeline.push("rollback"); },
    release() { timeline.push("release"); },
  }));
  t.mock.method(autopay, "getAutopayMerchantFingerprint", () => fingerprint);
  t.mock.method(razorpay, "getRazorpayConfig", () => ({ key_secret: key }));
  t.mock.method(billing, "restoreTenantService", async (targetTenantId) => {
    assert.equal(targetTenantId, tenantId);
    timeline.push("restore");
  });
  t.mock.method(razorpay, "createRazorpayClient", () => ({
    api: { rq: { defaults: {} } },
    orders: {
      async fetch(requestedOrderId) {
        assert.equal(requestedOrderId, orderId);
        providerReads.push("order");
        return order;
      },
      async fetchPayments(requestedOrderId) {
        assert.equal(requestedOrderId, orderId);
        providerReads.push("payments");
        return { items: payments };
      },
      async create() { assert.fail("An AutoPay attempt must never create a second order for checkout"); },
    },
    payments: {
      async fetch(requestedPaymentId) {
        assert.equal(requestedPaymentId, paymentId);
        providerReads.push("payment");
        return paymentReads.shift();
      },
      async capture(...args) {
        captureCalls.push(args);
        if (captureError) throw captureError;
        return captured;
      },
    },
  }));
  delete require.cache[servicePath];
  t.after(() => { delete require.cache[servicePath]; });
  const { createManualInvoiceOrder, verifyManualInvoicePayment } = require(servicePath);

  return {
    createCheckout: () => createManualInvoiceOrder({ tenantId, invoiceId }),
    verifyCheckout: () => verifyManualInvoicePayment({
      tenantId, invoiceId, razorpayOrderId: orderId, razorpayPaymentId: paymentId,
      razorpaySignature: createHmac("sha256", key).update(`${orderId}|${paymentId}`).digest("hex"),
    }),
    order,
    providerReads,
    captureCalls,
    timeline,
    updates,
  };
}

test("Pay Now reconciles an authorized manual order when automatic capture wins the race", async (t) => {
  const fixture = paymentFixture(t, {
    autopayStatus: "not_attempted", manualOrder: true, payments: [authorized],
    paymentReads: [captured], captureError: new Error("Already captured"),
  });
  const result = await fixture.createCheckout();

  assert.equal(result.paid, true);
  assert.deepEqual(fixture.captureCalls, [[paymentId, amount, "INR"]]);
  assert.deepEqual(fixture.providerReads, ["order", "payments", "payment"]);
  assert.equal(fixture.updates.length, 1);
  assert.match(fixture.updates[0].sql, /SET invoice_status = 'paid'/);
  assert.deepEqual(fixture.timeline, ["begin", "commit", "release", "restore"]);
});

test("signed manual Checkout captures exactly the authorized invoice payment and verifies a fresh read", async (t) => {
  const fixture = paymentFixture(t, {
    autopayStatus: "not_attempted", manualOrder: true, paymentReads: [authorized, captured],
  });
  await fixture.verifyCheckout();

  assert.deepEqual(fixture.captureCalls, [[paymentId, amount, "INR"]]);
  assert.deepEqual(fixture.providerReads, ["payment", "payment"]);
  assert.equal(fixture.updates.length, 1);
  assert.deepEqual(fixture.timeline, ["begin", "commit", "release", "restore"]);
});

test("signed Checkout does not settle a capture with a mismatched amount on the fresh read", async (t) => {
  const fixture = paymentFixture(t, {
    autopayStatus: "not_attempted", manualOrder: true,
    paymentReads: [authorized, { ...captured, amount: amount - 1 }],
  });
  await assert.rejects(fixture.verifyCheckout(), { code: "INVOICE_PAYMENT_MISMATCH", status: 400 });

  assert.deepEqual(fixture.captureCalls, [[paymentId, amount, "INR"]]);
  assert.deepEqual(fixture.updates, []);
  assert.deepEqual(fixture.timeline, ["begin", "rollback", "release"]);
});

test("Pay Now keeps the existing order pending if fresh verification still returns authorized", async (t) => {
  const fixture = paymentFixture(t, {
    autopayStatus: "not_attempted", manualOrder: true, payments: [authorized], paymentReads: [authorized],
  });
  await assert.rejects(fixture.createCheckout(), { code: "PAYMENT_PROCESSING", status: 409 });

  assert.deepEqual(fixture.captureCalls, [[paymentId, amount, "INR"]]);
  assert.deepEqual(fixture.updates, []);
  assert.deepEqual(fixture.timeline, ["begin", "rollback", "release"]);
});

test("Pay Now refuses a retired Test invoice before reading provider orders", async (t) => {
  const fixture = paymentFixture(t, { invoiceNumber: "TEST-AUTOPAY-fixture" });
  await assert.rejects(fixture.createCheckout(), { code: "INVOICE_RETIRED", status: 403 });

  assert.deepEqual(fixture.providerReads, []);
  assert.deepEqual(fixture.updates, []);
  assert.deepEqual(fixture.timeline, ["begin", "rollback", "release"]);
});

test("Pay Now reuses the existing Razorpay order after a failed automatic debit", async (t) => {
  const fixture = paymentFixture(t, { payments: [{ ...payment, status: "failed", captured: false }] });
  const result = await fixture.createCheckout();

  assert.deepEqual(result.order, fixture.order);
  assert.deepEqual(fixture.providerReads.sort(), ["order", "payments"]);
  assert.equal(fixture.updates.length, 1);
  assert.match(fixture.updates[0].sql, /SET razorpay_order_id = \?/);
  assert.deepEqual(fixture.updates[0].parameters, [orderId, invoiceId, tenantId]);
  assert.deepEqual(fixture.timeline, ["begin", "commit", "release"]);
});

test("Pay Now settles a late verified AutoPay capture before returning another checkout", async (t) => {
  const fixture = paymentFixture(t, {
    orderStatus: "paid",
    payments: [{ ...payment, status: "captured", captured: true, amount_refunded: 0 }],
  });
  const result = await fixture.createCheckout();

  assert.equal(result.paid, true);
  assert.equal(result.order, undefined);
  assert.equal(fixture.updates.length, 2);
  assert.match(fixture.updates[0].sql, /SET invoice_status = 'paid'/);
  assert.deepEqual(fixture.updates[0].parameters, [orderId, paymentId, null, invoiceId, tenantId]);
  assert.match(fixture.updates[1].sql, /SET autopay_status = 'paid'/);
  assert.deepEqual(fixture.updates[1].parameters, [paymentId, invoiceId]);
  assert.deepEqual(fixture.timeline, ["begin", "commit", "release", "restore"]);
});

for (const status of ["submitting", "processing"]) {
  test(`Pay Now is blocked while an automatic debit is ${status}`, async (t) => {
    const fixture = paymentFixture(t, { autopayStatus: status });
    await assert.rejects(fixture.createCheckout(), { code: "AUTOPAY_PROCESSING", status: 409 });

    assert.deepEqual(fixture.providerReads, []);
    assert.deepEqual(fixture.updates, []);
    assert.deepEqual(fixture.timeline, ["begin", "rollback", "release"]);
  });
}
