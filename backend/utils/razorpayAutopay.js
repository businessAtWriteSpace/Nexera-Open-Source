const { createHash } = require("node:crypto");
const { getBillingAutopayMode } = require("./billingAutopayEnvironment");
const { createRazorpayClient, getRazorpayConfig } = require("./razorpayClient");

const MIN_AUTOPAY_AMOUNT_PAISE = 100;
const MAX_AUTOPAY_AMOUNT_PAISE = 1_500_000;
const NOTICE_SECONDS = 24 * 60 * 60;
const LINK_VALIDITY_SECONDS = 2 * NOTICE_SECONDS;
const MANDATE_VALIDITY_SECONDS = 365 * NOTICE_SECONDS;
const INACTIVE_MANDATE_STATES = new Set(["cancelled", "rejected", "expired"]);
const CLOSED_LINK_STATES = new Set(["cancelled", "expired", "deleted"]);
const CANCELLING_MANDATE_STATES = new Set(["cancellation_initiated", "cancellation_requested"]);

function liveKeyId() {
  if (getBillingAutopayMode() !== "live") return null;
  const key = getRazorpayConfig()?.key_id;
  return key?.startsWith("rzp_live_") ? key : null;
}

function isAutopayConfigured() {
  return process.env.NEXERA_BILLING_AUTOPAY_ENABLED === "true" && Boolean(liveKeyId());
}

function getAutopayMerchantFingerprint() {
  const key = liveKeyId();
  return key ? createHash("sha256").update(key).digest("hex") : null;
}

function normalizeAutopayContact(value) {
  const contact = String(value ?? "").trim().replace(/[\s()-]/g, "");
  const match = /^(?:\+?91)?([6-9]\d{9})$/.exec(contact);
  return match ? match[1] : null;
}

function providerError(code, message, { definitive = false } = {}) {
  return Object.assign(new Error(message), { code, definitive, status: 502 });
}

function invalidProviderResponse(message = "Razorpay returned an unexpected AutoPay response.") {
  return providerError("AUTOPAY_PROVIDER_RESPONSE_INVALID", message);
}

function assertAmount(amountPaise) {
  if (!Number.isSafeInteger(amountPaise) ||
      amountPaise < MIN_AUTOPAY_AMOUNT_PAISE || amountPaise > MAX_AUTOPAY_AMOUNT_PAISE) {
    throw providerError("AUTOPAY_AMOUNT_INVALID", "The invoice amount falls outside AutoPay limits.", { definitive: true });
  }
}

function validId(value, prefix) {
  return typeof value === "string" && value.startsWith(`${prefix}_`) && /^[a-z]+_[a-z\d]+$/i.test(value);
}

function assertId(value, prefix) {
  if (!validId(value, prefix)) {
    throw providerError("AUTOPAY_INVALID_REFERENCE", "The AutoPay payment reference is invalid.", { definitive: true });
  }
}

function authorizationUrl(value) {
  if (typeof value !== "string") return null;
  let url;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  const host = url.hostname.toLowerCase();
  const allowed = host === "rzp.io" || host.endsWith(".rzp.io") ||
    host === "razorpay.com" || host.endsWith(".razorpay.com");
  return url.protocol === "https:" && allowed && !url.username && !url.password && !url.port
    ? url.href
    : null;
}

function providerRejection(error) {
  const detail = error?.error;
  return error?.statusCode === 400 && detail?.code === "BAD_REQUEST_ERROR" &&
    detail.source === "business" && detail.step === "payment_initiation" &&
    detail.reason === "input_validation_failed";
}

function missingToken(error) {
  return (error?.statusCode === 404 || error?.error?.code === "BAD_REQUEST_ERROR") &&
    /^the (?:id|token(?: id)?) provided does not exist\.?$/i.test(error?.error?.description || "");
}

function createClientWithTimeout() {
  if (!liveKeyId()) return null;
  const client = createRazorpayClient();
  if (client) client.api.rq.defaults.timeout = 10_000;
  return client;
}

async function callProvider(request, { tokenLookup = false } = {}) {
  try {
    return await request();
  } catch (error) {
    if (tokenLookup && missingToken(error)) return null;
    throw providerError("AUTOPAY_PROVIDER_UNAVAILABLE", "Razorpay could not complete the AutoPay request.", {
      definitive: providerRejection(error),
    });
  }
}

