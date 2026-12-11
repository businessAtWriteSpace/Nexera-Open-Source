const assert = require("node:assert/strict");
const test = require("node:test");
const { hashToken } = require("../modules/keynivo/accountService");
const { createKeynivoCloudVaultService } = require("../modules/keynivo/cloudVaultService");
const { normalizeCloudEntries, mergeCloudEntries, encryptCloudEntries, decryptCloudEntries } =
  require("../modules/keynivo/cloudVaultFormat");

const fixture = {
  id: "a".repeat(32), issuer: "Test service", account: "tester@example.invalid", secret: "JBSWY3DPEHPK3PXP",
  algorithm: "SHA1", digits: 6, period: 30,
};

function createCloudFixture(social) {
  const tokens = [1, 2, 3].map((n) => Buffer.alloc(32, n).toString("base64url"));
  const sessions = new Map(tokens.map((token, index) => [hashToken(token).toString("hex"), index === 2 ? "2" : "1"]));
  const vaults = new Map();
  const grants = new Map();
  const flows = new Map();
  const fencedFlows = new Set();
  const identities = [{ user_id: "1", provider: "google", provider_subject: "google-subject" }];
  const connection = {
    async beginTransaction() {},
    async commit() {},
    async rollback() {},
    async execute(statement, params) {
      const sql = statement.trim().replace(/\s+/g, " ");
      const [first, second, third, fourth, fifth] = params;
      if (sql.startsWith("SELECT user_id FROM KeynivoSessions")) {
        const id = sessions.get(first.toString("hex"));
        return [id ? [{ user_id: id }] : []];
      }
      if (sql.includes("FROM KeynivoUsers u WHERE u.id = ?")) {
        const hasProvider = (provider) => identities.some((identity) => identity.user_id === first && identity.provider === provider);
        return [[{ id: first, public_user_id: `owner-${first}`, has_google: hasProvider("google"), has_apple: hasProvider("apple") }]];
      }
      if (sql.startsWith("SELECT nonce, token_hash, revoked_at FROM KeynivoWatchGrants")) {
        assert.match(sql, /FOR UPDATE$/);
        const grant = grants.get(Buffer.concat([first, second]).toString("hex"));
        return [grant ? [grant] : []];
      }
      if (sql.startsWith("SELECT parent_session_hash") && sql.includes("FROM KeynivoWatchGrants")) {
        const grant = [...grants.values()].find(({ token_hash }) => token_hash.equals(first));
        return [grant ? [grant] : []];
      }
      if (sql.startsWith("INSERT INTO KeynivoWatchGrants")) {
        const key = Buffer.concat([first, second]).toString("hex");
        assert.equal(grants.has(key), false);
        grants.set(key, { parent_session_hash: first, token_hash: third, nonce: fourth, revoked_at: null });
        return [{ affectedRows: 1 }];
      }
      if (sql.startsWith("UPDATE KeynivoWatchGrants SET revoked_at")) {
        assert.equal(sql.endsWith("WHERE token_hash = ?"), true);
        const grant = [...grants.values()].find(({ token_hash }) => token_hash.equals(first));
        assert.equal(grant.revoked_at, null);
        grant.revoked_at = new Date();
        return [{ affectedRows: 1 }];
      }
      if (sql.includes("FROM KeynivoSocialFlows")) {
        assert.match(sql, /expires_at > UTC_TIMESTAMP\(3\)/);
        const flow = flows.get(first.toString("hex"));
        return [flow?.provider === second && !flow.expired ? [flow] : []];
      }
      if (sql.includes("FROM KeynivoDeletionFences")) {
        return [fencedFlows.has(first.toString("hex")) ? [{ blocked: 1 }] : []];
      }
      if (sql.startsWith("SELECT user_id FROM KeynivoSocialIdentities")) {
        const identity = identities.find((item) => item.provider === first && item.provider_subject === second);
        return [identity ? [identity] : []];
      }
      if (sql.startsWith("INSERT INTO KeynivoSocialIdentities")) {
        identities.push({ user_id: first, provider: second, provider_subject: third });
        return [{ affectedRows: 1 }];
      }
      if (sql.startsWith("UPDATE KeynivoSocialFlows SET status = 'consumed'")) {
        const flow = flows.get(first.toString("hex"));
        Object.assign(flow, { status: "consumed", provider_subject: null, provider_email: null });
        return [{ affectedRows: 1 }];
      }
      if (sql.includes("FROM KeynivoVaults WHERE owner_keynivo_user_id = ?")) {
        const snapshot = vaults.get(first);
        return [snapshot ? [snapshot] : []];
      }
      if (sql.startsWith("INSERT INTO KeynivoVaults")) {
        assert.equal(vaults.has(second), false);
        vaults.set(second, { vault_id: first, revision: third, bundle_format_version: fourth, encrypted_bundle: fifth });
        return [{ affectedRows: 1 }];
      }
      if (sql.startsWith("UPDATE KeynivoVaults")) {
        const row = vaults.get(fourth);
        assert.deepEqual(row.vault_id, third);
        assert.equal(row.revision, fifth);
        vaults.set(fourth, { ...row, revision: first, encrypted_bundle: second });
        return [{ affectedRows: 1 }];
      }
      assert.fail(`Unexpected cloud SQL: ${sql}`);
    },
  };
  const service = createKeynivoCloudVaultService({
    withConnection: (operation) => operation(connection), encryptionKey: Buffer.alloc(32, 5),
    authSecret: "Keynivo test fixture authentication secret", social,
  });
  return { service, sessions, vaults, tokens, flows, fencedFlows };
}

