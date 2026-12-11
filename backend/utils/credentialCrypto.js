const crypto = require("crypto");

const CREDENTIAL_SECRET = process.env.EMAIL_CREDENTIALS_KEY || process.env.JWT_SECRET || "nexera-email-credentials";
const CREDENTIAL_KEY = crypto.createHash("sha256").update(String(CREDENTIAL_SECRET)).digest();

function getCipher() {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", CREDENTIAL_KEY, iv);
  return { cipher, iv };
}

function getDecipher(iv, authTag) {
  return crypto.createDecipheriv("aes-256-gcm", CREDENTIAL_KEY, iv, { authTagLength: 16 });
}

function encryptSecret(value) {
  if (!value) {
    return null;
  }

  const { cipher, iv } = getCipher();
  const encrypted = Buffer.concat([cipher.update(String(value), "utf8"), cipher.final()]);
  const authTag = cipher.getAuthTag();

  return [
    "v1",
    iv.toString("base64url"),
    authTag.toString("base64url"),
    encrypted.toString("base64url"),
  ].join(":");
}

function decryptSecret(payload) {
  if (!payload) {
    return null;
  }

  const value = String(payload);
  const parts = value.split(":");
  if (parts.length !== 4 || parts[0] !== "v1") {
    return value;
  }

  try {
    const iv = Buffer.from(parts[1], "base64url");
    const authTag = Buffer.from(parts[2], "base64url");
    const encrypted = Buffer.from(parts[3], "base64url");
    const decipher = getDecipher(iv, authTag);
    decipher.setAuthTag(authTag);
    return Buffer.concat([decipher.update(encrypted), decipher.final()]).toString("utf8");
  } catch (error) {
    return null;
  }
}

module.exports = {
  decryptSecret,
  encryptSecret,
};
