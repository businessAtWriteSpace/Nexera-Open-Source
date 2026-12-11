const { createHmac, randomBytes, timingSafeEqual } = require("node:crypto");
const { KeynivoAccountError, accessTokenFromHeader, hashToken, publicUser, transaction, userFields } = require("./accountService");
const { deleteKeynivoAccount, fenceDeletedIdentities } = require("./accountDeletionService");
const { hasDeletionFence } = require("./deletionFence");
const { createWatchGrants, revokeSessionWatchGrants } = require("./watchGrants");
const {
  bundleFormatVersion, normalizeCloudEntries, normalizeCloudOrder, reorderCloudEntries, preserveCloudOrder,
  mergeCloudEntries, encryptCloudEntries, decryptCloudEntries,
} = require("./cloudVaultFormat");

const providers = new Set(["google", "apple"]);
const tokenPattern = /^[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$/;

function invalidSession() {
  return new KeynivoAccountError(401, "invalid_session", "Sign in again to continue.");
}

function invalidLink() {
  return new KeynivoAccountError(400, "social_flow_invalid", "This linking attempt is invalid or expired. Try again.");
}

function conflict() {
  return new KeynivoAccountError(409, "cloud_vault_conflict", "The vault changed on another device. Refresh it and try again.");
}

function validateRevision(value) {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new KeynivoAccountError(400, "cloud_vault_invalid", "Send a valid cloud vault revision.");
  }
}

function validateProvider(provider) {
  if (!providers.has(provider)) {
    throw new KeynivoAccountError(400, "social_provider_unavailable", "This sign-in provider is unavailable.");
  }
}

async function findSession(connection, hash, lock = false) {
  const [[session]] = await connection.execute(`
    SELECT user_id FROM KeynivoSessions WHERE token_hash = ? AND revoked_at IS NULL
      AND expires_at > UTC_TIMESTAMP(3)${lock ? " FOR UPDATE" : ""}`, [hash]);
  return session;
}

async function lockUser(connection, id) {
  const [[user]] = await connection.execute(`
    SELECT ${userFields} FROM KeynivoUsers u WHERE u.id = ? AND u.email_verified_at IS NOT NULL FOR UPDATE`, [id]);
  return user;
}

async function lockSessionUser(connection, hash) {
  const session = await findSession(connection, hash);
  if (!session) throw invalidSession();
  const user = await lockUser(connection, session.user_id);
  const lockedSession = user && await findSession(connection, hash, true);
  if (!lockedSession || lockedSession.user_id !== user.id) throw invalidSession();
  return user;
}

function visibleSnapshot({ revision, entries }) {
  return { revision, entries };
}