function createRazorpayAutopay({
  client: getClient = createClientWithTimeout,
  enabled = isAutopayConfigured,
  now = Date.now,
} = {}) {
  function client({ initiate = false } = {}) {
    const razorpay = !initiate || enabled() ? getClient() : null;
    if (!razorpay) {
      throw providerError("AUTOPAY_PROVIDER_REQUIRED", "Razorpay AutoPay is unavailable.", { definitive: true });
    }
    return razorpay;
  }

  async function createMandate({ reference, customer, maxAmountPaise }) {
    assertAmount(maxAmountPaise);
    const details = { name: customer?.name, email: customer?.email, contact: normalizeAutopayContact(customer?.contact) };
    if (!details.contact || !details.name || !details.email) {
      throw providerError("AUTOPAY_CONTACT_REQUIRED", "Provide a name, email, and valid Indian mobile number for AutoPay.", {
        definitive: true,
      });
    }
    const razorpay = client({ initiate: true });
    const timestamp = Math.floor(now() / 1000);
    const link = await callProvider(() => razorpay.subscriptions.createRegistrationLink({
      customer: details,
      type: "link",
      amount: MIN_AUTOPAY_AMOUNT_PAISE,
      currency: "INR",
      description: "Authorize UPI AutoPay for monthly Nexera invoices",
      subscription_registration: {
        method: "upi",
        max_amount: maxAmountPaise,
        frequency: "as_presented",
        expire_at: timestamp + MANDATE_VALIDITY_SECONDS,
      },
      receipt: reference,
      expire_by: timestamp + LINK_VALIDITY_SECONDS,
      email_notify: false,
      sms_notify: false,
    }));
    const url = authorizationUrl(link?.short_url);
    if (!validId(link?.id, "inv") || !url || link.receipt !== reference ||
        link.type !== "link" || link.currency !== "INR" || link.amount !== MIN_AUTOPAY_AMOUNT_PAISE) {
      throw invalidProviderResponse();
    }
    return { linkId: link.id, authorizationUrl: url };
  }

  async function fetchRegistration(razorpay, linkId, reference) {
    assertId(linkId, "inv");
    const invoice = await callProvider(() => razorpay.invoices.fetch(linkId));
    if (invoice?.id !== linkId || invoice.type !== "link" || invoice.currency !== "INR" ||
        invoice.amount !== MIN_AUTOPAY_AMOUNT_PAISE || (reference && invoice.receipt !== reference)) {
      throw invalidProviderResponse("The registration link does not match the AutoPay authorization.");
    }
    return invoice;
  }

  async function findRegistrationPayment(razorpay, invoice) {
    if (!validId(invoice.order_id, "order") || !validId(invoice.customer_id, "cust")) return null;
    if (invoice.payment_id) {
      assertId(invoice.payment_id, "pay");
      const payment = await callProvider(() => razorpay.payments.fetch(invoice.payment_id));
      if (payment?.id !== invoice.payment_id ||
          payment.order_id !== invoice.order_id || payment.customer_id !== invoice.customer_id || payment.method !== "upi") {
        throw invalidProviderResponse("The registration payment does not match the AutoPay authorization.");
      }
      return payment;
    }

    // A dummy or failed registration payment can still yield a confirmed mandate.
    const payments = await callProvider(() => razorpay.orders.fetchPayments(invoice.order_id));
    if (!Array.isArray(payments?.items) || payments.items.length >= 100) throw invalidProviderResponse();
    const matches = payments.items.filter((payment) =>
      payment.order_id === invoice.order_id && payment.customer_id === invoice.customer_id &&
      payment.method === "upi" && validId(payment.token_id, "token"));
    if (new Set(matches.map((payment) => payment.token_id)).size > 1) {
      throw invalidProviderResponse("Multiple payment tokens match this AutoPay authorization.");
    }
    return matches[0] || null;
  }

  async function fetchToken(razorpay, customerId, tokenId) {
    assertId(customerId, "cust");
    assertId(tokenId, "token");
    const token = await callProvider(() => razorpay.customers.fetchToken(customerId, tokenId), { tokenLookup: true });
    if (token && (token.id !== tokenId || (token.customer_id && token.customer_id !== customerId) ||
        token.method !== "upi")) {
      throw invalidProviderResponse("The payment token does not match this AutoPay authorization.");
    }
    return token;
  }

  async function inspectMandate({ linkId, reference, maxAmountPaise, customerId, tokenId }) {
    const razorpay = client();
    const invoice = await fetchRegistration(razorpay, linkId, reference);
    const payment = await findRegistrationPayment(razorpay, invoice);
    if (!payment || !validId(payment.token_id, "token")) {
      return { status: CLOSED_LINK_STATES.has(invoice.status) ? "inactive" : "pending" };
    }
    if (payment.currency !== "INR" ||
        payment.amount !== MIN_AUTOPAY_AMOUNT_PAISE ||
        (customerId && customerId !== invoice.customer_id) ||
        (tokenId && tokenId !== payment.token_id)) {
      throw invalidProviderResponse("The registration payment does not match this AutoPay authorization.");
    }

    const token = await fetchToken(razorpay, invoice.customer_id, payment.token_id);
    const state = token?.recurring_details?.status;
    const expiresAt = Number(token?.expired_at);
    const expires = expiresAt > 0 && expiresAt * 1000 <= now();
    const binding = { customerId: invoice.customer_id, tokenId: payment.token_id };
    if (!token || expires || INACTIVE_MANDATE_STATES.has(state)) {
      return { status: "inactive", ...binding };
    }
    if (state !== "confirmed" || token.recurring !== true) return { status: "pending", ...binding };

    // The UPI token API may omit the amount. In that case only the amount
    // saved for this server-created registration supplies the limit.
    assertAmount(maxAmountPaise);
    const providerMaximum = Number(token.max_amount ?? token.recurring_details?.max_amount ?? maxAmountPaise);
    if (!Number.isSafeInteger(providerMaximum) || providerMaximum < MIN_AUTOPAY_AMOUNT_PAISE) {
      throw invalidProviderResponse("The AutoPay authorization has an invalid spending cap.");
    }
    const details = invoice.customer_details;
    const email = details?.email || details?.customer_email || payment.email;
    const contact = normalizeAutopayContact(details?.contact) ||
      normalizeAutopayContact(details?.customer_contact) || normalizeAutopayContact(payment.contact);
    if (!email || !contact) throw invalidProviderResponse("Razorpay did not return the authorized customer's contact details.");

    return {
      status: "active",
      ...binding,
      maxAmountPaise: Math.min(maxAmountPaise, providerMaximum),
      customer: { email, contact },
    };
  }

  async function revokeMandate({ customerId, tokenId }) {
    const razorpay = client();
    const token = await fetchToken(razorpay, customerId, tokenId);
    const state = token?.recurring_details?.status;
    if (!token || INACTIVE_MANDATE_STATES.has(state) ||
        (Number(token.expired_at) > 0 && Number(token.expired_at) * 1000 <= now())) {
      return { status: "revoked" };
    }
    if (CANCELLING_MANDATE_STATES.has(state)) return { status: "revoking" };
    const response = await callProvider(() => razorpay.api.put({
      url: `/customers/${customerId}/tokens/${tokenId}/cancel`,
      data: {},
    }));
    if (response?.status === "cancelled") return { status: "revoked" };
    if (CANCELLING_MANDATE_STATES.has(response?.status)) return { status: "revoking" };
    throw invalidProviderResponse();
  }

  async function cancelRegistration({ linkId, reference }) {
    const razorpay = client();
    const invoice = await fetchRegistration(razorpay, linkId, reference);
    const payment = await findRegistrationPayment(razorpay, invoice);
    if (payment?.token_id) {
      return revokeMandate({ customerId: invoice.customer_id, tokenId: payment.token_id });
    }
    if (CLOSED_LINK_STATES.has(invoice.status)) return { status: "revoked" };
    if (invoice.status !== "issued") return { status: "revoking" };

    const result = await callProvider(() => razorpay.invoices.cancel(linkId));
    if (result?.id !== linkId || result.status !== "cancelled") throw invalidProviderResponse();
    const concurrentPayment = await findRegistrationPayment(razorpay, invoice);
    return concurrentPayment?.token_id
      ? revokeMandate({ customerId: invoice.customer_id, tokenId: concurrentPayment.token_id })
      : { status: "revoked" };
  }

  async function createDebitOrder({ reference, amountPaise, tokenId, paymentAfter }) {
    assertAmount(amountPaise);
    assertId(tokenId, "token");
    if (!Number.isSafeInteger(paymentAfter) || paymentAfter < Math.floor(now() / 1000) + NOTICE_SECONDS) {
      throw providerError("AUTOPAY_NOTICE_TIME_INVALID", "The pre-debit notice needs at least 24 hours.", { definitive: true });
    }
    const razorpay = client({ initiate: true });
    const order = await callProvider(() => razorpay.orders.create({
      amount: amountPaise,
      currency: "INR",
      receipt: reference,
      payment_capture: true,
      notification: { token_id: tokenId, payment_after: paymentAfter },
    }));
    if (!validId(order?.id, "order") || order.amount !== amountPaise || order.currency !== "INR" ||
        order.receipt !== reference || order.notification?.token_id !== tokenId ||
        !validId(order.notification?.id, "notification") || Number(order.notification.payment_after) !== paymentAfter) {
      throw invalidProviderResponse();
    }
    return { orderId: order.id };
  }

  async function inspectDebitNotice({ orderId, tokenId, amountPaise }) {
    assertId(orderId, "order");
    assertId(tokenId, "token");
    assertAmount(amountPaise);
    const razorpay = client();
    const order = await callProvider(() => razorpay.orders.fetch(orderId));
    const notice = order?.notification;
    if (order?.id !== orderId || order.amount !== amountPaise || order.currency !== "INR" ||
        notice?.token_id !== tokenId || !validId(notice.id, "notification")) {
      throw invalidProviderResponse("The pre-debit notice does not match this Nexera invoice.");
    }
    if (notice.status === "failed") return { status: "failed", paymentAfter: null };
    if (notice.status !== "delivered") return { status: "pending", paymentAfter: null };
    const deliveredAt = Number(notice.delivered_at);
    const scheduledAt = Number(notice.payment_after);
    const createdAt = Number(order.created_at);
    if (!Number.isSafeInteger(deliveredAt) || !Number.isSafeInteger(scheduledAt) ||
        !Number.isSafeInteger(createdAt) || createdAt <= 0 || scheduledAt < createdAt ||
        deliveredAt < createdAt || deliveredAt > Math.floor(now() / 1000) + 60) {
      throw invalidProviderResponse("The pre-debit notice has invalid delivery timestamps.");
    }
    return { status: "delivered", paymentAfter: Math.max(scheduledAt, deliveredAt + NOTICE_SECONDS), deliveredAt };
  }

  async function submitDebit({ orderId, amountPaise, customerId, tokenId, customer }) {
    assertAmount(amountPaise);
    assertId(orderId, "order");
    assertId(customerId, "cust");
    assertId(tokenId, "token");
    const email = customer?.email;
    const contact = normalizeAutopayContact(customer?.contact);
    if (!contact || !email) {
      throw providerError("AUTOPAY_CONTACT_REQUIRED", "Razorpay requires an email and mobile number for UPI AutoPay.", {
        definitive: true,
      });
    }
    const razorpay = client({ initiate: true });
    const result = await callProvider(() => razorpay.payments.createRecurringPayment({
      order_id: orderId,
      amount: amountPaise,
      currency: "INR",
      customer_id: customerId,
      token: tokenId,
      email,
      contact,
      recurring: true,
      method: "upi",
      description: "Nexera monthly invoice AutoPay",
    }));
    const paymentId = result?.razorpay_payment_id;
    if (!validId(paymentId, "pay") || (result.razorpay_order_id && result.razorpay_order_id !== orderId)) {
      throw invalidProviderResponse();
    }
    return { paymentId };
  }

  async function inspectDebit({ orderId, paymentId, amountPaise }) {
    if (!Number.isSafeInteger(amountPaise) || amountPaise <= 0) throw invalidProviderResponse();
    assertId(orderId, "order");
    if (paymentId) assertId(paymentId, "pay");
    const razorpay = client();
    const results = await callProvider(() => razorpay.orders.fetchPayments(orderId));
    if (!Array.isArray(results?.items) || results.items.length >= 100) throw invalidProviderResponse();
    const payments = results.items.slice();
    if (paymentId && !payments.some((payment) => payment.id === paymentId)) {
      const payment = await callProvider(() => razorpay.payments.fetch(paymentId));
      if (payment?.id !== paymentId) throw invalidProviderResponse();
      payments.push(payment);
    }
    if (payments.length === 0) return { status: "unsubmitted", paymentId: null };
    if (payments.some((payment) => !validId(payment.id, "pay") ||
        payment.order_id !== orderId || payment.amount !== amountPaise || payment.currency !== "INR")) {
      throw invalidProviderResponse("The payment does not match the Nexera invoice amount or order.");
    }

    const captures = payments.filter((payment) => payment.status === "captured" && payment.captured === true);
    if (captures.length > 1) throw invalidProviderResponse("Multiple captures require payment reconciliation.");
    if (captures.length === 1) {
      const capture = captures[0];
      if (Number(capture.amount_refunded || 0) > 0) {
        throw invalidProviderResponse("A refunded payment requires payment reconciliation.");
      }
      return { status: "captured", paymentId: capture.id };
    }
    const pending = payments.find((payment) => payment.status !== "failed");
    if (pending) return { status: "pending", paymentId: pending.id };
    return { status: "failed", paymentId: paymentId || payments[0].id };
  }

  return {
    createMandate, inspectMandate, revokeMandate, cancelRegistration,
    createDebitOrder, inspectDebitNotice, submitDebit, inspectDebit,
  };
}

module.exports = {
  ...createRazorpayAutopay(),
  createRazorpayAutopay,
  getAutopayMerchantFingerprint,
  isAutopayConfigured,
  normalizeAutopayContact,
  MAX_AUTOPAY_AMOUNT_PAISE,
  MIN_AUTOPAY_AMOUNT_PAISE,
};
