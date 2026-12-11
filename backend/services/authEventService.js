const crypto = require("crypto");
const http = require("http");
const https = require("https");
const pool = require("../config/db");
const { recordOperationalEvent } = require("./operationsService");
const { decryptSecret, encryptSecret } = require("../utils/credentialCrypto");
const { isProductionRuntime } = require("../utils/securityConfig");
const {
  parseJsonSafely,
  safeJsonStringify,
  sanitizeEventPayload,
} = require("../utils/eventSanitizer");
const { getRequestTestDataMarker } = require("./testDataContextService");

const DEFAULT_WEBHOOK_TIMEOUT_MS = Number(process.env.WEBHOOK_DELIVERY_TIMEOUT_MS || 10000);
const DEFAULT_WEBHOOK_INTERVAL_MS = Number(process.env.WEBHOOK_DELIVERY_INTERVAL_MS || 30000);
const DEFAULT_WEBHOOK_MAX_ATTEMPTS = Number(process.env.WEBHOOK_DELIVERY_MAX_ATTEMPTS || 8);
const WEBHOOK_USER_AGENT = "Nexera-Webhooks/1.0";
const REDIS_ENABLED = String(process.env.NEXERA_REDIS_ENABLED || "false").trim().toLowerCase() === "true";

let webhookDeliveryTimer = null;
let webhookDeliveryRunning = false;
let webhookDeliveryScheduled = false;

function generatePublicEventId() {
  return `evt_${crypto.randomUUID().replace(/-/g, "")}`;
}

function generatePublicWebhookId() {
  return `wh_${crypto.randomUUID().replace(/-/g, "")}`;
}

function generatePublicDeliveryId() {
  return `whd_${crypto.randomUUID().replace(/-/g, "")}`;
}

function generateWebhookSecret() {
  return `whsec_${crypto.randomBytes(32).toString("base64url")}`;
}

function normalizeInteger(value, fallback = null) {
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : fallback;
}

function normalizeString(value, maxLength = 255) {
  const normalized = String(value || "").trim();
  if (!normalized) {
    return null;
  }
  return normalized.slice(0, maxLength);
}

function normalizeWebhookUrl(value) {
  const raw = normalizeString(value, 512);
  if (!raw) {
    const error = new Error("Webhook URL is required.");
    error.statusCode = 400;
    throw error;
  }

  let parsed;
  try {
    parsed = new URL(raw);
  } catch (error) {
    const invalid = new Error("Webhook URL must be a valid HTTP or HTTPS URL.");
    invalid.statusCode = 400;
    throw invalid;
  }

  if (!["http:", "https:"].includes(parsed.protocol)) {
    const error = new Error("Webhook URL must use HTTP or HTTPS.");
    error.statusCode = 400;
    throw error;
  }

  if (parsed.username || parsed.password || parsed.hash) {
    const error = new Error("Webhook URL must not include credentials or a fragment.");
    error.statusCode = 400;
    throw error;
  }

  const isLocalhost = ["localhost", "127.0.0.1", "::1"].includes(parsed.hostname);
  if (isProductionRuntime() && parsed.protocol !== "https:" && !isLocalhost) {
    const error = new Error("Production webhooks must use HTTPS.");
    error.statusCode = 400;
    throw error;
  }

  return parsed.toString();
}

function normalizeEventTypes(value) {
  const source = value === undefined || value === null || value === "" ? ["*"] : value;
  const parsed = typeof source === "string" ? parseJsonSafely(source, source.split(",")) : source;

  if (!Array.isArray(parsed)) {
    const error = new Error("Webhook event types must be an array.");
    error.statusCode = 400;
    throw error;
  }

  const eventTypes = Array.from(
    new Set(
      parsed
        .map((eventType) => String(eventType || "").trim())
        .filter(Boolean)
        .slice(0, 100)
    )
  );

  if (!eventTypes.length) {
    return ["*"];
  }

  for (const eventType of eventTypes) {
    if (!/^[a-zA-Z0-9_*.-]{1,120}$/.test(eventType)) {
      const error = new Error("Webhook event types may only contain letters, numbers, dots, dashes, underscores, and wildcard stars.");
      error.statusCode = 400;
      throw error;
    }
  }

  return eventTypes;
}

function eventTypeMatches(filter, eventType) {
  if (filter === "*") {
    return true;
  }
  if (filter === eventType) {
    return true;
  }
  if (filter.endsWith(".*")) {
    return eventType.startsWith(filter.slice(0, -1));
  }
  return false;
}

