const assert = require("node:assert/strict");
const { createHash } = require("node:crypto");
const { setImmediate: flushMail } = require("node:timers/promises");
const test = require("node:test");
const { createKeynivoAccountDeletionService } = require("../modules/keynivo/accountDeletionService");

const email = "account@example.com";
const userId = "41";
const otherUserId = "67";
const publicUserId = `keynivo_user_${"a".repeat(32)}`;
const otherPublicUserId = `keynivo_user_${"b".repeat(32)}`;
const token = (number) => Buffer.alloc(32, number).toString("base64url");
const hash = (value) => createHash("sha256").update(value).digest("hex");
const invalidCode = { code: "invalid_deletion_code" };

function fixture({ statusEnabled = false, directEnabled = false, mail = true } = {}) {
  const users = new Map([
    [userId, { id: userId, email, public_user_id: publicUserId }],
    [otherUserId, { id: otherUserId, email: "other@example.com", public_user_id: otherPublicUserId }],
  ]);
  const requests = new Map();
  const sessions = new Map([[hash(token(1)), { user_id: userId }], [hash(token(2)), { user_id: userId }],
    [hash(token(3)), { user_id: otherUserId }]]);
  const messages = [];
  const fences = [];
  const fenceTimes = new Map();
  const erasedFlows = [];
  let transactionActive = false;
  let transactionFences = 0;
  let rejectDelete = false;
  let revokeOnLock = false;
  let now = Date.now();
  const rows = (record) => [record ? [record] : []];
  const connection = {
    async beginTransaction() {
      assert.equal(transactionActive, false);
      transactionActive = true;
      transactionFences = fences.length;
    },
    async commit() { assert.equal(transactionActive, true); transactionActive = false; },
    async rollback() {
      assert.equal(transactionActive, true);
      transactionActive = false;
      for (const entry of fences.splice(transactionFences)) fenceTimes.delete(entry.toString("hex"));
    },
    async execute(statement, params) {
      const sql = statement.trim().replace(/\s+/g, " ");
      const [first, second, third, fourth] = params;
      if (sql.startsWith("DELETE FROM KeynivoDeletionFences")) {
        assert.equal(transactionActive, false);
        assert.equal(first, -10);
        assert.match(sql, /LIMIT 100$/);
        return [{ affectedRows: 0 }];
      }
      if (sql.startsWith("SELECT 1 AS confirmed FROM KeynivoDeletionFences")) {
        assert.equal(second, -10);
        assert.equal(sql.endsWith("FOR UPDATE"), transactionActive);
        return rows(fenceTimes.get(first.toString("hex")) > now + second * 60_000 ? { confirmed: 1 } : null);
      }
      assert.ok(transactionActive);
      assert.doesNotMatch(sql, /TenantUsers|DELETE FROM NexeraUsers/);
      if (sql.startsWith("SELECT user_id FROM KeynivoSessions")) {
        const identifier = first.toString("hex");
        if (revokeOnLock && sql.endsWith("FOR UPDATE")) sessions.delete(identifier);
        return rows(sessions.get(identifier));
      }
      if (sql.startsWith("SELECT id, email, public_user_id FROM KeynivoUsers WHERE id")) return rows(users.get(first));
      if (sql.startsWith("SELECT id, email FROM KeynivoUsers WHERE email")) {
        return rows([...users.values()].find((user) => user.email === first));
      }
      if (sql.startsWith("DELETE FROM KeynivoDeletionRequests")) {
        for (const [key, row] of requests) {
          if (row.user_id === first && row.created_at <= now + second * 60_000) requests.delete(key);
        }
      } else if (sql.startsWith("SELECT COUNT(*) AS sends")) {
        const relevant = [...requests.values()].filter((row) => row.user_id === second && Number(row.session_hash === null) === third);
        return rows({ sends: relevant.length, in_cooldown: Number(relevant.some((row) => row.created_at > now + first * 1000)) });
      } else if (sql.startsWith("INSERT INTO KeynivoDeletionRequests")) {
        requests.set(first.toString("hex"), { user_id: second, session_hash: third, failed_attempts: 0,
          created_at: now, expires_at: now + fourth * 60_000 });
      } else if (sql.startsWith("SELECT user_id FROM KeynivoDeletionRequests")) {
        return rows(requests.get(first.toString("hex")));
      } else if (sql.startsWith("SELECT session_hash, failed_attempts")) {
        const row = requests.get(first.toString("hex"));
        return rows(row?.user_id === second && row.expires_at > now ? row : null);
      } else if (sql.startsWith("UPDATE KeynivoDeletionRequests SET failed_attempts")) {
        requests.get(first.toString("hex")).failed_attempts++;
      } else if (sql.startsWith("SELECT provider, provider_subject FROM KeynivoSocialIdentities")) {
        assert.equal(first, userId);
        return [[{ provider: "apple", provider_subject: "apple-fixture-subject" }]];
      } else if (sql.startsWith("INSERT INTO KeynivoDeletionFences")) {
        assert.ok(Buffer.isBuffer(first) && first.length === 32);
        fences.push(first);
        fenceTimes.set(first.toString("hex"), now);
      } else if (sql.startsWith("DELETE FROM KeynivoSocialFlows")) {
        erasedFlows.push(params);
      } else if (sql === "DELETE FROM KeynivoUsers WHERE id = ?") {
        if (rejectDelete) throw new Error("Fixture deletion failed.");
        const deleted = users.delete(first);
        for (const [identifier, session] of sessions) {
          if (session.user_id === first) sessions.delete(identifier);
        }
        for (const [identifier, request] of requests) {
          if (request.user_id === first) requests.delete(identifier);
        }
        return [{ affectedRows: Number(deleted) }];
      } else assert.fail(`Unexpected SQL in deletion fixture: ${sql}`);
      return [{ affectedRows: 1 }];
    },
  };
  const service = createKeynivoAccountDeletionService({
    withConnection: (operation) => operation(connection),
    secret: "keynivo unit fixture secret at least 32 bytes",
    sendCode: mail ? async (recipient, code, lifetimeMinutes) => { messages.push({ recipient, code, lifetimeMinutes }); } : null,
    statusEnabled, directEnabled,
  });
  return {
    service, users, requests, messages, sessions, fences, erasedFlows,
    advanceMs: (milliseconds) => { now += milliseconds; },
    failDeletion: (fail) => { rejectDelete = fail; },
    revokeBeforeSessionLock: () => { revokeOnLock = true; },
  };
}

