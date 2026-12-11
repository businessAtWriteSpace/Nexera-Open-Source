const assert = require("node:assert/strict");
const test = require("node:test");
const { createRazorpayAutopay, getAutopayMerchantFingerprint, isAutopayConfigured } = require("../utils/razorpayAutopay");

const now = 1_800_000_000_000;
const seconds = now / 1000;
const customer = { name: "Test Tenant", email: "tenant@example.test", contact: "9999900000" };
const reference = "autopay-mandate-test";
const ids = { link: "inv_test1", registration: "order_testreg", order: "order_testdebit", customer: "cust_test1", token: "token_test1", payment: "pay_test1" };
const registration = {
  id: ids.link,
  type: "link",
  currency: "INR",
  amount: 100,
  receipt: reference,
  status: "issued",
  short_url: "https://rzp.io/i/test1",
  customer_id: ids.customer,
  customer_details: customer,
  order_id: ids.registration,
};
const token = {
  id: ids.token,
  customer_id: ids.customer,
  method: "upi",
  recurring: true,
  recurring_details: { status: "confirmed" },
};
const registrationPayment = {
  id: ids.payment,
  order_id: ids.registration,
  customer_id: ids.customer,
  token_id: ids.token,
  method: "upi",
  currency: "INR",
  amount: 100,
  status: "failed",
  error_reason: "upi_dummy_payment",
};

function adapter(client, { enabled = true, clock = () => now } = {}) {
  return createRazorpayAutopay({ client: () => client, enabled: () => enabled, now: clock });
}

