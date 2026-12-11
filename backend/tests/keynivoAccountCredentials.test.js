const assert = require("node:assert/strict");
const { setImmediate: flushMail } = require("node:timers/promises");
const test = require("node:test");
const bcrypt = require("bcryptjs");
const { createKeynivoAccountCredentialsService } = require("../modules/keynivo/accountCredentialsService");
const { createKeynivoAccountService, hashToken } = require("../modules/keynivo/accountService");

const token = (index) => Buffer.alloc(32, index).toString("base64url");
const hashKey = (value) => value.toString("hex");
const bearer = (index) => `Bearer ${token(index)}`;
const oldPassword = "an-old-password";
const nextPassword = "a-new-password";
const oldHash = bcrypt.hashSync(oldPassword, 4);
const oldEmail = "current@example.invalid";
const newEmail = "changed@example.invalid";
const invalidCode = { code: "invalid_verification_code" };

function fixture() {
  const user = {
    id: "41", public_user_id: `keynivo_user_${"a".repeat(32)}`, email: oldEmail, password_hash: oldHash,
    email_verified_at: true, display_name: "Original Name", has_google: 1,
  };
  const social = {
    id: "62", email: "social@example.invalid", password_hash: null, email_verified_at: true, has_apple: 1,
  };
  const users = [user, social];
  const sessions = new Map([1, 2, 3].map((index) => [hashKey(hashToken(token(index))), {
    user_id: index === 3 ? social.id : user.id, revoked_at: false,
  }]));
  const challenges = new Map();
  const mailed = [];
  const deletionRequests = new Set([user.id, social.id]);
  const revokedWatchSessions = [];
  let inTransaction = false;
  let beforeNextUserLock;
  let now = Date.now();

  const rows = (record) => [record ? [{ ...record }] : []];
  const connection = {
    async beginTransaction() { assert.equal(inTransaction, false); inTransaction = true; },
    async commit() { assert.equal(inTransaction, true); inTransaction = false; },
    async rollback() { assert.equal(inTransaction, true); inTransaction = false; },
    async execute(statement, params = []) {
      const sql = statement.trim().replace(/\s+/g, " ");
      const [first, second, third, fourth, fifth, sixth, seventh] = params;
      if (sql.includes("FOR UPDATE")) assert.ok(inTransaction);
      if (sql.startsWith("SELECT user_id FROM KeynivoSessions")) {
        const session = sessions.get(hashKey(first));
        return rows(session && !session.revoked_at ? session : null);
      }
      if (sql.includes("FROM KeynivoUsers u WHERE u.id = ?")) {
        if (sql.endsWith("FOR UPDATE")) {
          beforeNextUserLock?.();
          beforeNextUserLock = null;
        }
        return rows(users.find((row) => row.id === first));
      }
      if (sql.startsWith("SELECT id FROM KeynivoUsers WHERE email") || sql.includes("FROM KeynivoUsers u WHERE u.email = ?")) {
        return rows(users.find((row) => row.email === first && (!sql.includes("password_hash IS NOT NULL") || row.password_hash)));
      }
      if (sql.startsWith("DELETE FROM KeynivoCredentialChallenges")) {
        for (const [key, row] of challenges) if (row.created <= now + first * 60_000) challenges.delete(key);
        return [{ affectedRows: 0 }];
      }
      if (sql.startsWith("SELECT user_id, code_salt FROM KeynivoCredentialChallenges")) {
        assert.equal(inTransaction, false);
        const row = challenges.get(hashKey(first));
        return rows(row?.purpose === second && row.expires > now && row.failed_attempts < third ? row : null);
      }
      assert.ok(inTransaction);
      if (sql.startsWith("SELECT 1 AS present FROM KeynivoCredentialChallenges")) {
        return rows(challenges.has(hashKey(first)) ? { present: 1 } : null);
      }
      if (sql.startsWith("SELECT created_at > TIMESTAMPADD")) {
        assert.match(sql, /FOR UPDATE$/);
        const recent = [...challenges.values()].filter((row) => row.user_id === second && row.purpose === third &&
          row.created > now + fourth * 60_000);
        return [recent.map((row) => ({ cooling_down: Number(row.created > now + first * 1_000) }))];
      }
      if (sql.startsWith("INSERT INTO KeynivoCredentialChallenges")) {
        challenges.set(hashKey(first), { user_id: second, purpose: third, code_salt: fourth,
          session_hash: fifth, requested_email: sixth, created: now, expires: now + seventh * 60_000, failed_attempts: 0 });
      } else if (sql.startsWith("UPDATE KeynivoCredentialChallenges SET expires_at")) {
        for (const row of challenges.values()) {
          if (row.user_id === first && row.expires > now && (second === undefined || row.purpose === second)) {
            Object.assign(row, { expires: now, session_hash: null, requested_email: null });
          }
        }
      } else if (sql.startsWith("SELECT session_hash, requested_email")) {
        const row = challenges.get(hashKey(first));
        return rows(row?.user_id === second && row.purpose === third && row.expires > now ? row : null);
      } else if (sql.startsWith("UPDATE KeynivoCredentialChallenges SET failed_attempts")) {
        challenges.get(hashKey(first)).failed_attempts += 1;
      } else if (sql.startsWith("UPDATE KeynivoUsers SET email =")) {
        assert.equal(second, user.id);
        if (users.some((row) => row.email === first)) throw Object.assign(new Error("Duplicate email"), { code: "ER_DUP_ENTRY" });
        user.email = first;
      } else if (sql.startsWith("UPDATE KeynivoUsers SET password_hash =")) {
        assert.equal(second, user.id);
        user.password_hash = first;
      } else if (sql.startsWith("DELETE FROM KeynivoDeletionRequests")) {
        deletionRequests.delete(first);
      } else if (sql.startsWith("UPDATE KeynivoSessions SET revoked_at")) {
        const keep = second && hashKey(second);
        for (const [key, row] of sessions) if (row.user_id === first && key !== keep) row.revoked_at = true;
      } else if (sql.startsWith("UPDATE KeynivoWatchGrants SET revoked_at")) {
        revokedWatchSessions.push(hashKey(first));
      } else if (sql.startsWith("INSERT INTO KeynivoSessions")) {
        sessions.set(hashKey(second), { user_id: first, revoked_at: false });
      } else assert.fail(`Unexpected credential SQL: ${sql}`);
      return [{ affectedRows: 1 }];
    },
  };
  const options = { withConnection: (operation) => operation(connection), secret: "unit fixture for Keynivo credential security" };
  const service = createKeynivoAccountCredentialsService({
    ...options,
    sendEmailChange: async (email, code, minutes) => mailed.push({ email, code, minutes }),
    sendPasswordReset: async (email, code, minutes) => mailed.push({ email, code, minutes }),
  });
  return {
    service, accounts: createKeynivoAccountService(options), user, social, mailed, sessions, deletionRequests, revokedWatchSessions,
    advance: (milliseconds) => { now += milliseconds; },
    onUserLock: (callback) => { beforeNextUserLock = callback; },
  };
}

