const test = require("node:test");
const assert = require("node:assert/strict");
const pool = require("../config/db");
const {
  checkRevocation,
  listRevocationEvents,
  mapTenantStatusToRevocationEventType,
  mapUserStatusToRevocationEventType,
  normalizeRevocationReasonForRefreshToken,
  normalizeRevocationReasonForSession,
} = require("../services/revocationService");

async function withMockPool(handler, fn, method = "execute") {
  const original = pool[method];
  pool[method] = handler;
  try {
    return await fn();
  } finally {
    pool[method] = original;
  }
}

function eventRow(overrides = {}) {
  return {
    revocation_event_id: 10,
    tenant_id: 3,
    app_id: 42,
    tenant_role_id: 9,
    tenant_user_id: 7,
    session_id: 55,
    public_session_id: "nexera_session_2f4c9d8a7b6e41f0a5c3d2e1f9b8a7c6",
    refresh_token_family: "session:55",
    jti: "jti-token",
    event_type: "user_banned",
    reason_code: "user_banned",
    reason_detail: "policy",
    occurred_at: new Date("2026-05-19T00:00:00.000Z"),
    created_at: new Date("2026-05-19T00:00:01.000Z"),
    meta_json: JSON.stringify({ source: "test" }),
    ...overrides,
  };
}

test("revocation feed maps cursor polling rows without exposing token secrets", async () => {
  await withMockPool(async (sql, parameters) => {
    assert.match(sql, /FROM RevocationEvents/);
    assert.match(sql, /LIMIT \?$/);
    assert.deepEqual(parameters, [3, 42, 9, 10]);
    return [[eventRow(), eventRow({ revocation_event_id: 11, event_type: "app_disabled" })]];
  }, async () => {
    const feed = await listRevocationEvents({
      tenantId: 3,
      appId: 42,
      cursor: 9,
      limit: 10,
    });

    assert.equal(feed.items.length, 2);
    assert.equal(feed.next_cursor, "rev_MTE");
    assert.equal(feed.items[0].eventType, "user_banned");
    assert.equal(feed.items[0].tenantId, undefined);
    assert.equal(feed.items[0].appId, undefined);
    assert.equal(feed.items[0].sessionId, undefined);
    assert.equal(feed.items[0].revocationEventId, undefined);
    assert.equal(feed.items[0].refreshTokenFamily, undefined);
    assert.equal(feed.items[0].publicSessionId, "nexera_session_2f4c9d8a7b6e41f0a5c3d2e1f9b8a7c6");
    assert.match(feed.items[0].cursor, /^rev_/);
    assert.equal(feed.items[0].meta.source, "test");
    assert.equal(JSON.stringify(feed).includes("refresh_token"), false);
  }, "query");
});

test("single revocation checks match token jti, session, user, app, and tenant scoped events", async () => {
  const issuedToken = {
    jti: "jti-token",
    tenant_id: 3,
    app_id: 42,
    tenant_role_id: 9,
    tenant_user_id: 7,
    session_id: 55,
    issued_at: new Date("2026-05-18T00:00:00.000Z"),
  };

  await withMockPool(async (sql) => {
    if (sql.includes("FROM IssuedTokens")) {
      return [[issuedToken]];
    }

    if (sql.includes("FROM TenantUsers")) {
      return [[{ tenant_user_id: 7 }]];
    }

    if (sql.includes("FROM RevocationEvents")) {
      return [[eventRow()]];
    }

    return [{ affectedRows: 1 }];
  }, async () => {
    const result = await checkRevocation({
      tenantId: 3,
      appId: 42,
      jti: "jti-token",
      sub: "nexera_user_2f4c9d8a7b6e41f0a5c3d2e1f9b8a7c6",
    });

    assert.equal(result.revoked, true);
    assert.equal(result.reason, "user_banned");
    assert.equal(result.cache_ttl_seconds, 0);
    assert.equal(result.event.jti, "jti-token");
  });
});

test("token revocation checks do not match old refresh-family events by user id only", async () => {
  const issuedToken = {
    jti: "fresh-jti",
    tenant_id: 3,
    app_id: 42,
    tenant_role_id: 9,
    tenant_user_id: 7,
    session_id: 55,
    issued_at: new Date("2026-05-18T00:00:00.000Z"),
  };
  const revocationQueries = [];

  await withMockPool(async (sql, params = []) => {
    if (sql.includes("FROM IssuedTokens")) {
      return [[issuedToken]];
    }

    if (sql.includes("FROM TenantUsers")) {
      return [[{ tenant_user_id: 7 }]];
    }

    if (sql.includes("FROM Sessions")) {
      return [[{ session_id: 55 }]];
    }

    if (sql.includes("FROM RevocationEvents")) {
      revocationQueries.push({ sql, params });
      return [[]];
    }

    return [{ affectedRows: 1 }];
  }, async () => {
    const result = await checkRevocation({
      tenantId: 3,
      appId: 42,
      sessionId: "nexera_session_2f4c9d8a7b6e41f0a5c3d2e1f9b8a7c6",
      jti: "fresh-jti",
      sub: "nexera_user_2f4c9d8a7b6e41f0a5c3d2e1f9b8a7c6",
    });

    assert.equal(result.revoked, false);
    assert.equal(revocationQueries.length, 1);
    assert.match(revocationQueries[0].sql, /tenant_user_id = \? AND event_type IN/);
    assert.doesNotMatch(revocationQueries[0].sql, /OR tenant_user_id = \?/);
    assert.equal(revocationQueries[0].params.includes("refresh_family_revoked"), false);
    assert.equal(revocationQueries[0].params.includes("user_banned"), true);
  });
});

test("revocation reason/status helpers normalize ban, service-stop, and refresh-family cases", () => {
  assert.equal(mapUserStatusToRevocationEventType("banned"), "user_banned");
  assert.equal(mapTenantStatusToRevocationEventType("service_stopped"), "tenant_service_stopped");
  assert.equal(normalizeRevocationReasonForSession("billing_service_stop"), "billing_stop");
  assert.equal(normalizeRevocationReasonForRefreshToken("refresh_family_compromised"), "compromised");
});