function webhookMatchesEvent(webhook, eventType) {
  const eventTypes = normalizeStoredEventTypes(webhook.event_types_json);
  return eventTypes.some((filter) => eventTypeMatches(filter, eventType));
}

function normalizeStoredEventTypes(value) {
  const parsed = parseJsonSafely(value, ["*"]);
  if (!Array.isArray(parsed) || !parsed.length) {
    return ["*"];
  }
  return parsed.map((eventType) => String(eventType || "").trim()).filter(Boolean);
}

function buildEndpointKey(req) {
  const method = String(req?.method || "GET").toUpperCase();
  const path = String(req?.originalUrl || req?.url || "").split("?")[0] || "/";
  return `${method} ${path}`;
}

function readClientId(source = {}) {
  return normalizeString(
    source.clientId ||
      source.client_id ||
      source.clientID ||
      source.client ||
      null,
    128
  );
}

function readAppId(source = {}) {
  return normalizeInteger(source.appId || source.app_id || source.applicationId || source.application_id || null);
}

function readPublicSessionId(source = {}) {
  return normalizeString(
    source.publicSessionId ||
      source.public_session_id ||
      source.session?.publicSessionId ||
      source.session?.public_session_id ||
      null,
    128
  );
}

function readRequestId(req) {
  return normalizeString(
    req?.get?.("x-request-id") ||
      req?.get?.("idempotency-key") ||
      req?.get?.("x-idempotency-key") ||
      null,
    128
  );
}

async function resolveApplicationContext({ req = null, responseBody = null, tenantId = null, appId = null } = {}) {
  const context = {
    tenantId: tenantId || req?.apiKey?.tenantId || req?.auth?.tenantId || null,
    appId: appId || req?.apiKey?.appId || req?.auth?.appId || null,
    clientId: null,
  };

  if (context.tenantId && context.appId) {
    return context;
  }

  const body = req?.body && typeof req.body === "object" ? req.body : {};
  const query = req?.query && typeof req.query === "object" ? req.query : {};
  const params = req?.params && typeof req.params === "object" ? req.params : {};
  const responseData = responseBody?.data && typeof responseBody.data === "object" ? responseBody.data : responseBody || {};
  const application = responseData?.application || responseData?.app || {};

  const candidateAppId =
    context.appId ||
    readAppId(body) ||
    readAppId(query) ||
    readAppId(params) ||
    readAppId(application);
  const candidateClientId =
    readClientId(body) ||
    readClientId(query) ||
    readClientId(params) ||
    readClientId(application) ||
    readClientId(responseData);

  if (candidateAppId) {
    const [rows] = await pool.execute(
      `SELECT app_id, tenant_id, client_id
       FROM Applications
       WHERE app_id = ?
       LIMIT 1`,
      [candidateAppId]
    );
    if (rows[0]) {
      return {
        tenantId: context.tenantId || rows[0].tenant_id || null,
        appId: rows[0].app_id || null,
        clientId: rows[0].client_id || null,
      };
    }
  }

  if (candidateClientId) {
    const [rows] = await pool.execute(
      `SELECT app_id, tenant_id, client_id
       FROM Applications
       WHERE client_id = ?
       LIMIT 1`,
      [candidateClientId]
    );
    if (rows[0]) {
      return {
        tenantId: context.tenantId || rows[0].tenant_id || null,
        appId: context.appId || rows[0].app_id || null,
        clientId: rows[0].client_id || null,
      };
    }
  }

  return context;
}

function buildEventFromRow(row) {
  const meta = parseJsonSafely(row.meta_json, {});
  return {
    authEventId: row.auth_event_id,
    publicEventId: row.public_event_id,
    tenantId: row.tenant_id || null,
    appId: row.app_id || null,
    actorRole: row.actor_role || null,
    actorId: row.actor_id || null,
    eventType: row.event_type,
    source: row.source || "system",
    endpointMethod: row.endpoint_method || null,
    endpointPath: row.endpoint_path || null,
    statusCode: row.status_code || null,
    success: row.success === null || row.success === undefined ? null : Boolean(row.success),
    meta,
    publicSessionId: readPublicSessionId(meta),
    createdViaTestCredentials: Boolean(row.created_via_test_credentials),
    testDataExpiresAt: row.test_data_expires_at || null,
    occurredAt: row.occurred_at,
    createdAt: row.created_at,
  };
}