test("email changes verify the new inbox with the original bearer and retain the account identity", async () => {
  const { service, user, social, mailed, sessions, deletionRequests } = fixture();
  const request = { email: ` ${newEmail.toUpperCase()} `, currentPassword: oldPassword };
  await assert.rejects(service.startEmailChange(request), { code: "invalid_session" });
  await assert.rejects(service.startEmailChange({ ...request, currentPassword: nextPassword }, bearer(1)), { code: "invalid_credentials" });
  await assert.rejects(service.startEmailChange({ ...request, email: social.email }, bearer(1)), { code: "email_in_use" });
  const { challenge } = await service.startEmailChange(request, bearer(1));
  assert.equal(user.email, oldEmail);
  assert.equal(mailed[0].email, newEmail);
  assert.equal(mailed[0].minutes, 10);
  const confirmation = { challenge, code: mailed[0].code };
  await assert.rejects(service.confirmEmailChange(confirmation, bearer(2)), invalidCode);
  await assert.rejects(service.confirmEmailChange(confirmation, bearer(3)), invalidCode);
  social.email = newEmail;
  await assert.rejects(service.confirmEmailChange(confirmation, bearer(1)), { code: "email_in_use" });
  assert.equal(user.email, oldEmail);
  social.email = "social@example.invalid";

  const { user: result } = await service.confirmEmailChange(confirmation, bearer(1));
  assert.deepEqual(result, {
    id: user.public_user_id, email: newEmail, displayName: user.display_name, emailVerified: true,
    signInMethods: { emailPassword: true, google: true, apple: false },
  });
  assert.deepEqual([...sessions.values()].map((session) => session.revoked_at), [false, true, false]);
  assert.deepEqual([...deletionRequests], [social.id]);
  await assert.rejects(service.confirmEmailChange(confirmation, bearer(1)), invalidCode);
});