async function startAppleLink() {
  const provider = "apple";
  const flowId = Buffer.alloc(32, 4).toString("base64url");
  const verifier = Buffer.alloc(32, 5).toString("base64url");
  const flowKey = hashToken(flowId).toString("hex");
  const codeChallenge = hashToken(verifier);
  const { service, tokens, flows, fencedFlows } = createCloudFixture({
    async start() { return { flowId }; },
  });
  const [currentSession, otherSession] = tokens.map((token) => `Bearer ${token}`);
  const { linkProof } = await service.startLink(currentSession, provider, { codeChallenge: codeChallenge.toString("hex") });
  const flow = { provider, code_challenge: codeChallenge, status: "pending" };
  flows.set(flowKey, flow);
  return { service, currentSession, otherSession, provider, input: { flowId, verifier, linkProof }, flow, flowKey, fencedFlows };
}

test("Keynivo cloud validates authenticator limits and canonical credentials", () => {
  assert.deepEqual(normalizeCloudEntries([fixture]), [fixture]);
  assert.doesNotThrow(() => normalizeCloudEntries([{ ...fixture, period: 86400, digits: 8, algorithm: "SHA512" }]));
  for (const entries of [
    [fixture, fixture], [{ ...fixture, id: "bad-id" }], [{ ...fixture, account: "untrusted\u0000name" }],
    [{ ...fixture, secret: "MZ" }], [{ ...fixture, secret: "MZ======" }], [{ ...fixture, digits: 7 }],
    [{ ...fixture, period: 86401 }], [{ ...fixture, extra: true }], Array(501).fill(fixture),
  ]) {
    assert.throws(() => normalizeCloudEntries(entries), { code: "cloud_vault_invalid" });
  }
});

test("Keynivo cloud merge preserves local labels, removes duplicate credentials and resolves ID collisions", () => {
  const duplicate = { ...fixture, id: "b".repeat(32), account: "Older name" };
  const collision = { ...fixture, secret: "JBSWY3DPEHPK3PXQ" };
  const merged = mergeCloudEntries([fixture], [duplicate], [collision]);
  assert.equal(merged.length, 2);
  assert.deepEqual(merged[0], fixture);
  assert.notEqual(merged[1].id, collision.id);
  assert.deepEqual({ ...merged[1], id: collision.id }, collision);
});

