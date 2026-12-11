const bcrypt = require("bcryptjs");
const crypto = require("crypto");
const pool = require("../config/db");
const { COOKIE_NAMES, PUBLIC_REALTIME_SOCKET_PATH } = require("../config/constants");
const { verifyAccessToken } = require("./tokenService");
const { recordOperationalEvent } = require("./operationsService");
const { isProductionRuntime } = require("../utils/securityConfig");

const SOCKET_PATH = PUBLIC_REALTIME_SOCKET_PATH;
const WEBSOCKET_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";
const clients = new Set();
const upgradeBuckets = new Map();

function parsePositiveInteger(value, fallback) {
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : fallback;
}

const HEARTBEAT_INTERVAL_MS = parsePositiveInteger(process.env.REALTIME_SOCKET_HEARTBEAT_MS, 30000);
const MAX_MESSAGE_BYTES = parsePositiveInteger(process.env.REALTIME_SOCKET_MAX_MESSAGE_BYTES, 65536);
const MAX_CONNECTIONS_PER_IP = parsePositiveInteger(process.env.REALTIME_SOCKET_MAX_CONNECTIONS_PER_IP, 20);
const MESSAGE_WINDOW_MS = parsePositiveInteger(process.env.REALTIME_SOCKET_MESSAGE_WINDOW_MS, 60 * 1000);
const MAX_MESSAGES_PER_WINDOW = parsePositiveInteger(process.env.REALTIME_SOCKET_MAX_MESSAGES_PER_WINDOW, 60);
const UPGRADE_WINDOW_MS = parsePositiveInteger(process.env.REALTIME_SOCKET_UPGRADE_WINDOW_MS, 60 * 1000);
const MAX_UPGRADES_PER_WINDOW = parsePositiveInteger(process.env.REALTIME_SOCKET_MAX_UPGRADES_PER_WINDOW, 60);

let heartbeatTimer = null;
let attachedServer = null;

function parseCookies(headerValue = "") {
  return String(headerValue || "")
    .split(";")
    .map((part) => part.trim())
    .filter(Boolean)
    .reduce((acc, part) => {
      const separatorIndex = part.indexOf("=");
      if (separatorIndex === -1) {
        return acc;
      }
      acc[decodeURIComponent(part.slice(0, separatorIndex))] = decodeURIComponent(part.slice(separatorIndex + 1));
      return acc;
    }, {});
}

function parseBasicAuth(headerValue = "") {
  const [scheme, encoded] = String(headerValue || "").split(" ");
  if (!scheme || !encoded || scheme.toLowerCase() !== "basic") {
    return {};
  }

  try {
    const decoded = Buffer.from(encoded, "base64").toString("utf8");
    const separatorIndex = decoded.indexOf(":");
    if (separatorIndex === -1) {
      return {};
    }

    return {
      id: decoded.slice(0, separatorIndex),
      secret: decoded.slice(separatorIndex + 1),
    };
  } catch (error) {
    return {};
  }
}

function normalizeHostname(value) {
  return String(value || "")
    .trim()
    .toLowerCase()
    .replace(/^\[(::1)\]$/, "$1")
    .replace(/\.$/, "");
}

function normalizeRemoteAddress(value) {
  const normalized = normalizeHostname(value)
    .replace(/^::ffff:/, "")
    .replace(/^\[(.*)\]$/, "$1");
  return normalized || "unknown";
}

function shouldTrustProxyHeaders() {
  const raw = String(process.env.TRUST_PROXY || "").trim().toLowerCase();
  if (!raw) {
    return isProductionRuntime();
  }
  return ["true", "yes", "on", "1"].includes(raw);
}

function getRemoteAddress(req) {
  if (shouldTrustProxyHeaders()) {
    const forwardedFor = String(getHeader(req, "x-forwarded-for") || "")
      .split(",")
      .map((part) => normalizeRemoteAddress(part))
      .find((part) => part && part !== "unknown");

    if (forwardedFor) {
      return forwardedFor;
    }
  }

  return normalizeRemoteAddress(req.socket?.remoteAddress || req.connection?.remoteAddress || "");
}

function pruneWindowBuckets(buckets, now, windowMs) {
  for (const [key, bucket] of buckets) {
    if (now - bucket.windowStart >= windowMs * 2) {
      buckets.delete(key);
    }
  }
}