test("requires an opted-in production environment and live Razorpay credentials for new operations", (t) => {
  const original = {
    NODE_ENV: process.env.NODE_ENV,
    DB_NAME: process.env.DB_NAME,
    DB_TEST_NAME: process.env.DB_TEST_NAME,
    DB_ENV: process.env.DB_ENV,
    NEXERA_LOCAL_DEV: process.env.NEXERA_LOCAL_DEV,
    RAZORPAY_KEY_ID: process.env.RAZORPAY_KEY_ID,
    RAZORPAY_KEY_SECRET: process.env.RAZORPAY_KEY_SECRET,
    NEXERA_BILLING_AUTOPAY_ENABLED: process.env.NEXERA_BILLING_AUTOPAY_ENABLED,
  };
  t.after(() => {
    for (const [key, value] of Object.entries(original)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  process.env.NODE_ENV = "production";
  process.env.DB_NAME = "fixture_production";
  process.env.DB_TEST_NAME = "fixture_test";
  process.env.DB_ENV = "production";
  process.env.NEXERA_LOCAL_DEV = "false";
  process.env.RAZORPAY_KEY_ID = "rzp_test_fake";
  process.env.RAZORPAY_KEY_SECRET = "fake";
  process.env.NEXERA_BILLING_AUTOPAY_ENABLED = "true";
  assert.equal(isAutopayConfigured(), false);
  process.env.RAZORPAY_KEY_ID = "rzp_live_fake";
  assert.equal(isAutopayConfigured(), true);
  const fingerprint = getAutopayMerchantFingerprint();
  assert.match(fingerprint, /^[a-f0-9]{64}$/);
  process.env.NEXERA_BILLING_AUTOPAY_ENABLED = "false";
  assert.equal(isAutopayConfigured(), false);
  assert.equal(getAutopayMerchantFingerprint(), fingerprint);

  process.env.NEXERA_BILLING_AUTOPAY_ENABLED = "true";
  process.env.DB_NAME = process.env.DB_TEST_NAME;
  assert.equal(isAutopayConfigured(), false);
  assert.equal(getAutopayMerchantFingerprint(), null);
  process.env.DB_NAME = "fixture_production";
  process.env.NEXERA_LOCAL_DEV = "true";
  assert.equal(isAutopayConfigured(), false);
  assert.equal(getAutopayMerchantFingerprint(), null);
});

test("creates a bounded UPI authorization instead of a plan or invoice debit", async () => {
  const service = adapter({
    subscriptions: {
      async createRegistrationLink(payload) {
        assert.equal(payload.amount, 100);
        assert.equal(payload.type, "link");
        assert.equal(payload.customer.contact, customer.contact);
        assert.equal(payload.receipt, reference);
        assert.equal(payload.subscription_registration.method, "upi");
        assert.equal(payload.subscription_registration.max_amount, 81_000);
        assert.equal(payload.subscription_registration.frequency, "as_presented");
        assert.ok(payload.subscription_registration.expire_at > payload.expire_by);
        return registration;
      },
    },
  });
  assert.deepEqual(await service.createMandate({
    reference,
    customer: { ...customer, contact: `+91 ${customer.contact}` },
    maxAmountPaise: 81_000,
  }), { linkId: ids.link, authorizationUrl: registration.short_url });
  await assert.rejects(service.createMandate({ reference, customer, maxAmountPaise: 1_500_001 }), {
    definitive: true,
    code: "AUTOPAY_AMOUNT_INVALID",
  });
});

test("binds confirmed UPI tokens to the server-owned registration including dummy authorization payments", async () => {
  const service = adapter({
    invoices: { async fetch() { return registration; } },
    orders: { async fetchPayments() { return { items: [registrationPayment] }; } },
    customers: { async fetchToken() { return { ...token, max_amount: 62_000 }; } },
  });
  assert.deepEqual(await service.inspectMandate({
    linkId: ids.link,
    reference,
    maxAmountPaise: 81_000,
  }), {
    status: "active",
    customerId: ids.customer,
    tokenId: ids.token,
    maxAmountPaise: 62_000,
    customer: { email: customer.email, contact: customer.contact },
  });
  await assert.rejects(service.inspectMandate({ linkId: ids.link, reference: "wrong", maxAmountPaise: 81_000 }), {
    code: "AUTOPAY_PROVIDER_RESPONSE_INVALID",
  });
  await assert.rejects(service.inspectMandate({
    linkId: ids.link,
    tokenId: "token_wrong",
    maxAmountPaise: 81_000,
  }), { code: "AUTOPAY_PROVIDER_RESPONSE_INVALID" });
});

test("revokes an authorized UPI token asynchronously even with enrollment disabled", async () => {
  const service = adapter({
    invoices: { async fetch() { return registration; } },
    orders: { async fetchPayments() { return { items: [registrationPayment] }; } },
    customers: { async fetchToken() { return token; } },
    api: {
      async put({ url, data }) {
        assert.equal(url, `/customers/${ids.customer}/tokens/${ids.token}/cancel`);
        assert.deepEqual(data, {});
        return { status: "cancellation_initiated" };
      },
    },
  }, { enabled: false });
  assert.deepEqual(await service.cancelRegistration({ linkId: ids.link, reference }), { status: "revoking" });
  await assert.rejects(service.createMandate({ reference, customer, maxAmountPaise: 81_000 }), {
    code: "AUTOPAY_PROVIDER_REQUIRED",
  });
});

test("uses a decoupled order and waits for verified pre-debit notice delivery", async () => {
  let timestamp = now;
  const order = {
    id: ids.order,
    amount: 45_600,
    currency: "INR",
    receipt: reference,
    created_at: seconds,
    notification: { id: "notification_test1", status: "pending", token_id: ids.token, payment_after: seconds + 140_000 },
  };
  const service = adapter({
    orders: {
      async create(payload) {
        assert.deepEqual(payload.notification, { token_id: ids.token, payment_after: seconds + 140_000 });
        assert.equal(payload.payment_capture, true);
        return order;
      },
      async fetch() { return order; },
    },
  }, { clock: () => timestamp });
  const amountPaise = order.amount;
  assert.deepEqual(await service.createDebitOrder({
    reference,
    amountPaise,
    tokenId: ids.token,
    paymentAfter: seconds + 140_000,
  }), { orderId: ids.order });
  assert.deepEqual(await service.inspectDebitNotice({ orderId: ids.order, tokenId: ids.token, amountPaise }), {
    status: "pending",
    paymentAfter: null,
  });
  timestamp += 60_000 * 1000;
  order.notification.status = "delivered";
  order.notification.delivered_at = timestamp / 1000;
  assert.deepEqual(await service.inspectDebitNotice({ orderId: ids.order, tokenId: ids.token, amountPaise }), {
    status: "delivered",
    deliveredAt: seconds + 60_000,
    paymentAfter: seconds + 60_000 + 86_400,
  });
  order.notification.delivered_at = null;
  await assert.rejects(service.inspectDebitNotice({ orderId: ids.order, tokenId: ids.token, amountPaise }), {
    code: "AUTOPAY_PROVIDER_RESPONSE_INVALID",
  });
});

test("distinguishes a provider input rejection from uncertain debit submission", async () => {
  const input = { orderId: ids.order, amountPaise: 45_600, customerId: ids.customer, tokenId: ids.token, customer };
  let rejection;
  const service = adapter({
    payments: {
      async createRecurringPayment(payload) {
        assert.equal(payload.method, "upi");
        assert.equal(payload.token, ids.token);
        assert.equal(payload.order_id, ids.order);
        if (rejection) throw rejection;
        return { razorpay_payment_id: ids.payment, razorpay_order_id: ids.order };
      },
    },
  });
  assert.deepEqual(await service.submitDebit(input), { paymentId: ids.payment });
  rejection = new Error("timeout");
  await assert.rejects(service.submitDebit(input), { definitive: false });
  rejection = {
    statusCode: 400,
    error: { code: "BAD_REQUEST_ERROR", source: "business", step: "payment_initiation", reason: "input_validation_failed" },
  };
  await assert.rejects(service.submitDebit(input), { definitive: true });
});

test("settles only exact verified capture and distinguishes pending, failed and unsubmitted attempts", async () => {
  const amountPaise = 45_600;
  let items = [];
  const payment = { id: ids.payment, order_id: ids.order, currency: "INR", amount: amountPaise };
  const service = adapter({ orders: { async fetchPayments() { return { items }; } } }, { enabled: false });
  const input = { orderId: ids.order, amountPaise };
  assert.deepEqual(await service.inspectDebit(input), { status: "unsubmitted", paymentId: null });
  items = [{ ...payment, status: "authorized", captured: false }];
  assert.deepEqual(await service.inspectDebit(input), { status: "pending", paymentId: ids.payment });
  items = [{ ...payment, status: "failed", captured: false }];
  assert.deepEqual(await service.inspectDebit(input), { status: "failed", paymentId: ids.payment });
  items = [{ ...payment, status: "captured", captured: true }];
  assert.deepEqual(await service.inspectDebit(input), { status: "captured", paymentId: ids.payment });
  await assert.rejects(service.inspectDebit({ ...input, amountPaise: amountPaise + 100 }), {
    code: "AUTOPAY_PROVIDER_RESPONSE_INVALID",
  });
});