test("Keynivo cloud ciphertext authenticates the owner, vault and revision", () => {
  const key = Buffer.alloc(32, 29);
  const id = Buffer.alloc(16, 5);
  const encrypted = encryptCloudEntries(key, "owner", id, 1, [fixture]);
  assert.equal(encrypted.includes(fixture.secret), false);
  assert.notDeepEqual(encrypted, encryptCloudEntries(key, "owner", id, 1, [fixture]));
  assert.deepEqual(decryptCloudEntries(key, "owner", id, 1, encrypted), [fixture]);
  assert.throws(() => decryptCloudEntries(key, "wrong-owner", id, 1, encrypted));
  assert.throws(() => decryptCloudEntries(key, "owner", Buffer.alloc(16), 1, encrypted));
  assert.throws(() => decryptCloudEntries(key, "owner", id, 2, encrypted));
  encrypted[encrypted.length - 1] ^= 1;
  assert.throws(() => decryptCloudEntries(key, "owner", id, 1, encrypted));
});

test("two sessions share the same account vault, and other accounts and stale revisions cannot overwrite it", async () => {
  const { service, sessions, tokens, vaults } = createCloudFixture();
  const [pixel, iphone, unrelated] = tokens.map((token) => `Bearer ${token}`);
  assert.deepEqual(await service.get(pixel), { revision: 0, entries: [] });
  const first = { revision: 1, entries: [fixture] };
  assert.deepEqual(await service.put(pixel, { expectedRevision: 0, entries: first.entries }), first);
  assert.deepEqual(await service.get(iphone), first);
  assert.deepEqual(await service.get(unrelated), { revision: 0, entries: [] });
  assert.equal(vaults.get("1").encrypted_bundle.includes(fixture.secret), false);

  const second = { ...fixture, id: "b".repeat(32), issuer: "Another service" };
  await assert.rejects(service.put(iphone, { expectedRevision: 0, entries: [second] }), { code: "cloud_vault_conflict" });
  const changed = { revision: 2, entries: [fixture, second] };
  assert.deepEqual(await service.put(iphone, { expectedRevision: 1, entries: changed.entries }), changed);
  assert.deepEqual(await service.get(pixel), changed);
  sessions.delete(hashToken(tokens[1]).toString("hex"));
  await assert.rejects(service.put(iphone, { expectedRevision: 2, entries: [] }), { code: "invalid_session" });
  assert.deepEqual(await service.get(pixel), changed);
});

test("only explicit phone reorders advance an order-only revision and the watch sees the stored order", async () => {
  const { service, tokens, vaults } = createCloudFixture();
  const [android, iphone, unrelated] = tokens.map((token) => `Bearer ${token}`);
  const { accessToken } = await service.issueWatchGrant(iphone, "143ab342-2b73-40b9-9d67-f7d74700010f");
  const watch = `Bearer ${accessToken}`;
  const b = { ...fixture, id: "b".repeat(32), issuer: "Second" };
  const c = { ...fixture, id: "c".repeat(32), issuer: "Third" };
  const d = { ...fixture, id: "d".repeat(32), issuer: "Fourth" };
  const e = { ...fixture, id: "e".repeat(32), issuer: "Fifth" };
  const edited = { ...c, issuer: "Edited third" };
  const current = { revision: 1, entries: [fixture, b, c] };
  const next = { revision: 2, entries: [c, fixture, b] };
  const order = { expectedRevision: current.revision, orderedIds: next.entries.map(({ id }) => id) };

  assert.deepEqual(await service.reorder(android, { expectedRevision: 0, orderedIds: [] }), { revision: 0, entries: [] });
  assert.equal(vaults.size, 0);
  assert.deepEqual(await service.put(android, { expectedRevision: 0, entries: current.entries }), current);
  assert.throws(() => service.reorder(watch, order), { code: "invalid_session" });
  await assert.rejects(service.reorder(unrelated, order), { code: "cloud_vault_conflict" });
  assert.deepEqual(await service.reorder(iphone, order), next);
  assert.deepEqual(await service.getWatchVault(watch), next);
  assert.deepEqual(await service.reorder(iphone, { ...order, expectedRevision: 2 }), next);
  await assert.rejects(service.reorder(android, order), { code: "cloud_vault_conflict" });
  await assert.rejects(service.put(android, { expectedRevision: 1, entries: current.entries }), { code: "cloud_vault_conflict" });

  assert.deepEqual(await service.put(android, { expectedRevision: 2, entries: current.entries }), next);
  const afterEdit = { revision: 3, entries: [edited, b, d, e] };
  assert.deepEqual(await service.put(android, { expectedRevision: 2, entries: [d, b, e, edited] }), afterEdit);
  assert.deepEqual(await service.getWatchVault(watch), afterEdit);
  assert.equal(vaults.get("1").encrypted_bundle.includes(fixture.secret), false);
});