test("web deletion starts generically, sends only to the verified address and removes exactly the verified account", async () => {
  const { service, users, requests, messages, sessions, fences, erasedFlows } = fixture();
  const absent = await service.start({ email: "absent@example.com" });
  const real = await service.start({ email: " ACCOUNT@example.com " });
  const throttled = await service.start({ email });
  for (const reply of [absent, real, throttled]) {
    assert.deepEqual(Object.keys(reply), ["challenge"]);
    assert.match(reply.challenge, /^[A-Za-z0-9_-]{43}$/);
  }
  assert.equal(messages.length, 0);
  await flushMail();
  assert.equal(messages.length, 1);
  const [{ recipient, code, lifetimeMinutes }] = messages;
  assert.equal(lifetimeMinutes, 10);
  assert.equal(recipient, email);
  assert.match(code, /^\d{6}$/);
  assert.deepEqual([...requests.keys()], [hash(real.challenge)]);
  await assert.rejects(service.confirm({ ...absent, code }), invalidCode);
  await assert.rejects(service.confirm({ ...throttled, code }), invalidCode);
  await assert.rejects(service.confirm({ ...real, code }, `Bearer ${token(1)}`), invalidCode);
  assert.equal(users.size, 2);

  await service.confirm({ ...real, code });
  assert.deepEqual([...users.keys()], [otherUserId]);
  assert.deepEqual([...sessions.keys()], [hash(token(3))]);
  assert.equal(requests.size, 0);
  assert.equal(fences.length, 2);
  assert.deepEqual(erasedFlows, [[email, "apple", "apple-fixture-subject"]]);
  await assert.rejects(service.confirm({ ...real, code }), invalidCode);
});

test("mobile challenges bind to their originating session and ignore a supplied email", async () => {
  const { service, users, messages, sessions } = fixture();
  const mobile = `Bearer ${token(1)}`;
  const start = await service.start({ email: "other@example.com" }, mobile);
  await flushMail();
  const [{ recipient, code }] = messages;
  assert.equal(recipient, email);
  await assert.rejects(service.start({}, mobile), { code: "rate_limited" });
  for (const authorization of [undefined, `Bearer ${token(2)}`, `Bearer ${token(3)}`]) {
    await assert.rejects(service.confirm({ ...start, code }, authorization), invalidCode);
  }
  sessions.delete(hash(token(1)));
  await assert.rejects(service.confirm({ ...start, code }, mobile), invalidCode);
  assert.ok(users.has(userId));
  await assert.rejects(service.start({ email }, "Bearer broken"), { code: "invalid_session" });
});