function createKeynivoCloudVaultService({ withConnection, authSecret, encryptionKey, social, allowUnlinkLastMethod = false }) {
  async function checkAvailability() {
    await withConnection((connection) => connection.execute(`
      SELECT vault_id, owner_keynivo_user_id, revision, bundle_format_version, encrypted_bundle
      FROM KeynivoVaults LIMIT 0`));
  }

  function authorized(authorization, operation) {
    const hash = hashToken(accessTokenFromHeader(authorization));
    return withConnection((connection) => transaction(connection, async () => {
      const user = await lockSessionUser(connection, hash);
      return operation(connection, user, hash);
    }));
  }

  async function readSnapshot(connection, user) {
    if (!user) return { revision: 0, entries: [], vaultId: null };
    const [[row]] = await connection.execute(`
      SELECT vault_id, revision, bundle_format_version, encrypted_bundle
      FROM KeynivoVaults WHERE owner_keynivo_user_id = ? FOR UPDATE`, [user.id]);
    if (!row) return { revision: 0, entries: [], vaultId: null };
    const revision = Number(row.revision);
    if (!Number.isSafeInteger(revision) || revision < 1 || Number(row.bundle_format_version) !== bundleFormatVersion) {
      throw new Error("Unsupported cloud vault snapshot.");
    }
    const entries = decryptCloudEntries(encryptionKey, user.public_user_id, row.vault_id, revision, row.encrypted_bundle);
    return { revision, entries, vaultId: row.vault_id };
  }

  async function writeSnapshot(connection, user, previous, entries) {
    if (previous.revision && JSON.stringify(previous.entries) === JSON.stringify(entries)) return visibleSnapshot(previous);
    const revision = previous.revision + 1;
    if (!Number.isSafeInteger(revision)) throw new Error("Cloud vault revision exhausted.");
    const vaultId = previous.vaultId || randomBytes(16);
    const encrypted = encryptCloudEntries(encryptionKey, user.public_user_id, vaultId, revision, entries);
    if (previous.vaultId) {
      const [updated] = await connection.execute(`
        UPDATE KeynivoVaults SET revision = ?, encrypted_bundle = ?
        WHERE vault_id = ? AND owner_keynivo_user_id = ? AND revision = ?`,
      [revision, encrypted, vaultId, user.id, previous.revision]);
      if (updated.affectedRows !== 1) throw conflict();
    } else {
      await connection.execute(`
        INSERT INTO KeynivoVaults (vault_id, owner_keynivo_user_id, revision, bundle_format_version, encrypted_bundle)
        VALUES (?, ?, ?, ?, ?)`, [vaultId, user.id, revision, bundleFormatVersion, encrypted]);
    }
    return { revision, entries };
  }

  function get(authorization) {
    return authorized(authorization, async (connection, user) => visibleSnapshot(await readSnapshot(connection, user)));
  }

  const watchGrants = createWatchGrants({ withConnection, authSecret, authorized, lockSessionUser });

  function getWatchVault(authorization) {
    return watchGrants.read(authorization, async (connection, user) => visibleSnapshot(await readSnapshot(connection, user)));
  }

  function put(authorization, { expectedRevision, entries }) {
    validateRevision(expectedRevision);
    const normalized = normalizeCloudEntries(entries);
    return authorized(authorization, async (connection, user) => {
      const previous = await readSnapshot(connection, user);
      if (expectedRevision !== previous.revision) throw conflict();
      return writeSnapshot(connection, user, previous, preserveCloudOrder(previous.entries, normalized));
    });
  }

  function reorder(authorization, input) {
    if (!input || !Object.hasOwn(input, "expectedRevision") || !Object.hasOwn(input, "orderedIds") ||
        Object.keys(input).length !== 2) {
      throw new KeynivoAccountError(400, "cloud_vault_invalid", "Send the ordered authenticator IDs and the cloud vault revision.");
    }
    const { expectedRevision } = input;
    validateRevision(expectedRevision);
    const orderedIds = normalizeCloudOrder(input.orderedIds);
    return authorized(authorization, async (connection, user) => {
      const previous = await readSnapshot(connection, user);
      if (expectedRevision !== previous.revision) throw conflict();
      const entries = reorderCloudEntries(previous.entries, orderedIds);
      if (!previous.revision) return visibleSnapshot(previous);
      return writeSnapshot(connection, user, previous, entries);
    });
  }

  function bindingProof(provider, flowId, sessionHash) {
    return createHmac("sha256", authSecret).update(JSON.stringify([
      "keynivo:cloud-provider-link", provider, flowId, sessionHash.toString("hex"),
    ])).digest();
  }

  async function startLink(authorization, provider, { codeChallenge }) {
    validateProvider(provider);
    const sessionHash = await authorized(authorization, async (_connection, user, hash) => {
      if (publicUser(user).signInMethods[provider]) {
        throw new KeynivoAccountError(409, "social_account_conflict", "This sign-in method is already linked.");
      }
      return hash;
    });
    const flow = await social.start(provider, { mode: "login", codeChallenge }, { selectAccount: true });
    return { ...flow, linkProof: bindingProof(provider, flow.flowId, sessionHash).toString("base64url") };
  }

  async function readLink(connection, hash, provider, { flowId, verifier, linkProof }) {
    validateProvider(provider);
    if (![flowId, verifier, linkProof].every((value) => typeof value === "string" && tokenPattern.test(value)) ||
        !timingSafeEqual(bindingProof(provider, flowId, hash), Buffer.from(linkProof, "base64url"))) throw invalidLink();
    const flowHash = hashToken(flowId);
    const [[flow]] = await connection.execute(`
      SELECT code_challenge, status, provider_subject, provider_email FROM KeynivoSocialFlows
      WHERE flow_hash = ? AND provider = ? AND intent = 'login' AND expires_at > UTC_TIMESTAMP(3) FOR UPDATE`, [flowHash, provider]);
    if (!flow || !timingSafeEqual(flow.code_challenge, hashToken(verifier))) throw invalidLink();
    if (flow.status === "processing" || flow.status === "pending") return null;
    if (flow.status === "failed") {
      throw new KeynivoAccountError(400, "social_authorization_failed", "The provider did not complete linking. Try again.");
    }
    if (flow.status !== "ready" || !flow.provider_subject ||
        await hasDeletionFence(connection, authSecret, flowHash, { ...flow, provider })) throw invalidLink();
    return { ...flow, flowHash };
  }

  async function targetAccount(connection, current, provider, flow) {
    const [[identity]] = await connection.execute(`
      SELECT user_id FROM KeynivoSocialIdentities WHERE provider = ? AND provider_subject = ? FOR UPDATE`,
    [provider, flow.provider_subject]);
    if (!identity) return null;
    if (identity.user_id === current.id) {
      throw new KeynivoAccountError(409, "social_account_conflict", "This sign-in method is already linked.");
    }
    const account = await lockUser(connection, identity.user_id);
    if (!account) throw invalidLink();
    const incoming = publicUser(account).signInMethods;
    const existing = publicUser(current).signInMethods;
    if (incoming.emailPassword || [...providers].some((method) => incoming[method] && existing[method])) {
      throw new KeynivoAccountError(409, "social_account_conflict",
        "The other account has a password or a conflicting sign-in method. Keynivo kept both accounts separate.");
    }
    return account;
  }

  function previewLink(authorization, provider, input) {
    return authorized(authorization, async (connection, user, hash) => {
      const flow = await readLink(connection, hash, provider, input);
      if (!flow) return { pending: true };
      if (publicUser(user).signInMethods[provider]) {
        throw new KeynivoAccountError(409, "social_account_conflict", "This sign-in method is already linked.");
      }
      const target = await targetAccount(connection, user, provider, flow);
      return { ...visibleSnapshot(await readSnapshot(connection, target)), targetId: target?.public_user_id ?? null };
    });
  }

  function link(authorization, provider, input) {
    const { expectedRevision, targetRevision, targetId, choice, entries } = input;
    validateRevision(expectedRevision);
    validateRevision(targetRevision);
    if (choice !== "merge" && choice !== "replace") {
      throw new KeynivoAccountError(400, "cloud_vault_invalid", "Choose Merge or Replace.");
    }
    const local = normalizeCloudEntries(entries);
    return authorized(authorization, async (connection, user, hash) => {
      const flow = await readLink(connection, hash, provider, input);
      if (!flow) throw invalidLink();
      if (publicUser(user).signInMethods[provider]) {
        throw new KeynivoAccountError(409, "social_account_conflict", "This sign-in method is already linked.");
      }
      const target = await targetAccount(connection, user, provider, flow);
      const previous = await readSnapshot(connection, user);
      const incoming = await readSnapshot(connection, target);
      if (previous.revision !== expectedRevision || incoming.revision !== targetRevision ||
          (target?.public_user_id ?? null) !== targetId) throw conflict();
      if (choice === "replace" && incoming.revision === 0) {
        throw new KeynivoAccountError(409, "cloud_backup_missing", "This sign-in method has no backup to replace the current vault.");
      }
      const merged = choice === "replace" ? incoming.entries : preserveCloudOrder(previous.entries,
        mergeCloudEntries(local, previous.entries, incoming.entries));
      const snapshot = await writeSnapshot(connection, user, previous, merged);

      if (target) {
        await connection.execute("UPDATE KeynivoSocialIdentities SET user_id = ? WHERE user_id = ?", [user.id, target.id]);
        await deleteKeynivoAccount(connection, authSecret, target);
      } else {
        await connection.execute(`
          INSERT INTO KeynivoSocialIdentities (user_id, provider, provider_subject, provider_email)
          VALUES (?, ?, ?, ?)`, [user.id, provider, flow.provider_subject, flow.provider_email]);
      }
      await connection.execute(`
        UPDATE KeynivoSocialFlows SET status = 'consumed', provider_subject = NULL, provider_email = NULL, display_name = NULL
        WHERE flow_hash = ?`, [flow.flowHash]);
      return { user: publicUser(await lockUser(connection, user.id)), ...snapshot };
    });
  }

  function unlink(authorization, provider, { forgetCloud }) {
    validateProvider(provider);
    if (forgetCloud !== undefined && typeof forgetCloud !== "boolean") {
      throw new KeynivoAccountError(400, "invalid_request", "Send a valid cloud deletion confirmation.");
    }
    return authorized(authorization, async (connection, user, hash) => {
      const methods = publicUser(user).signInMethods;
      if (!methods[provider]) {
        throw new KeynivoAccountError(409, "social_account_conflict", "This sign-in method is already unlinked.");
      }
      const lastLogin = Object.entries(methods).every(([method, linked]) => method === provider || !linked);
      if (lastLogin && !allowUnlinkLastMethod) {
        throw new KeynivoAccountError(409, "cloud_last_sign_in_method", "Use Delete account to remove your last sign-in method.");
      }
      if (lastLogin && forgetCloud !== true) {
        throw new KeynivoAccountError(409, "cloud_unlink_confirmation_required", "Confirm that you want to remove the cloud backup.");
      }
      if (lastLogin) {
        await deleteKeynivoAccount(connection, authSecret, user);
        return { user: null };
      }
      if (forgetCloud) throw conflict();
      const [[identity]] = await connection.execute(`
        SELECT provider, provider_subject FROM KeynivoSocialIdentities WHERE user_id = ? AND provider = ? FOR UPDATE`, [user.id, provider]);
      await fenceDeletedIdentities(connection, authSecret, null, [identity]);
      await connection.execute("DELETE FROM KeynivoSocialIdentities WHERE user_id = ? AND provider = ?", [user.id, provider]);
      await connection.execute(`
        UPDATE KeynivoSessions SET revoked_at = UTC_TIMESTAMP(3) WHERE user_id = ? AND token_hash <> ? AND revoked_at IS NULL`,
      [user.id, hash]);
      await revokeSessionWatchGrants(connection, hash);
      return { user: publicUser(await lockUser(connection, user.id)) };
    });
  }

  return {
    checkAvailability, get, put, reorder, startLink, previewLink, link, unlink,
    issueWatchGrant: watchGrants.issue, getWatchVault, revokeWatchGrant: watchGrants.revoke,
  };
}

module.exports = { createKeynivoCloudVaultService };