test("reorder validates the revision, request fields, and full permutation before writing", async () => {
  const { service, tokens } = createCloudFixture();
  const phone = `Bearer ${tokens[0]}`;
  const second = { ...fixture, id: "b".repeat(32) };
  const snapshot = await service.put(phone, { expectedRevision: 0, entries: [fixture, second] });
  const request = { expectedRevision: snapshot.revision, orderedIds: [second.id, fixture.id] };
  for (const invalid of [
    null, { orderedIds: request.orderedIds }, { ...request, expectedRevision: -1 }, { ...request, entries: [fixture] },
    { ...request, orderedIds: {} }, { ...request, orderedIds: [fixture.id, fixture.id] },
    { ...request, orderedIds: ["not-an-id", fixture.id] }, { ...request, orderedIds: Array(501).fill(fixture.id) },
  ]) {
    assert.throws(() => service.reorder(phone, invalid), { code: "cloud_vault_invalid", status: 400 });
  }
  for (const orderedIds of [[], [second.id], [second.id, "c".repeat(32)], [second.id, fixture.id, "c".repeat(32)]]) {
    await assert.rejects(service.reorder(phone, { ...request, orderedIds }), { code: "cloud_vault_invalid", status: 400 });
  }
  await assert.rejects(service.reorder(phone, { expectedRevision: 0, orderedIds: [] }), {
    code: "cloud_vault_conflict", status: 409,
  });
  assert.deepEqual(await service.get(phone), snapshot);
});

test("a watch grant has its own read scope and receives the newest snapshot including deletions", async () => {
  const { service, sessions, tokens } = createCloudFixture();
  const [android, iphone, otherAccount] = tokens.map((token) => `Bearer ${token}`);
  const id = "143ab342-2b73-40b9-9d67-f7d74700010f";
  const enrolled = await service.issueWatchGrant(iphone, id);
  assert.deepEqual(await service.issueWatchGrant(iphone, id), enrolled);
  assert.match(enrolled.accessToken, /^kw1\.[A-Za-z0-9_-]{43}$/);
  const watch = `Bearer ${enrolled.accessToken}`;
  const other = await service.issueWatchGrant(otherAccount, id);
  assert.notEqual(other.accessToken, enrolled.accessToken);
  const otherWatch = `Bearer ${other.accessToken}`;

  assert.throws(() => service.issueWatchGrant(watch, id), { code: "invalid_session" });
  assert.throws(() => service.issueWatchGrant(iphone, id.toUpperCase()), { code: "invalid_watch_enrollment" });
  assert.throws(() => service.getWatchVault(iphone), { code: "invalid_session" });
  assert.throws(() => service.get(watch), { code: "invalid_session" });
  assert.throws(() => service.put(watch, { expectedRevision: 0, entries: [] }), { code: "invalid_session" });
  assert.deepEqual(await service.getWatchVault(watch), { revision: 0, entries: [] });
  const added = await service.put(android, { expectedRevision: 0, entries: [fixture] });
  assert.deepEqual(await service.getWatchVault(watch), added);
  assert.deepEqual(await service.getWatchVault(otherWatch), { revision: 0, entries: [] });
  const removed = await service.put(android, { expectedRevision: added.revision, entries: [] });
  assert.deepEqual(await service.getWatchVault(watch), { revision: removed.revision, entries: [] });
  sessions.delete(hashToken(tokens[1]).toString("hex"));
  await assert.rejects(service.getWatchVault(watch), { code: "invalid_session" });
  assert.deepEqual(await service.get(android), removed);
});