async function insertAuthEvent({
  tenantId = null,
  appId = null,
  actorRole = null,
  actorId = null,
  eventType,
  source = "system",
  endpointMethod = null,
  endpointPath = null,
  statusCode = null,
  success = null,
  meta = null,
  ipAddress = null,
  userAgent = null,
  occurredAt = new Date(),
  createdViaTestCredentials = false,
  testDataExpiresAt = null,
}) {
  const publicEventId = generatePublicEventId();
  const cleanMeta = sanitizeEventPayload(meta || {});

  const [result] = await pool.execute(
    `INSERT INTO AuthEvents
      (public_event_id, tenant_id, app_id, actor_role, actor_id, event_type, source,
       endpoint_method, endpoint_path, status_code, success, meta_json, ip_address, user_agent, occurred_at,
       created_via_test_credentials, test_data_expires_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      publicEventId,
      tenantId,
      appId,
      actorRole,
      actorId,
      eventType,
      source,
      endpointMethod,
      endpointPath,
      statusCode,
      success === null || success === undefined ? null : success ? 1 : 0,
      safeJsonStringify(cleanMeta),
      ipAddress,
      userAgent ? String(userAgent).slice(0, 255) : null,
      occurredAt,
      createdViaTestCredentials ? 1 : 0,
      createdViaTestCredentials ? testDataExpiresAt : null,
    ]
  );

  return {
    authEventId: result.insertId,
    publicEventId,
    tenantId,
    appId,
    actorRole,
    actorId,
    eventType,
    source,
    endpointMethod,
    endpointPath,
    statusCode,
    success,
    meta: cleanMeta,
    publicSessionId: readPublicSessionId(cleanMeta),
    createdViaTestCredentials: Boolean(createdViaTestCredentials),
    testDataExpiresAt: testDataExpiresAt || null,
    occurredAt,
    createdAt: new Date(),
  };
}

function publishEventToRealtime(event) {
  try {
    const { publishAuthEvent } = require("./realtimeSocketService");
    publishAuthEvent(event);
  } catch (error) {
    recordOperationalEvent("webhook_failure", {
      source: "realtime_publish",
      reason: error?.message || "realtime_publish_failed",
      eventType: event?.eventType,
    });
  }
}

async function recordAuthEvent(input = {}) {
  const context = await resolveApplicationContext({
    req: input.req || null,
    responseBody: input.responseBody || null,
    tenantId: input.tenantId || null,
    appId: input.appId || null,
  });
  const testDataMarker =
    input.createdViaTestCredentials !== undefined
      ? {
          createdViaTestCredentials: Boolean(input.createdViaTestCredentials),
          testDataExpiresAt: input.testDataExpiresAt || null,
        }
      : getRequestTestDataMarker(input.req, {
          tenantId: context.tenantId || input.tenantId || null,
          appId: context.appId || input.appId || null,
        });

  const event = await insertAuthEvent({
    ...input,
    tenantId: context.tenantId || input.tenantId || null,
    appId: context.appId || input.appId || null,
    createdViaTestCredentials: testDataMarker.createdViaTestCredentials,
    testDataExpiresAt: testDataMarker.testDataExpiresAt,
  });

  publishEventToRealtime(event);

  if (!input.skipWebhooks) {
    await enqueueWebhookDeliveriesForEvent(event);
  }

  return event;
}

async function recordPublicEndpointEvent({ req, res, responseBody = null, surface = "public" }) {
  const context = await resolveApplicationContext({ req, responseBody });
  const statusCode = Number(res.statusCode || 0) || null;
  const method = String(req.method || "GET").toUpperCase();
  const endpointPath = String(req.originalUrl || req.url || "").split("?")[0] || "/";
  const startedAt = req.nexeraPublicEventStartedAt || Date.now();

  return recordAuthEvent({
    tenantId: context.tenantId,
    appId: context.appId,
    actorRole: req.auth?.role || null,
    actorId: req.auth?.userId || null,
    eventType: "public.endpoint.completed",
    source: "public_endpoint",
    endpointMethod: method,
    endpointPath,
    statusCode,
    success: statusCode >= 200 && statusCode < 400,
    req,
    responseBody,
    meta: {
      surface,
      endpoint: buildEndpointKey(req),
      method,
      path: endpointPath,
      statusCode,
      success: statusCode >= 200 && statusCode < 400,
      durationMs: Math.max(0, Date.now() - startedAt),
      requestId: readRequestId(req),
      apiKey: req.apiKey
        ? {
            apiKeyId: req.apiKey.apiKeyId,
            credentialSource: req.apiKey.credentialSource,
            environment: req.apiKey.environment,
          }
        : null,
      session: {
        publicSessionId: req.auth?.publicSessionId || readPublicSessionId(responseBody) || null,
      },
      request: {
        query: sanitizeEventPayload(req.query || {}),
        body: sanitizeEventPayload(req.body || {}),
      },
      response: sanitizeEventPayload(responseBody || {}),
    },
    ipAddress: req.ip,
    userAgent: req.get?.("user-agent") || null,
  });
}

function buildWebhookPayload(event) {
  return {
    id: event.publicEventId,
    type: event.eventType,
    source: event.source,
    occurredAt: event.occurredAt instanceof Date ? event.occurredAt.toISOString() : event.occurredAt,
    createdAt: event.createdAt instanceof Date ? event.createdAt.toISOString() : event.createdAt,
    context: {
      tenantId: event.tenantId,
      appId: event.appId,
      actorRole: event.actorRole,
      publicSessionId: event.publicSessionId || null,
    },
    endpoint: event.endpointMethod || event.endpointPath
      ? {
          method: event.endpointMethod,
          path: event.endpointPath,
          statusCode: event.statusCode,
          success: event.success,
        }
      : null,
    data: sanitizeEventPayload(event.meta || {}),
  };
}

async function getActiveWebhooksForEvent(event) {
  if (!event.tenantId || !event.appId) {
    return [];
  }

  const [rows] = await pool.execute(
    `SELECT application_webhook_id, public_webhook_id, tenant_id, app_id, name, url,
            secret_encrypted, event_types_json, status
     FROM ApplicationWebhooks
     WHERE tenant_id = ?
       AND app_id = ?
       AND status = 'active'
     ORDER BY application_webhook_id ASC`,
    [event.tenantId, event.appId]
  );

  return rows.filter((row) => webhookMatchesEvent(row, event.eventType));
}

async function enqueueWebhookDelivery(event, webhook) {
  const payload = buildWebhookPayload(event);
  const body = JSON.stringify(payload);

  const [result] = await pool.execute(
    `INSERT INTO WebhookDeliveries
      (public_delivery_id, application_webhook_id, auth_event_id, tenant_id, app_id,
       event_type, webhook_url, status, request_body_json, created_at,
       created_via_test_credentials, test_data_expires_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, 'pending', ?, NOW(), ?, ?)`,
    [
      generatePublicDeliveryId(),
      webhook.application_webhook_id || null,
      event.authEventId || null,
      event.tenantId || webhook.tenant_id || null,
      event.appId || webhook.app_id || null,
      event.eventType,
      webhook.url,
      body,
      event.createdViaTestCredentials ? 1 : 0,
      event.testDataExpiresAt || null,
    ]
  );

  return result.insertId;
}

async function enqueueWebhookDeliveriesForEvent(event) {
  const webhooks = await getActiveWebhooksForEvent(event);
  if (!webhooks.length) {
    return [];
  }

  const deliveryIds = [];
  for (const webhook of webhooks) {
    deliveryIds.push(await enqueueWebhookDelivery(event, webhook));
  }

  scheduleWebhookDeliveryProcessing();
  return deliveryIds;
}

async function createApplicationWebhook({ tenantId, appId, name, url, eventTypes }) {
  const normalizedName = normalizeString(name, 255) || "Nexera webhook";
  const normalizedUrl = normalizeWebhookUrl(url);
  const normalizedEventTypes = normalizeEventTypes(eventTypes);
  const publicWebhookId = generatePublicWebhookId();
  const secret = generateWebhookSecret();

  await pool.execute(
    `INSERT INTO ApplicationWebhooks
      (public_webhook_id, tenant_id, app_id, name, url, secret_encrypted, event_types_json, status)
     VALUES (?, ?, ?, ?, ?, ?, ?, 'active')`,
    [
      publicWebhookId,
      tenantId,
      appId,
      normalizedName,
      normalizedUrl,
      encryptSecret(secret),
      JSON.stringify(normalizedEventTypes),
    ]
  );

  const webhook = await getApplicationWebhook({ tenantId, appId, webhookId: publicWebhookId });
  return { webhook: serializeWebhook(webhook), secret };
}

async function listApplicationWebhooks({ tenantId, appId }) {
  const [rows] = await pool.execute(
    `SELECT application_webhook_id, public_webhook_id, tenant_id, app_id, name, url,
            event_types_json, status, created_at, updated_at, disabled_at, rotated_at
     FROM ApplicationWebhooks
     WHERE tenant_id = ?
       AND app_id = ?
     ORDER BY application_webhook_id DESC`,
    [tenantId, appId]
  );

  return rows.map(serializeWebhook);
}

async function getApplicationWebhook({ tenantId, appId, webhookId }) {
  const numericId = normalizeInteger(webhookId, null);
  const [rows] = await pool.execute(
    `SELECT application_webhook_id, public_webhook_id, tenant_id, app_id, name, url,
            secret_encrypted, event_types_json, status, created_at, updated_at, disabled_at, rotated_at
     FROM ApplicationWebhooks
     WHERE tenant_id = ?
       AND app_id = ?
       AND (${numericId ? "application_webhook_id = ?" : "public_webhook_id = ?"})
     LIMIT 1`,
    [tenantId, appId, numericId || webhookId]
  );

  return rows[0] || null;
}

async function updateApplicationWebhook({ tenantId, appId, webhookId, name, url, eventTypes, status }) {
  const webhook = await getApplicationWebhook({ tenantId, appId, webhookId });
  if (!webhook) {
    return null;
  }

  const nextName = name === undefined ? webhook.name : normalizeString(name, 255) || webhook.name;
  const nextUrl = url === undefined ? webhook.url : normalizeWebhookUrl(url);
  const nextEventTypes = eventTypes === undefined ? normalizeStoredEventTypes(webhook.event_types_json) : normalizeEventTypes(eventTypes);
  const nextStatus = status === undefined ? webhook.status : String(status || "").trim().toLowerCase();

  if (!["active", "disabled"].includes(nextStatus)) {
    const error = new Error("Webhook status must be active or disabled.");
    error.statusCode = 400;
    throw error;
  }

  await pool.execute(
    `UPDATE ApplicationWebhooks
     SET name = ?,
         url = ?,
         event_types_json = ?,
         status = ?,
         disabled_at = CASE WHEN ? = 'disabled' THEN COALESCE(disabled_at, NOW()) ELSE NULL END,
         updated_at = NOW()
     WHERE application_webhook_id = ?`,
    [
      nextName,
      nextUrl,
      JSON.stringify(nextEventTypes),
      nextStatus,
      nextStatus,
      webhook.application_webhook_id,
    ]
  );

  return serializeWebhook(await getApplicationWebhook({ tenantId, appId, webhookId }));
}

async function disableApplicationWebhook({ tenantId, appId, webhookId }) {
  return updateApplicationWebhook({ tenantId, appId, webhookId, status: "disabled" });
}

async function deleteApplicationWebhook({ tenantId, appId, webhookId }) {
  const webhook = await getApplicationWebhook({ tenantId, appId, webhookId });
  if (!webhook) {
    return null;
  }

  await pool.execute(`DELETE FROM ApplicationWebhooks WHERE application_webhook_id = ?`, [webhook.application_webhook_id]);
  return serializeWebhook(webhook);
}

async function rotateApplicationWebhookSecret({ tenantId, appId, webhookId }) {
  const webhook = await getApplicationWebhook({ tenantId, appId, webhookId });
  if (!webhook) {
    return null;
  }

  const secret = generateWebhookSecret();
  await pool.execute(
    `UPDATE ApplicationWebhooks
     SET secret_encrypted = ?,
         rotated_at = NOW(),
         updated_at = NOW()
     WHERE application_webhook_id = ?`,
    [encryptSecret(secret), webhook.application_webhook_id]
  );

  return {
    webhook: serializeWebhook(await getApplicationWebhook({ tenantId, appId, webhookId })),
    secret,
  };
}

function serializeWebhook(row) {
  if (!row) {
    return null;
  }

  return {
    webhookId: row.public_webhook_id,
    id: row.public_webhook_id,
    internalId: row.application_webhook_id,
    name: row.name,
    url: row.url,
    eventTypes: normalizeStoredEventTypes(row.event_types_json),
    status: row.status,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    disabledAt: row.disabled_at,
    rotatedAt: row.rotated_at,
  };
}

function serializeDelivery(row) {
  return {
    deliveryId: row.public_delivery_id,
    id: row.public_delivery_id,
    webhookId: row.public_webhook_id || null,
    eventId: row.public_event_id || null,
    eventType: row.event_type,
    webhookUrl: row.webhook_url,
    status: row.status,
    attempts: row.attempts,
    responseStatus: row.response_status,
    responseBody: row.response_body,
    errorMessage: row.error_message,
    createdAt: row.created_at,
    lastAttemptAt: row.last_attempt_at,
    deliveredAt: row.delivered_at,
    nextRetryAt: row.next_retry_at,
  };
}

async function listWebhookDeliveries({ tenantId, appId, webhookId = null, limit = 50 }) {
  const normalizedLimit = Math.min(Math.max(normalizeInteger(limit, 50), 1), 200);
  const params = [tenantId, appId];
  let webhookFilter = "";

  if (webhookId) {
    const webhook = await getApplicationWebhook({ tenantId, appId, webhookId });
    if (!webhook) {
      return [];
    }
    webhookFilter = " AND wd.application_webhook_id = ?";
    params.push(webhook.application_webhook_id);
  }

  params.push(normalizedLimit);

  const [rows] = await pool.query(
    `SELECT wd.*, aw.public_webhook_id, ae.public_event_id
     FROM WebhookDeliveries wd
     LEFT JOIN ApplicationWebhooks aw ON aw.application_webhook_id = wd.application_webhook_id
     LEFT JOIN AuthEvents ae ON ae.auth_event_id = wd.auth_event_id
     WHERE wd.tenant_id = ?
       AND wd.app_id = ?
       ${webhookFilter}
     ORDER BY wd.webhook_delivery_id DESC
     LIMIT ?`,
    params
  );

  return rows.map(serializeDelivery);
}

async function getWebhookDelivery({ tenantId, appId, deliveryId }) {
  const numericId = normalizeInteger(deliveryId, null);
  const [rows] = await pool.execute(
    `SELECT wd.*, aw.public_webhook_id, ae.public_event_id
     FROM WebhookDeliveries wd
     LEFT JOIN ApplicationWebhooks aw ON aw.application_webhook_id = wd.application_webhook_id
     LEFT JOIN AuthEvents ae ON ae.auth_event_id = wd.auth_event_id
     WHERE wd.tenant_id = ?
       AND wd.app_id = ?
       AND (${numericId ? "wd.webhook_delivery_id = ?" : "wd.public_delivery_id = ?"})
     LIMIT 1`,
    [tenantId, appId, numericId || deliveryId]
  );

  return rows[0] || null;
}

async function redeliverWebhookDelivery({ tenantId, appId, deliveryId }) {
  const delivery = await getWebhookDelivery({ tenantId, appId, deliveryId });
  if (!delivery) {
    return null;
  }

  await pool.execute(
    `UPDATE WebhookDeliveries
     SET status = 'pending',
         next_retry_at = NULL,
         error_message = NULL
     WHERE webhook_delivery_id = ?`,
    [delivery.webhook_delivery_id]
  );

  scheduleWebhookDeliveryProcessing();
  return serializeDelivery(await getWebhookDelivery({ tenantId, appId, deliveryId }));
}

async function testApplicationWebhook({ tenantId, appId, webhookId }) {
  const webhook = await getApplicationWebhook({ tenantId, appId, webhookId });
  if (!webhook) {
    return null;
  }

  const event = await recordAuthEvent({
    tenantId,
    appId,
    eventType: "webhook.test",
    source: "developer_test",
    skipWebhooks: true,
    success: true,
    meta: {
      message: "Nexera webhook test event.",
      webhookId: webhook.public_webhook_id,
    },
  });

  await enqueueWebhookDelivery(event, webhook);
  scheduleWebhookDeliveryProcessing();
  return event;
}

function buildSignature(secret, timestamp, body) {
  return crypto.createHmac("sha256", secret).update(`${timestamp}.${body}`).digest("hex");
}

function sendWebhookRequest({ url, headers, body, timeoutMs = DEFAULT_WEBHOOK_TIMEOUT_MS }) {
  return new Promise((resolve) => {
    const parsed = new URL(url);
    const transport = parsed.protocol === "https:" ? https : http;
    const request = transport.request(
      {
        method: "POST",
        protocol: parsed.protocol,
        hostname: parsed.hostname,
        port: parsed.port || undefined,
        path: `${parsed.pathname}${parsed.search}`,
        headers,
        timeout: timeoutMs,
      },
      (response) => {
        const chunks = [];
        response.on("data", (chunk) => chunks.push(chunk));
        response.on("end", () => {
          const responseBody = Buffer.concat(chunks).toString("utf8").slice(0, 4000);
          resolve({
            ok: response.statusCode >= 200 && response.statusCode < 300,
            status: response.statusCode,
            body: responseBody,
          });
        });
      }
    );

    request.on("timeout", () => {
      request.destroy(new Error("Webhook delivery timed out."));
    });

    request.on("error", (error) => {
      resolve({
        ok: false,
        status: null,
        body: "",
        error: error.message,
      });
    });

    request.write(body);
    request.end();
  });
}

function calculateNextRetry(attempts) {
  const delaySeconds = Math.min(3600, Math.max(10, 2 ** Math.max(0, attempts - 1) * 10));
  return new Date(Date.now() + delaySeconds * 1000);
}

async function markDeliveryResult(delivery, result, headers, body) {
  const attempts = Number(delivery.attempts || 0) + 1;
  if (result.ok) {
    await pool.execute(
      `UPDATE WebhookDeliveries
       SET status = 'delivered',
           attempts = ?,
           request_headers_json = ?,
           request_body_json = ?,
           response_status = ?,
           response_body = ?,
           error_message = NULL,
           last_attempt_at = NOW(),
           delivered_at = NOW(),
           next_retry_at = NULL
       WHERE webhook_delivery_id = ?`,
      [
        attempts,
        safeJsonStringify(headers),
        body,
        result.status,
        result.body || null,
        delivery.webhook_delivery_id,
      ]
    );
    return;
  }

  const finalFailure = attempts >= DEFAULT_WEBHOOK_MAX_ATTEMPTS;
  await pool.execute(
    `UPDATE WebhookDeliveries
     SET status = ?,
         attempts = ?,
         request_headers_json = ?,
         request_body_json = ?,
         response_status = ?,
         response_body = ?,
         error_message = ?,
         last_attempt_at = NOW(),
         next_retry_at = ?
     WHERE webhook_delivery_id = ?`,
    [
      finalFailure ? "failed" : "retrying",
      attempts,
      safeJsonStringify(headers),
      body,
      result.status || null,
      result.body || null,
      result.error || (result.status ? `HTTP ${result.status}` : "Webhook delivery failed."),
      finalFailure ? null : calculateNextRetry(attempts),
      delivery.webhook_delivery_id,
    ]
  );

  recordOperationalEvent("webhook_failure", {
    tenantId: delivery.tenant_id,
    appId: delivery.app_id,
    deliveryId: delivery.public_delivery_id,
    eventType: delivery.event_type,
    status: result.status || null,
    finalFailure,
  });
}

async function deliverWebhook(delivery) {
  const secret = decryptSecret(delivery.secret_encrypted);
  if (!secret) {
    throw new Error("Webhook secret is not decryptable.");
  }

  const body = delivery.request_body_json || JSON.stringify(buildWebhookPayload(buildEventFromRow(delivery)));
  const timestamp = Math.floor(Date.now() / 1000);
  const signature = buildSignature(secret, timestamp, body);
  const headers = {
    "Content-Type": "application/json",
    "Content-Length": Buffer.byteLength(body),
    "User-Agent": WEBHOOK_USER_AGENT,
    "X-Nexera-Webhook-Id": delivery.public_webhook_id,
    "X-Nexera-Delivery-Id": delivery.public_delivery_id,
    "X-Nexera-Event-Id": delivery.public_event_id,
    "X-Nexera-Event-Type": delivery.event_type,
    "X-Nexera-Signature": `t=${timestamp},v1=${signature}`,
  };

  const result = await sendWebhookRequest({ url: delivery.webhook_url, headers, body });
  await markDeliveryResult(delivery, result, headers, body);
}

async function processDueWebhookDeliveries({ limit = 25 } = {}) {
  if (webhookDeliveryRunning) {
    webhookDeliveryScheduled = true;
    return { processed: 0, skipped: true };
  }

  webhookDeliveryRunning = true;
  webhookDeliveryScheduled = false;

  try {
    const [rows] = await pool.query(
      `SELECT wd.*, aw.public_webhook_id, aw.secret_encrypted, ae.public_event_id, ae.meta_json,
              ae.actor_role, ae.actor_id, ae.source, ae.endpoint_method, ae.endpoint_path,
              ae.status_code, ae.success, ae.occurred_at
       FROM WebhookDeliveries wd
       LEFT JOIN ApplicationWebhooks aw ON aw.application_webhook_id = wd.application_webhook_id
       LEFT JOIN AuthEvents ae ON ae.auth_event_id = wd.auth_event_id
       WHERE wd.status IN ('pending', 'retrying')
         AND (wd.next_retry_at IS NULL OR wd.next_retry_at <= NOW())
       ORDER BY wd.webhook_delivery_id ASC
       LIMIT ?`,
      [Math.min(Math.max(normalizeInteger(limit, 25), 1), 100)]
    );

    let processed = 0;
    for (const delivery of rows) {
      if (!delivery.secret_encrypted) {
        await pool.execute(
          `UPDATE WebhookDeliveries
           SET status = 'failed',
               error_message = 'Webhook configuration is missing or disabled.',
               last_attempt_at = NOW()
           WHERE webhook_delivery_id = ?`,
          [delivery.webhook_delivery_id]
        );
        continue;
      }

      await pool.execute(
        `UPDATE WebhookDeliveries
         SET status = 'delivering',
             last_attempt_at = NOW()
         WHERE webhook_delivery_id = ?
           AND status IN ('pending', 'retrying')`,
        [delivery.webhook_delivery_id]
      );

      try {
        await deliverWebhook(delivery);
        processed += 1;
      } catch (error) {
        await markDeliveryResult(
          delivery,
          {
            ok: false,
            status: null,
            body: "",
            error: error?.message || "Webhook delivery failed.",
          },
          {},
          delivery.request_body_json || null
        );
      }
    }

    return { processed };
  } finally {
    webhookDeliveryRunning = false;
    if (webhookDeliveryScheduled) {
      scheduleWebhookDeliveryProcessing();
    }
  }
}

function scheduleWebhookDeliveryProcessing() {
  setImmediate(() => {
    processDueWebhookDeliveries().catch((error) => {
      recordOperationalEvent("webhook_failure", {
        source: "webhook_delivery_processor",
        reason: error?.message || "webhook_delivery_processor_failed",
      });
    });
  });
}

function startWebhookDeliveryWorker() {
  if (webhookDeliveryTimer) {
    return;
  }

  if (REDIS_ENABLED) {
    console.log("Nexera Redis provisions are enabled by env, but Redis is bypassed in this build.");
  }

  webhookDeliveryTimer = setInterval(() => {
    processDueWebhookDeliveries().catch((error) => {
      recordOperationalEvent("webhook_failure", {
        source: "webhook_delivery_interval",
        reason: error?.message || "webhook_delivery_interval_failed",
      });
    });
  }, DEFAULT_WEBHOOK_INTERVAL_MS);

  if (webhookDeliveryTimer.unref) {
    webhookDeliveryTimer.unref();
  }

  scheduleWebhookDeliveryProcessing();
}

function clearWebhookDeliveryWorker() {
  if (webhookDeliveryTimer) {
    clearInterval(webhookDeliveryTimer);
    webhookDeliveryTimer = null;
  }
}

async function listEventsForRealtimeClient(client, { lastEventId = null, limit = 50 } = {}) {
  const normalizedLimit = Math.min(Math.max(normalizeInteger(limit, 50), 1), 100);
  const params = [];
  let cursorSql = "";

  if (lastEventId) {
    const [cursorRows] = await pool.execute(
      `SELECT auth_event_id
       FROM AuthEvents
       WHERE public_event_id = ?
       LIMIT 1`,
      [lastEventId]
    );

    if (cursorRows[0]) {
      cursorSql = " AND auth_event_id > ?";
      params.push(cursorRows[0].auth_event_id);
    }
  }

  let scopeSql = "";
  if (client.scope === "application") {
    scopeSql = "tenant_id = ? AND app_id = ?";
    params.unshift(client.tenantId, client.appId);
  } else {
    scopeSql = `tenant_id = ? AND app_id = ? AND (
      (actor_role = ? AND actor_id = ?)
      OR JSON_UNQUOTE(JSON_EXTRACT(meta_json, '$.session.publicSessionId')) = ?
      OR JSON_UNQUOTE(JSON_EXTRACT(meta_json, '$.session.public_session_id')) = ?
    )`;
    params.unshift(
      client.tenantId,
      client.appId,
      client.userRole,
      client.userId,
      client.publicSessionId || "",
      client.publicSessionId || ""
    );
  }

  params.push(normalizedLimit);
  const [rows] = await pool.query(
    `SELECT *
     FROM AuthEvents
     WHERE ${scopeSql}
       ${cursorSql}
     ORDER BY auth_event_id ASC
     LIMIT ?`,
    params
  );

  return rows.map(buildEventFromRow);
}

module.exports = {
  clearWebhookDeliveryWorker,
  createApplicationWebhook,
  deleteApplicationWebhook,
  disableApplicationWebhook,
  getApplicationWebhook,
  getWebhookDelivery,
  listApplicationWebhooks,
  listEventsForRealtimeClient,
  listWebhookDeliveries,
  processDueWebhookDeliveries,
  recordAuthEvent,
  recordPublicEndpointEvent,
  redeliverWebhookDelivery,
  rotateApplicationWebhookSecret,
  serializeWebhook,
  startWebhookDeliveryWorker,
  testApplicationWebhook,
  updateApplicationWebhook,
};
