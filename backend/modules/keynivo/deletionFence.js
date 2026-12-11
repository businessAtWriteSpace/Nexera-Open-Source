const { createHmac } = require("node:crypto");

const socialFlowLifetimeMinutes = 10;

function deletionFenceKeys(secret, email, identities) {
  const keys = identities.map(({ provider, provider_subject }) => [provider, provider_subject]);
  if (email) keys.push(["email", email]);
  return keys.map((key) => createHmac("sha256", secret)
    .update(JSON.stringify(["keynivo:account-deletion-fence", ...key])).digest());
}

async function hasDeletionFence(connection, secret, flowHash, { provider, provider_subject, provider_email }) {
  const hashes = deletionFenceKeys(secret, provider_email, [{ provider, provider_subject }]);
  const [[blocked]] = await connection.execute(`
    SELECT 1 AS blocked FROM KeynivoDeletionFences fence
    JOIN KeynivoSocialFlows flow ON flow.flow_hash = ?
    WHERE fence.identity_hash IN (${hashes.map(() => "?").join(", ")})
      AND fence.deleted_at >= TIMESTAMPADD(MINUTE, ?, flow.expires_at)
    LIMIT 1 FOR UPDATE`, [flowHash, ...hashes, -socialFlowLifetimeMinutes]);
  return Boolean(blocked);
}

function purgeExpiredDeletionFences(connection) {
  return connection.execute(`DELETE FROM KeynivoDeletionFences
    WHERE deleted_at <= TIMESTAMPADD(MINUTE, ?, UTC_TIMESTAMP(3)) LIMIT 100`, [-socialFlowLifetimeMinutes]);
}

module.exports = { deletionFenceKeys, hasDeletionFence, purgeExpiredDeletionFences, socialFlowLifetimeMinutes };
