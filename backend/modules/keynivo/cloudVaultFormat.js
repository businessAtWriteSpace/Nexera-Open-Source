const { createCipheriv, createDecipheriv, randomBytes } = require("node:crypto");
const { KeynivoAccountError } = require("./accountService");

const bundleFormatVersion = 2;
const maxEntries = 500;
const maxPayloadBytes = 1_048_576;
const nonceBytes = 12;
const tagBytes = 16;
const entryFields = ["id", "issuer", "account", "secret", "algorithm", "digits", "period"];
const base32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
const supportedAlgorithms = new Set(["SHA1", "SHA256", "SHA512"]);
const validBase32Remainders = new Set([0, 2, 4, 5, 7]);

function invalidEntries() {
  return new KeynivoAccountError(400, "cloud_vault_invalid", "The vault contains invalid authenticator entries.");
}

function invalidOrder() {
  return new KeynivoAccountError(400, "cloud_vault_invalid", "Send every authenticator ID in the vault once, in the order you want.");
}

function isCanonicalId(value) {
  return typeof value === "string" && /^[a-f0-9]{32}$/.test(value);
}

function isCanonicalLabel(value, allowEmpty) {
  return typeof value === "string" && (allowEmpty || value.length > 0) && value.length <= 120 &&
    value.trim() === value && !/[\u0000-\u001f\u007f]/u.test(value);
}

function isCanonicalSecret(value) {
  if (typeof value !== "string" || value.length > 1024 || !/^[A-Z2-7]+$/.test(value) ||
      !validBase32Remainders.has(value.length % 8)) return false;
  const leftoverBits = value.length * 5 % 8;
  return (base32.indexOf(value.at(-1)) & ((1 << leftoverBits) - 1)) === 0;
}

function normalizeCloudEntries(value) {
  if (!Array.isArray(value) || value.length > maxEntries) throw invalidEntries();
  const ids = new Set();
  const entries = value.map((entry) => {
    if (!entry || typeof entry !== "object" || Array.isArray(entry) || Object.keys(entry).length !== entryFields.length ||
        !entryFields.every((key) => Object.hasOwn(entry, key))) throw invalidEntries();
    const { id, issuer, account, secret, algorithm, digits, period } = entry;
    if (!isCanonicalId(id) || ids.has(id) ||
        !isCanonicalLabel(issuer, true) || !isCanonicalLabel(account, false) || !isCanonicalSecret(secret) ||
        !supportedAlgorithms.has(algorithm) || (digits !== 6 && digits !== 8) ||
        !Number.isInteger(period) || period < 1 || period > 86_400) throw invalidEntries();
    ids.add(id);
    return { id, issuer, account, secret, algorithm, digits, period };
  });
  if (Buffer.byteLength(JSON.stringify(entries)) > maxPayloadBytes) throw invalidEntries();
  return entries;
}

function normalizeCloudOrder(value) {
  if (!Array.isArray(value) || value.length > maxEntries) throw invalidOrder();
  const ids = new Set();
  for (const id of value) {
    if (!isCanonicalId(id) || ids.has(id)) throw invalidOrder();
    ids.add(id);
  }
  return value;
}

function reorderCloudEntries(entries, orderedIds) {
  const byId = new Map(entries.map((entry) => [entry.id, entry]));
  if (orderedIds.length !== byId.size || orderedIds.some((id) => !byId.has(id))) throw invalidOrder();
  return orderedIds.map((id) => byId.get(id));
}

function preserveCloudOrder(previous, incoming) {
  const remaining = new Map(incoming.map((entry) => [entry.id, entry]));
  const ordered = [];
  for (const { id } of previous) {
    const entry = remaining.get(id);
    if (entry) {
      ordered.push(entry);
      remaining.delete(id);
    }
  }
  return [...ordered, ...remaining.values()];
}

function mergeCloudEntries(...sources) {
  const ids = new Set();
  const credentials = new Set();
  const merged = [];
  for (const entry of sources.flat()) {
    const credential = JSON.stringify([entry.secret, entry.algorithm, entry.digits, entry.period]);
    if (credentials.has(credential)) continue;
    credentials.add(credential);
    let id = entry.id;
    while (ids.has(id)) id = randomBytes(16).toString("hex");
    ids.add(id);
    merged.push(id === entry.id ? entry : { ...entry, id });
    if (merged.length > maxEntries) {
      throw new KeynivoAccountError(409, "cloud_vault_full", `A vault can contain up to ${maxEntries} authenticators.`);
    }
  }
  return normalizeCloudEntries(merged);
}

function associatedData(owner, vaultId, revision) {
  return Buffer.from(JSON.stringify(["keynivo:managed-cloud-vault", bundleFormatVersion, owner, vaultId.toString("hex"), revision]));
}

function encryptCloudEntries(key, owner, vaultId, revision, entries) {
  const nonce = randomBytes(nonceBytes);
  const cipher = createCipheriv("aes-256-gcm", key, nonce);
  cipher.setAAD(associatedData(owner, vaultId, revision));
  const encrypted = Buffer.concat([cipher.update(JSON.stringify(entries), "utf8"), cipher.final()]);
  return Buffer.concat([nonce, cipher.getAuthTag(), encrypted]);
}

function decryptCloudEntries(key, owner, vaultId, revision, encrypted) {
  if (!Buffer.isBuffer(encrypted) || encrypted.length <= nonceBytes + tagBytes ||
      encrypted.length > maxPayloadBytes + nonceBytes + tagBytes) throw new Error("Invalid cloud vault size.");
  const decipher = createDecipheriv("aes-256-gcm", key, encrypted.subarray(0, nonceBytes));
  decipher.setAAD(associatedData(owner, vaultId, revision));
  decipher.setAuthTag(encrypted.subarray(nonceBytes, nonceBytes + tagBytes));
  const plaintext = Buffer.concat([decipher.update(encrypted.subarray(nonceBytes + tagBytes)), decipher.final()]);
  try {
    return normalizeCloudEntries(JSON.parse(plaintext.toString("utf8")));
  } finally {
    plaintext.fill(0);
  }
}

module.exports = {
  bundleFormatVersion, normalizeCloudEntries, normalizeCloudOrder, reorderCloudEntries, preserveCloudOrder,
  mergeCloudEntries, encryptCloudEntries, decryptCloudEntries,
};