test("locked password changes invalidate reset challenges and racing logins", async () => {
  const { service, accounts, user, mailed, sessions, onUserLock, revokedWatchSessions } = fixture();
  const { challenge } = await service.startPasswordReset({ email: oldEmail });
  await flushMail();
  await service.changePassword({ currentPassword: oldPassword, newPassword: nextPassword }, bearer(1));
  assert.equal(await bcrypt.compare(nextPassword, user.password_hash), true);
  assert.deepEqual([...sessions.values()].map((session) => session.revoked_at), [false, true, false]);
  assert.deepEqual(revokedWatchSessions, [hashKey(hashToken(token(1)))]);
  await assert.rejects(service.confirmPasswordReset({ challenge, code: mailed[0].code, newPassword: oldPassword }), invalidCode);
  await assert.rejects(accounts.login({ email: oldEmail, password: oldPassword }), { code: "invalid_credentials" });

  onUserLock(() => { user.password_hash = oldHash; });
  await assert.rejects(accounts.login({ email: oldEmail, password: nextPassword }), { code: "invalid_credentials" });
  assert.equal(sessions.size, 3);
});

test("public reset is generic, rate-limited, one-use and revokes every old account session", async () => {
  const { service, user, social, mailed, sessions, advance } = fixture();
  const begin = (email) => service.startPasswordReset({ email });
  const first = await begin(oldEmail);
  const absent = await begin("absent@example.invalid");
  const providerOnly = await begin(social.email);
  const limited = await begin(oldEmail);
  for (const reply of [first, absent, providerOnly, limited]) assert.match(reply.challenge, /^[A-Za-z0-9_-]{43}$/);
  assert.equal(mailed.length, 0);
  await flushMail();
  assert.equal(mailed.length, 1);
  const finish = ({ challenge }, code) => service.confirmPasswordReset({ challenge, code, newPassword: nextPassword });
  const wrongCode = mailed[0].code === "000000" ? "000001" : "000000";
  for (const reply of [absent, providerOnly, limited]) await assert.rejects(finish(reply, mailed[0].code), invalidCode);
  for (let attempt = 0; attempt < 5; attempt += 1) await assert.rejects(finish(first, wrongCode), invalidCode);
  await assert.rejects(finish(first, mailed[0].code), invalidCode);

  advance(61_000);
  const expired = await begin(oldEmail);
  await flushMail();
  advance(600_000);
  await assert.rejects(finish(expired, mailed[1].code), invalidCode);

  const last = await begin(oldEmail);
  await flushMail();
  await begin(oldEmail);
  assert.equal(mailed.length, 3);
  await finish(last, mailed[2].code);
  assert.equal(await bcrypt.compare(nextPassword, user.password_hash), true);
  assert.deepEqual([...sessions.values()].map((session) => session.revoked_at), [true, true, false]);
  await assert.rejects(finish(last, mailed[2].code), invalidCode);
});

test("repeating a reset request nonce returns the same challenge without another code", async () => {
  const { service, mailed, advance } = fixture();
  const input = { email: oldEmail, requestNonce: token(7) };
  const first = await service.startPasswordReset(input);
  const absent = { ...input, email: "absent@example.invalid" };
  assert.notDeepEqual(await service.startPasswordReset(absent), first);
  assert.deepEqual(await service.startPasswordReset(input), first);
  assert.deepEqual(await service.startPasswordReset({ ...input, email: oldEmail.toUpperCase() }), first);
  await assert.rejects(service.startPasswordReset({ ...input, requestNonce: "invalid" }), { code: "invalid_request" });
  advance(61_000);
  assert.deepEqual(await service.startPasswordReset(input), first);
  const second = await service.startPasswordReset({ ...input, requestNonce: token(8) });
  assert.notDeepEqual(second, first);
  await flushMail();
  assert.equal(mailed.length, 2);
  await assert.rejects(service.confirmPasswordReset({ ...first, code: mailed[0].code, newPassword: nextPassword }), invalidCode);
});