function consumeWindowBucket(buckets, key, max, windowMs, now = Date.now()) {
  pruneWindowBuckets(buckets, now, windowMs);

  const bucketKey = String(key || "unknown");
  const current = buckets.get(bucketKey);
  if (!current || now - current.windowStart >= windowMs) {
    buckets.set(bucketKey, { windowStart: now, count: 1 });
    return { allowed: true, retryAfterSeconds: 0, remaining: Math.max(max - 1, 0) };
  }

  current.count += 1;
  const retryAfterSeconds = Math.max(Math.ceil((current.windowStart + windowMs - now) / 1000), 1);
  return {
    allowed: current.count <= max,
    retryAfterSeconds,
    remaining: Math.max(max - current.count, 0),
  };
}

function countClientsForIp(ipAddress) {
  let count = 0;
  for (const client of clients) {
    if (client.ipAddress === ipAddress) {
      count += 1;
    }
  }
  return count;
}

function consumeClientMessage(client, now = Date.now()) {
  if (!client.messageWindowStart || now - client.messageWindowStart >= MESSAGE_WINDOW_MS) {
    client.messageWindowStart = now;
    client.messageCount = 1;
    return { allowed: true, retryAfterSeconds: 0, remaining: Math.max(MAX_MESSAGES_PER_WINDOW - 1, 0) };
  }

  client.messageCount += 1;
  const retryAfterSeconds = Math.max(Math.ceil((client.messageWindowStart + MESSAGE_WINDOW_MS - now) / 1000), 1);
  return {
    allowed: client.messageCount <= MAX_MESSAGES_PER_WINDOW,
    retryAfterSeconds,
    remaining: Math.max(MAX_MESSAGES_PER_WINDOW - client.messageCount, 0),
  };
}

function normalizeOriginValue(value) {
  if (!value) {
    return null;
  }

  try {
    const parsed = new URL(String(value).trim());
    if (!["http:", "https:"].includes(parsed.protocol)) {
      return null;
    }

    return {
      origin: parsed.origin.toLowerCase(),
      protocol: parsed.protocol,
      hostname: normalizeHostname(parsed.hostname),
      port: parsed.port,
    };
  } catch (error) {
    return null;
  }
}

