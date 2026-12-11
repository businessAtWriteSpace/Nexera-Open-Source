const { randomUUID } = require("node:crypto");
const pool = require("../config/db");
const provider = require("../utils/razorpayAutopay");
const { paymentError } = require("./invoicePaymentService");

function canStartAutopay() {
  return provider.isAutopayConfigured();
}

function hasCollectionAccount() {
  return Boolean(provider.getAutopayMerchantFingerprint());
}

function eligibleTenant(tenant) {
  return tenant?.status === "active" && tenant.account_status === "active" &&
    tenant.service_status === "active" && !Number(tenant.unlimited_api_access);
}

function parseCap(value) {
  const input = String(value ?? "");
  if (!/^\d{1,5}(?:\.\d{1,2})?$/.test(input)) return null;
  const amount = Math.round(Number(input) * 100);
  return amount >= provider.MIN_AUTOPAY_AMOUNT_PAISE && amount <= provider.MAX_AUTOPAY_AMOUNT_PAISE ? amount : null;
}

async function getMandate(tenantId, conn = pool, lock = false) {
  const [[mandate]] = await conn.execute(
    `SELECT * FROM TenantAutopayMandates WHERE tenant_id = ?${lock ? " FOR UPDATE" : ""}`,
    [tenantId]
  );
  return mandate || null;
}

async function withTenant(tenantId, operation) {
  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();
    const [[tenant]] = await conn.execute(
      `SELECT tenant_id, name, owner_name, email, status, account_status, service_status, unlimited_api_access
       FROM Tenants WHERE tenant_id = ? FOR UPDATE`,
      [tenantId]
    );
    if (!tenant) throw paymentError("Tenant not found.", "TENANT_NOT_FOUND", 404);
    const result = await operation(conn, tenant);
    await conn.commit();
    return result;
  } catch (error) {
    await conn.rollback();
    throw error;
  } finally {
    conn.release();
  }
}

function presentMandate(mandate, available) {
  return {
    available,
    status: mandate?.status || "disabled",
    maxAmountInr: mandate ? Number(mandate.max_amount_paise) / 100 : null,
    limitInr: provider.MAX_AUTOPAY_AMOUNT_PAISE / 100,
    authorizationUrl: mandate?.status === "pending" && available ? mandate.authorization_url : null,
  };
}

async function removeMandate(conn, mandate) {
  await conn.execute(
    "DELETE FROM TenantAutopayMandates WHERE tenant_id = ? AND mandate_reference = ?",
    [mandate.tenant_id, mandate.mandate_reference]
  );
}

function currentMerchant(mandate) {
  return mandate.merchant_fingerprint === provider.getAutopayMerchantFingerprint();
}

async function refreshMandate(conn, mandate) {
  if (!mandate || !currentMerchant(mandate)) return mandate;
  const result = await provider.inspectMandate({
    linkId: mandate.registration_id,
    reference: mandate.mandate_reference,
    maxAmountPaise: Number(mandate.max_amount_paise),
    customerId: mandate.customer_id,
    tokenId: mandate.token_id,
  });
  if (result.status === "inactive") {
    await removeMandate(conn, mandate);
    return null;
  }
  if (mandate.status === "revoking") {
    const customerId = result.customerId || mandate.customer_id;
    const tokenId = result.tokenId || mandate.token_id;
    const revoked = customerId && tokenId
      ? await provider.revokeMandate({ customerId, tokenId })
      : await provider.cancelRegistration({ linkId: mandate.registration_id, reference: mandate.mandate_reference });
    if (revoked.status === "revoked") {
      await removeMandate(conn, mandate);
      return null;
    }
    return mandate;
  }
  if (result.status === "active" && mandate.status === "pending") {
    await conn.execute(
      `UPDATE TenantAutopayMandates
       SET status = 'active', customer_id = ?, token_id = ?, authorization_url = NULL, activated_at = NOW()
       WHERE tenant_id = ? AND mandate_reference = ?`,
      [result.customerId, result.tokenId, mandate.tenant_id, mandate.mandate_reference]
    );
    return { ...mandate, status: "active", customer_id: result.customerId, token_id: result.tokenId };
  }
  return mandate;
}

async function getAutopay(tenantId) {
  if (!hasCollectionAccount()) return presentMandate(null, false);
  try {
    return await withTenant(tenantId, async (conn, tenant) => {
      const mandate = await getMandate(tenantId, conn, true);
      const available = canStartAutopay() && eligibleTenant(tenant) && (!mandate || currentMerchant(mandate));
      return presentMandate(await refreshMandate(conn, mandate), available);
    });
  } catch (error) {
    if (error.code === "ER_NO_SUCH_TABLE" && !canStartAutopay()) return presentMandate(null, false);
    throw error;
  }
}

async function enableAutopay({ tenantId, maxAmountInr, contact }) {
  if (!canStartAutopay()) {
    throw paymentError("AutoPay is currently unavailable.", "AUTOPAY_UNAVAILABLE", 409);
  }
  const maxAmountPaise = parseCap(maxAmountInr);
  const mobile = provider.normalizeAutopayContact(contact);
  if (!maxAmountPaise) {
    throw paymentError("Enter an AutoPay limit between ₹1 and ₹15,000.", "AUTOPAY_INPUT_INVALID", 400);
  }
  if (!mobile) {
    throw paymentError("Enter a valid Indian mobile number.", "AUTOPAY_CONTACT_INVALID", 400);
  }
  return withTenant(tenantId, async (conn, tenant) => {
    if (!eligibleTenant(tenant) || !tenant.email) {
      throw paymentError("AutoPay is unavailable for this tenant.", "AUTOPAY_TENANT_INELIGIBLE", 403);
    }
    const existing = await getMandate(tenantId, conn, true);
    if (existing) {
      if (existing.status === "pending" && Number(existing.max_amount_paise) === maxAmountPaise && currentMerchant(existing)) {
        return presentMandate(existing, true);
      }
      throw paymentError("Turn off the existing AutoPay authorization before setting up another one.", "AUTOPAY_MANDATE_EXISTS");
    }

    const reference = randomUUID();
    const registration = await provider.createMandate({
      reference,
      maxAmountPaise,
      customer: { name: tenant.owner_name || tenant.name, email: tenant.email, contact: mobile },
    });
    const mandate = {
      status: "pending",
      max_amount_paise: maxAmountPaise,
      authorization_url: registration.authorizationUrl,
    };
    await conn.execute(
      `INSERT INTO TenantAutopayMandates
       (tenant_id, mandate_reference, merchant_fingerprint, status, max_amount_paise, registration_id, authorization_url)
       VALUES (?, ?, ?, 'pending', ?, ?, ?)`,
      [tenantId, reference, provider.getAutopayMerchantFingerprint(), maxAmountPaise, registration.linkId, registration.authorizationUrl]
    );
    return presentMandate(mandate, true);
  });
}

async function disableAutopay(tenantId) {
  if (!hasCollectionAccount()) return presentMandate(null, false);
  await withTenant(tenantId, async (conn) => {
    const current = await getMandate(tenantId, conn, true);
    if (!current) return;
    await conn.execute(
      "UPDATE TenantAutopayMandates SET status = 'revoking', authorization_url = NULL WHERE tenant_id = ?",
      [tenantId]
    );
  });
  return getAutopay(tenantId);
}

module.exports = {
  canStartAutopay,
  disableAutopay,
  eligibleTenant,
  enableAutopay,
  getAutopay,
  getMandate,
  hasCollectionAccount,
  parseCap,
};