test("account deletion expires and refuses the right code after five failed attempts", async () => {
  const { service, messages, users, advanceMs } = fixture();
  const first = await service.start({ email });
  await flushMail();
  const code = messages[0].code;
  for (let i = 0; i < 5; i++) {
    await assert.rejects(service.confirm({ ...first, code: code === "000000" ? "000001" : "000000" }), invalidCode);
  }
  await assert.rejects(service.confirm({ ...first, code }), invalidCode);
  assert.ok(users.has(userId));
  advanceMs(61_000);
  const second = await service.start({ email });
  await flushMail();
  advanceMs(600_000);
  await assert.rejects(service.confirm({ ...second, code: messages[1].code }), invalidCode);
  assert.ok(users.has(userId));
});

test("the mobile deletion receipt survives revocation and belongs only to the exact challenge and bearer", async () => {
  assert.equal(fixture().service.status, undefined);
  const { service, messages, sessions, advanceMs } = fixture({ statusEnabled: true });
  const mobile = `Bearer ${token(1)}`;
  const challenge = await service.start({}, mobile);
  await flushMail();
  const [{ code }] = messages;
  const wrongCode = code === "000000" ? "000001" : "000000";
  await assert.rejects(service.confirm({ ...challenge, code: wrongCode }, mobile), invalidCode);
  assert.deepEqual(await service.status(challenge, mobile), { deleted: false });
  await service.confirm({ ...challenge, code }, mobile);
  assert.equal(sessions.has(hash(token(1))), false);
  assert.deepEqual(await service.status(challenge, mobile), { deleted: true });
  assert.deepEqual(await service.status(challenge, `Bearer ${token(2)}`), { deleted: false });
  assert.deepEqual(await service.status({ challenge: token(123) }, mobile), { deleted: false });
  await assert.rejects(service.status(challenge), { code: "invalid_session" });
  advanceMs(600_000);
  assert.deepEqual(await service.status(challenge, mobile), { deleted: false });
});

test("direct deletion requires exact account confirmation and an active session without sending mail", async () => {
  const { service, users, messages, sessions, fences, revokeBeforeSessionLock } = fixture({ directEnabled: true });
  const input = { userId: publicUserId, challenge: token(10), confirmed: true };
  const mobile = `Bearer ${token(1)}`;
  for (const overrides of [
    { confirmed: false }, { confirmed: "true" }, { userId }, { challenge: `${input.challenge}\n` },
    { challenge: `${input.challenge.slice(0, -1)}B` },
  ]) {
    await assert.rejects(service.direct({ ...input, ...overrides }, mobile), { code: "invalid_request" });
  }
  for (const bearer of [undefined, "Bearer broken", `Bearer ${token(3)}`, `Bearer ${token(4)}`]) {
    await assert.rejects(service.direct(input, bearer), { code: "invalid_session" });
  }
  await assert.rejects(service.direct({ ...input, userId: otherPublicUserId }, mobile), { code: "invalid_session" });
  revokeBeforeSessionLock();
  await assert.rejects(service.direct(input, mobile), { code: "invalid_session" });
  assert.equal(users.size, 2);
  assert.equal(sessions.has(hash(token(1))), false);
  assert.equal(fences.length, 0);
  await flushMail();
  assert.equal(messages.length, 0);
});

test("direct receipts roll back with a failed deletion and allow only exact retries after the session is removed", async () => {
  const { service, users, sessions, fences, failDeletion, advanceMs } = fixture({ directEnabled: true, mail: false });
  const input = { userId: publicUserId, challenge: token(10), confirmed: true };
  const mobile = `Bearer ${token(1)}`;
  assert.equal(service.start, undefined);
  assert.equal(service.confirm, undefined);
  failDeletion(true);
  await assert.rejects(service.direct(input, mobile), /Fixture deletion failed/);
  assert.deepEqual(await service.status(input, mobile), { deleted: false });
  assert.equal(fences.length, 0);
  assert.equal(users.size, 2);

  failDeletion(false);
  await service.direct(input, mobile);
  assert.deepEqual([...users.keys()], [otherUserId]);
  assert.deepEqual([...sessions.keys()], [hash(token(3))]);
  assert.deepEqual(await service.status(input, mobile), { deleted: true });
  await service.direct(input, mobile);
  assert.equal(fences.length, 4);
  await assert.rejects(service.direct({ ...input, userId: otherPublicUserId }, mobile), { code: "invalid_session" });
  await assert.rejects(service.direct({ ...input, challenge: token(11) }, mobile), { code: "invalid_session" });
  const otherBearer = `Bearer ${token(2)}`;
  assert.deepEqual(await service.status(input, otherBearer), { deleted: false });
  await assert.rejects(service.direct(input, otherBearer), { code: "invalid_session" });
  advanceMs(600_000);
  assert.deepEqual(await service.status(input, mobile), { deleted: false });
  await assert.rejects(service.direct(input, mobile), { code: "invalid_session" });
});