function normalizeBaseUrlOrigin(value) {
  if (!value) {
    return null;
  }

  const raw = String(value).trim();
  if (!raw) {
    return null;
  }

  return normalizeOriginValue(/^https?:\/\//i.test(raw) ? raw : `https://${raw}`);
}

function normalizeRegisteredDomain(value) {
  if (!value) {
    return null;
  }

  const raw = String(value).trim().toLowerCase();
  if (!raw) {
    return null;
  }

  const candidate = /^https?:\/\//i.test(raw) ? raw : `https://${raw}`;
  try {
    const parsed = new URL(candidate);
    return normalizeHostname(parsed.hostname);
  } catch (error) {
    return null;
  }
}

function hostMatchesRegisteredDomain(hostname, registeredDomain) {
  const normalizedHost = normalizeHostname(hostname);
  const normalizedDomain = normalizeHostname(registeredDomain);
  if (!normalizedHost || !normalizedDomain) {
    return false;
  }

  if (normalizedDomain.startsWith("*.")) {
    const suffix = normalizedDomain.slice(1);
    return normalizedHost.endsWith(suffix) && normalizedHost !== normalizedDomain.slice(2);
  }

  return normalizedHost === normalizedDomain;
}

function parseJsonArray(value) {
  if (!value) {
    return [];
  }

  try {
    const parsed = typeof value === "string" ? JSON.parse(value) : value;
    return Array.isArray(parsed) ? parsed : [];
  } catch (error) {
    return [];
  }
}

function getHeader(req, name) {
  return req.headers[String(name).toLowerCase()] || null;
}

function getBearerToken(req, url) {
  const authorization = getHeader(req, "authorization") || "";
  const [scheme, value] = authorization.split(" ");
  if (scheme && value && scheme.toLowerCase() === "bearer") {
    return value;
  }

  const cookies = parseCookies(getHeader(req, "cookie") || "");
  return (
    url.searchParams.get("access_token") ||
    url.searchParams.get("accessToken") ||
    cookies[COOKIE_NAMES.access] ||
    null
  );
}

async function isSocketOriginAllowed({ req, appId }) {
  const originHeader = getHeader(req, "origin");
  if (!originHeader) {
    return true;
  }

  const sourceOrigin = normalizeOriginValue(originHeader);
  if (!sourceOrigin) {
    return false;
  }

  const registry = {
    origins: new Set(),
    domains: new Set(),
  };

  const [applicationRows] = await pool.execute(
    `SELECT primary_base_url, allowed_origins_json
     FROM Applications
     WHERE app_id = ?
     LIMIT 1`,
    [appId]
  );

  const application = applicationRows[0] || null;
  const primaryOrigin = normalizeBaseUrlOrigin(application?.primary_base_url);
  if (primaryOrigin) {
    registry.origins.add(primaryOrigin.origin);
  }

  for (const item of parseJsonArray(application?.allowed_origins_json)) {
    const originValue = typeof item === "string" ? item : item?.origin || item?.allowed_origin || item?.allowedOrigin || null;
    const normalized = normalizeBaseUrlOrigin(originValue);
    if (normalized) {
      registry.origins.add(normalized.origin);
    }
  }

  const [originRows] = await pool.execute(
    `SELECT allowed_origin
     FROM ApplicationAllowedOrigins
     WHERE app_id = ?
       AND status = 'active'`,
    [appId]
  );

  for (const row of originRows) {
    const normalized = normalizeBaseUrlOrigin(row.allowed_origin);
    if (normalized) {
      registry.origins.add(normalized.origin);
    }
  }

  const [domainRows] = await pool.execute(
    `SELECT domain
     FROM ApplicationDomains
     WHERE app_id = ?
       AND status = 'active'`,
    [appId]
  );

  for (const row of domainRows) {
    const domain = normalizeRegisteredDomain(row.domain);
    if (domain) {
      registry.domains.add(domain);
    }
  }

  if (registry.origins.has(sourceOrigin.origin)) {
    return true;
  }

  if (sourceOrigin.protocol !== "https:" || sourceOrigin.port) {
    return false;
  }

  for (const domain of registry.domains) {
    if (hostMatchesRegisteredDomain(sourceOrigin.hostname, domain)) {
      return true;
    }
  }

  return false;
}

async function authenticateAccessSocket(req, token) {
  if (!token) {
    return null;
  }

  const decoded = await verifyAccessToken(token);
  const [sessions] = await pool.execute(
    `SELECT s.session_id, s.public_session_id, s.status, s.expires_at, s.tenant_role_id,
            s.user_role, s.user_id, s.tenant_id, s.app_id,
            a.status AS app_status, a.setup_status AS app_setup_status, a.service_status AS app_service_status
     FROM Sessions s
     LEFT JOIN Applications a ON a.app_id = s.app_id
     INNER JOIN IssuedTokens it ON it.session_id = s.session_id AND it.jti = ? AND it.status = 'active'
     WHERE (s.public_session_id = ? OR s.session_id = ?)
       AND s.user_role = ?
     LIMIT 1`,
    [
      decoded.jti,
      decoded.publicSessionId || decoded.public_session_id || null,
      decoded.sessionId || decoded.session_id || null,
      decoded.role,
    ]
  );

  const session = sessions[0] || null;
  if (!session || session.status !== "active") {
    return null;
  }

  if (session.expires_at && new Date(session.expires_at).getTime() <= Date.now()) {
    return null;
  }

  if (session.app_status && session.app_status !== "active") {
    return null;
  }

  if (session.app_setup_status && session.app_setup_status !== "active") {
    return null;
  }

  if (session.app_service_status && session.app_service_status !== "active") {
    return null;
  }

  if (!(await isSocketOriginAllowed({ req, appId: session.app_id }))) {
    return null;
  }

  return {
    scope: "session",
    tenantId: session.tenant_id,
    appId: session.app_id,
    userRole: session.user_role,
    userId: session.user_id,
    publicSessionId: session.public_session_id,
  };
}

async function findApplicationApiKey(apiKeyId) {
  const [rows] = await pool.execute(
    `SELECT ak.api_key_record_id, ak.api_key_id, ak.tenant_id, ak.app_id, ak.api_key_secret_hash,
            ak.status, a.status AS app_status, a.setup_status AS app_setup_status,
            a.service_status AS app_service_status
     FROM ApplicationApiKeys ak
     INNER JOIN Applications a ON a.app_id = ak.app_id
     WHERE ak.api_key_id = ?
     LIMIT 1`,
    [apiKeyId]
  );

  if (rows[0]) {
    return rows[0];
  }

  const [primaryRows] = await pool.execute(
    `SELECT NULL AS api_key_record_id, a.client_id AS api_key_id, a.tenant_id, a.app_id,
            a.client_secret_hash AS api_key_secret_hash, 'active' AS status,
            a.status AS app_status, a.setup_status AS app_setup_status,
            a.service_status AS app_service_status
     FROM Applications a
     WHERE a.client_id = ?
     LIMIT 1`,
    [apiKeyId]
  );

  return primaryRows[0] || null;
}

async function authenticateApiKeySocket(req, url) {
  const basic = parseBasicAuth(getHeader(req, "authorization") || "");
  const apiKeyId =
    getHeader(req, "x-api-key-id") ||
    getHeader(req, "x-nexera-api-key-id") ||
    url.searchParams.get("apiKeyId") ||
    url.searchParams.get("api_key_id") ||
    basic.id ||
    null;
  const apiKeySecret =
    getHeader(req, "x-api-key-secret") ||
    getHeader(req, "x-nexera-api-key-secret") ||
    url.searchParams.get("apiKeySecret") ||
    url.searchParams.get("api_key_secret") ||
    basic.secret ||
    null;

  if (!apiKeyId || !apiKeySecret) {
    return null;
  }

  const row = await findApplicationApiKey(apiKeyId);
  if (!row || row.status !== "active" || !row.api_key_secret_hash) {
    return null;
  }

  if (row.app_status !== "active" || row.app_setup_status !== "active" || row.app_service_status !== "active") {
    return null;
  }

  const valid = await bcrypt.compare(apiKeySecret, row.api_key_secret_hash);
  if (!valid) {
    return null;
  }

  if (!(await isSocketOriginAllowed({ req, appId: row.app_id }))) {
    return null;
  }

  return {
    scope: "application",
    tenantId: row.tenant_id,
    appId: row.app_id,
    apiKeyId: row.api_key_id,
  };
}

async function authenticateSocket(req, url) {
  const accessToken = getBearerToken(req, url);
  if (accessToken) {
    const sessionAuth = await authenticateAccessSocket(req, accessToken);
    if (sessionAuth) {
      return sessionAuth;
    }
  }

  return authenticateApiKeySocket(req, url);
}

function writeHttpError(socket, statusCode, message) {
  socket.write(
    [
      `HTTP/1.1 ${statusCode} ${message}`,
      "Connection: close",
      "Content-Length: 0",
      "",
      "",
    ].join("\r\n")
  );
  socket.destroy();
}

function acceptHandshake(req, socket) {
  const key = getHeader(req, "sec-websocket-key");
  const version = getHeader(req, "sec-websocket-version");

  if (!key || version !== "13") {
    writeHttpError(socket, 400, "Bad Request");
    return false;
  }

  const accept = crypto.createHash("sha1").update(`${key}${WEBSOCKET_GUID}`).digest("base64");
  socket.write(
    [
      "HTTP/1.1 101 Switching Protocols",
      "Upgrade: websocket",
      "Connection: Upgrade",
      `Sec-WebSocket-Accept: ${accept}`,
      "",
      "",
    ].join("\r\n")
  );

  return true;
}

function encodeFrame(payload, opcode = 0x1) {
  const data = Buffer.isBuffer(payload) ? payload : Buffer.from(String(payload), "utf8");
  let header;

  if (data.length < 126) {
    header = Buffer.from([0x80 | opcode, data.length]);
  } else if (data.length < 65536) {
    header = Buffer.alloc(4);
    header[0] = 0x80 | opcode;
    header[1] = 126;
    header.writeUInt16BE(data.length, 2);
  } else {
    header = Buffer.alloc(10);
    header[0] = 0x80 | opcode;
    header[1] = 127;
    header.writeBigUInt64BE(BigInt(data.length), 2);
  }

  return Buffer.concat([header, data]);
}

function decodeFrames(buffer) {
  const frames = [];
  let offset = 0;

  while (offset + 2 <= buffer.length) {
    const first = buffer[offset];
    const second = buffer[offset + 1];
    const opcode = first & 0x0f;
    const masked = Boolean(second & 0x80);
    let length = second & 0x7f;
    let headerLength = 2;

    if (length === 126) {
      if (offset + 4 > buffer.length) break;
      length = buffer.readUInt16BE(offset + 2);
      headerLength = 4;
    } else if (length === 127) {
      if (offset + 10 > buffer.length) break;
      const bigLength = buffer.readBigUInt64BE(offset + 2);
      if (bigLength > BigInt(MAX_MESSAGE_BYTES)) {
        throw new Error("WebSocket message is too large.");
      }
      length = Number(bigLength);
      headerLength = 10;
    }

    const maskLength = masked ? 4 : 0;
    const frameLength = headerLength + maskLength + length;
    if (offset + frameLength > buffer.length) {
      break;
    }

    let payload = buffer.slice(offset + headerLength + maskLength, offset + frameLength);
    if (masked) {
      const mask = buffer.slice(offset + headerLength, offset + headerLength + 4);
      payload = Buffer.from(payload.map((byte, index) => byte ^ mask[index % 4]));
    }

    frames.push({ opcode, payload });
    offset += frameLength;
  }

  return {
    frames,
    remaining: buffer.slice(offset),
  };
}

function sendJson(client, type, data = {}) {
  if (client.socket.destroyed) {
    return;
  }

  client.socket.write(
    encodeFrame(
      JSON.stringify({
        type,
        data,
      })
    )
  );
}

function closeClient(client) {
  clients.delete(client);
  if (!client.socket.destroyed) {
    try {
      client.socket.write(encodeFrame(Buffer.alloc(0), 0x8));
    } catch (error) {
      // Socket is already closing.
    }
    client.socket.destroy();
  }
}

async function handleClientMessage(client, payload) {
  let message;
  try {
    message = JSON.parse(payload.toString("utf8"));
  } catch (error) {
    sendJson(client, "realtime.error", { error: "Invalid JSON message." });
    return;
  }

  const type = String(message.type || "").trim();
  if (type === "ping") {
    sendJson(client, "pong", { now: new Date().toISOString() });
    return;
  }

  if (type === "replay") {
    try {
      const { listEventsForRealtimeClient } = require("./authEventService");
      const events = await listEventsForRealtimeClient(client, {
        lastEventId: message.lastEventId || message.last_event_id || null,
        limit: message.limit || 50,
      });
      sendJson(client, "realtime.replay", { events: events.map(serializeRealtimeEvent) });
    } catch (error) {
      sendJson(client, "realtime.error", { error: "Unable to replay events." });
    }
    return;
  }

  sendJson(client, "realtime.error", { error: "Unsupported realtime message type." });
}

function serializeRealtimeEvent(event) {
  return {
    id: event.publicEventId,
    type: event.eventType,
    source: event.source,
    occurredAt: event.occurredAt,
    createdAt: event.createdAt,
    endpoint: event.endpointMethod || event.endpointPath
      ? {
          method: event.endpointMethod,
          path: event.endpointPath,
          statusCode: event.statusCode,
          success: event.success,
        }
      : null,
    data: event.meta || {},
  };
}

function clientCanReceiveEvent(client, event) {
  if (!client || !event) {
    return false;
  }

  if (String(client.tenantId || "") !== String(event.tenantId || "")) {
    return false;
  }

  if (String(client.appId || "") !== String(event.appId || "")) {
    return false;
  }

  if (client.scope === "application") {
    return true;
  }

  if (event.publicSessionId && client.publicSessionId && event.publicSessionId === client.publicSessionId) {
    return true;
  }

  return (
    event.actorRole &&
    event.actorId &&
    String(event.actorRole) === String(client.userRole) &&
    String(event.actorId) === String(client.userId)
  );
}

function publishAuthEvent(event) {
  for (const client of clients) {
    if (clientCanReceiveEvent(client, event)) {
      sendJson(client, "auth.event", serializeRealtimeEvent(event));
    }
  }
}

async function handleUpgrade(req, socket) {
  let url;
  try {
    const host = getHeader(req, "host") || "localhost";
    url = new URL(req.url, `http://${host}`);
  } catch (error) {
    writeHttpError(socket, 400, "Bad Request");
    return;
  }

  if (url.pathname !== SOCKET_PATH) {
    return;
  }

  const ipAddress = getRemoteAddress(req);
  const upgradeRate = consumeWindowBucket(
    upgradeBuckets,
    ipAddress,
    MAX_UPGRADES_PER_WINDOW,
    UPGRADE_WINDOW_MS
  );
  if (!upgradeRate.allowed) {
    writeHttpError(socket, 429, "Too Many Requests");
    return;
  }

  let auth;
  try {
    auth = await authenticateSocket(req, url);
  } catch (error) {
    recordOperationalEvent("api_error", {
      source: "realtime_socket_auth",
      reason: error?.message || "realtime_socket_auth_failed",
    });
  }

  if (!auth) {
    writeHttpError(socket, 401, "Unauthorized");
    return;
  }

  if (countClientsForIp(ipAddress) >= MAX_CONNECTIONS_PER_IP) {
    writeHttpError(socket, 429, "Too Many Requests");
    return;
  }

  if (!acceptHandshake(req, socket)) {
    return;
  }

  const client = {
    id: crypto.randomUUID(),
    socket,
    buffer: Buffer.alloc(0),
    connectedAt: new Date(),
    ipAddress,
    messageWindowStart: Date.now(),
    messageCount: 0,
    ...auth,
  };

  clients.add(client);
  sendJson(client, "realtime.connected", {
    clientId: client.id,
    scope: client.scope,
    redis: {
      enabled: false,
      mode: "bypassed",
    },
  });

  socket.on("data", async (chunk) => {
    try {
      client.buffer = Buffer.concat([client.buffer, chunk]);
      if (client.buffer.length > MAX_MESSAGE_BYTES) {
        closeClient(client);
        return;
      }

      const decoded = decodeFrames(client.buffer);
      client.buffer = decoded.remaining;

      for (const frame of decoded.frames) {
        if (frame.opcode === 0x8) {
          closeClient(client);
          return;
        }

        if (frame.opcode === 0x1 || frame.opcode === 0x9) {
          const messageRate = consumeClientMessage(client);
          if (!messageRate.allowed) {
            sendJson(client, "realtime.error", {
              error: "Too many realtime messages. Please reconnect after the rate-limit window.",
              retryAfterSeconds: messageRate.retryAfterSeconds,
            });
            closeClient(client);
            return;
          }
        }

        if (frame.opcode === 0x9) {
          socket.write(encodeFrame(frame.payload, 0xA));
          continue;
        }

        if (frame.opcode === 0x1) {
          await handleClientMessage(client, frame.payload);
        }
      }
    } catch (error) {
      sendJson(client, "realtime.error", { error: "Realtime socket error." });
      closeClient(client);
    }
  });

  socket.on("close", () => {
    clients.delete(client);
  });

  socket.on("error", () => {
    clients.delete(client);
  });
}

function attachRealtimeServer(server, allowUpgrade = () => true) {
  if (!server || attachedServer === server) {
    return;
  }

  attachedServer = server;
  server.on("upgrade", (req, socket) => {
    if (!allowUpgrade(req)) {
      socket.destroy();
      return;
    }

    let pathname = "";
    try {
      pathname = new URL(req.url, `http://${getHeader(req, "host") || "localhost"}`).pathname;
    } catch (error) {
      socket.destroy();
      return;
    }

    if (pathname !== SOCKET_PATH) {
      socket.destroy();
      return;
    }

    handleUpgrade(req, socket).catch((error) => {
      recordOperationalEvent("api_error", {
        source: "realtime_socket_upgrade",
        reason: error?.message || "realtime_socket_upgrade_failed",
      });
      socket.destroy();
    });
  });

  if (!heartbeatTimer) {
    heartbeatTimer = setInterval(() => {
      for (const client of clients) {
        sendJson(client, "realtime.heartbeat", { now: new Date().toISOString() });
      }
    }, HEARTBEAT_INTERVAL_MS);

    if (heartbeatTimer.unref) {
      heartbeatTimer.unref();
    }
  }
}

function closeRealtimeServer() {
  if (heartbeatTimer) {
    clearInterval(heartbeatTimer);
    heartbeatTimer = null;
  }

  for (const client of Array.from(clients)) {
    closeClient(client);
  }

  upgradeBuckets.clear();
  attachedServer = null;
}

module.exports = {
  SOCKET_PATH,
  attachRealtimeServer,
  closeRealtimeServer,
  consumeClientMessage,
  consumeWindowBucket,
  getRemoteAddress,
  parsePositiveInteger,
  publishAuthEvent,
};
