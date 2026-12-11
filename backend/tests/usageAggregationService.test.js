const test = require("node:test");
const assert = require("node:assert/strict");
const pool = require("../config/db");
const { buildAuthUsageIdempotencyKey } = require("../services/usageEventService");
const { processUsageEventBatch } = require("../services/usageAggregationService");

test("the usage worker counts successful auth once per tenant, app, role, user, and month", async (t) => {
  const successfulEvents = [
    "tenant_user.login_password",
    "tenant_user.login_otp",
    "tenant_user.login_passkey",
    "tenant_user.login_google",
    "tenant_user.login_apple",
    "tenant_user.login_facebook",
    "tenant_user.signup_completed",
    "tenant_user.signup_verified",
    "auth.tenant_login_success",
    "auth.refresh_continued",
  ];
  const events = successfulEvents.map((event_type, index) => ({
    usage_event_id: index + 1,
    tenant_id: 3,
    app_id: 42,
    tenant_role_id: 9,
    tenant_user_id: 7 + index,
    event_type,
    billing_year: 2026,
    billing_month: 12,
    occurred_at: new Date("2026-12-11T12:00:00.000Z"),
  }));
  const firstLogin = events[0];
  events.push(
    { ...firstLogin, usage_event_id: 11, event_type: "tenant_user.login_google" },
    { ...firstLogin, usage_event_id: 12, tenant_role_id: 10 },
    { ...firstLogin, usage_event_id: 13, app_id: 43 },
    { ...firstLogin, usage_event_id: 14, tenant_user_id: 17, event_type: "auth.login_failed" },
    { ...firstLogin, usage_event_id: 15, tenant_user_id: 17, event_type: "endpoint.request", endpoint_key: "/profile" },
    { ...firstLogin, usage_event_id: 16, tenant_user_id: null },
  );

  const identities = new Set();
  const roleIncrementScopes = [];
  t.mock.method(pool, "getConnection", async () => ({
    async beginTransaction() {},
    async execute(sql, parameters) {
      if (sql.includes("INSERT IGNORE INTO RoleMonthlyActiveUsers")) {
        const key = parameters.slice(0, 6).join(":");
        const newIdentity = !identities.has(key);
        identities.add(key);
        return [{ affectedRows: Number(newIdentity) }];
      }
      if (sql.includes("INSERT INTO RoleMonthlyUsage")) {
        roleIncrementScopes.push(parameters.slice(0, 3));
        return [{ affectedRows: 1 }];
      }
      assert.match(sql, /UPDATE RoleMonthlyActiveUsers|INSERT INTO EndpointUsageCounters/);
      return [{ affectedRows: 1 }];
    },
    async query(sql, parameters) {
      if (sql.includes("FROM UsageEvents")) {
        assert.match(sql, /created_via_test_credentials = 0/);
        assert.match(sql, /LIMIT \?$/);
        assert.deepEqual(parameters, [events.length]);
        return [events];
      }
      assert.match(sql, /UPDATE UsageEvents/);
      assert.deepEqual(parameters, [events.map((event) => event.usage_event_id)]);
    },
    async commit() {},
    async rollback() {},
    release() {},
  }));

  const result = await processUsageEventBatch(events.length);
  assert.equal(result.processedEvents, 16);
  assert.equal(result.activeUsers, 12);
  assert.equal(result.endpointEvents, 1);
  assert.deepEqual(roleIncrementScopes.slice(-2), [[3, 42, 10], [3, 43, 9]]);
});

test("an auth event can be recorded after an earlier event took the old monthly key", () => {
  const scope = { tenantId: 3, appId: 42, tenantRoleId: 9, tenantUserId: 7 };
  const key = buildAuthUsageIdempotencyKey({ ...scope, occurredAt: new Date("2026-12-11T12:00:00.000Z") });

  assert.notEqual(key, "auth:3:42:9:7:2026:12");
  assert.equal(key, buildAuthUsageIdempotencyKey({ ...scope, occurredAt: new Date("2026-12-30T12:00:00.000Z") }));
});