test("revocation is idempotent and a repeated enrollment cannot revive its old credential", async () => {
  const { service, tokens } = createCloudFixture();
  const iphone = `Bearer ${tokens[1]}`;
  const first = "153ab342-2b73-40b9-9d67-f7d74700010f";
  const second = "163ab342-2b73-40b9-9d67-f7d74700010f";
  const { accessToken } = await service.issueWatchGrant(iphone, first);
  const watch = `Bearer ${accessToken}`;
  await service.revokeWatchGrant(watch);
  await service.revokeWatchGrant(watch);
  await assert.rejects(service.getWatchVault(watch), { code: "invalid_session" });
  await assert.rejects(service.issueWatchGrant(iphone, first), { code: "watch_enrollment_revoked" });
  assert.notEqual((await service.issueWatchGrant(iphone, second)).accessToken, accessToken);
});

test("removing the final production sign-in method requires the normal account deletion flow", async () => {
  const { service, tokens } = createCloudFixture();
  await assert.rejects(service.unlink(`Bearer ${tokens[0]}`, "google", { forgetCloud: true }), {
    code: "cloud_last_sign_in_method", status: 409,
  });
});

test("provider linking reports failed authorization only for a valid and unexpired link proof", async () => {
  const { service, currentSession, otherSession, provider, input, flow, flowKey, fencedFlows } = await startAppleLink();
  assert.deepEqual(await service.previewLink(currentSession, provider, input), { pending: true });

  flow.status = "failed";
  await assert.rejects(service.previewLink(currentSession, provider, input), { code: "social_authorization_failed", status: 400 });
  const invalid = { code: "social_flow_invalid", status: 400 };
  await assert.rejects(service.previewLink(otherSession, provider, input), invalid);
  await assert.rejects(service.previewLink(currentSession, "google", input), invalid);
  await assert.rejects(service.previewLink(currentSession, provider, { ...input, verifier: input.flowId }), invalid);

  flow.expired = true;
  await assert.rejects(service.previewLink(currentSession, provider, input), invalid);

  Object.assign(flow, { expired: false, status: "ready", provider_subject: "apple-subject" });
  fencedFlows.add(flowKey);
  await assert.rejects(service.previewLink(currentSession, provider, input), invalid);
  flow.status = "consumed";
  await assert.rejects(service.previewLink(currentSession, provider, input), invalid);
});

test("linking a provider with no backup rejects replacement and merging keeps both sign-in methods", async () => {
  const { service, currentSession, provider, input, flow } = await startAppleLink();
  Object.assign(flow, { status: "ready", provider_subject: "apple-subject" });
  await service.put(currentSession, { expectedRevision: 0, entries: [fixture] });
  assert.deepEqual(await service.previewLink(currentSession, provider, input), { revision: 0, entries: [], targetId: null });

  const local = { ...fixture, id: "b".repeat(32), secret: "JBSWY3DPEHPK3PXQ" };
  const decision = { ...input, expectedRevision: 1, targetRevision: 0, targetId: null, entries: [local] };
  await assert.rejects(service.link(currentSession, provider, { ...decision, choice: "replace" }), { code: "cloud_backup_missing" });
  assert.deepEqual(await service.get(currentSession), { revision: 1, entries: [fixture] });

  const linked = await service.link(currentSession, provider, { ...decision, choice: "merge" });
  assert.equal(linked.user.id, "owner-1");
  assert.deepEqual(linked.user.signInMethods, { emailPassword: false, google: true, apple: true });
  assert.deepEqual(await service.get(currentSession), { revision: 2, entries: [fixture, local] });
  assert.equal(flow.status, "consumed");
});
