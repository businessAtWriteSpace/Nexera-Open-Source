const { readFileSync } = require("node:fs");
const { isIP } = require("node:net");
const { isAbsolute } = require("node:path");

function normalize(value) {
  return String(value ?? "").trim();
}

function getDatabaseTransport({ host, port, socketPath, tlsCaFile }) {
  if (socketPath) {
    if (!isAbsolute(socketPath)) {
      throw new Error("The MySQL socket path must be absolute.");
    }
    return { socketPath };
  }

  if (!tlsCaFile) return { host, port };

  if (!host || isIP(host)) {
    throw new Error("MySQL TLS requires a DNS hostname that matches the server certificate.");
  }
  if (!isAbsolute(tlsCaFile)) {
    throw new Error("The MySQL TLS CA file path must be absolute.");
  }
  return {
    host,
    port,
    ssl: { ca: readFileSync(tlsCaFile), rejectUnauthorized: true, verifyIdentity: true },
  };
}

function getDatabaseTransportFromEnv(env, prefix = "DB") {
  const targetHost = normalize(env[`${prefix}_HOST`]);
  const targetPort = normalize(env[`${prefix}_PORT`]);
  const socketPath = normalize(env[`${prefix}_SOCKET_PATH`]) || (!(targetHost || targetPort) ? normalize(env.DB_SOCKET_PATH) : "");
  return getDatabaseTransport({
    host: targetHost || normalize(env.DB_HOST),
    port: Number(targetPort || normalize(env.DB_PORT) || 3306),
    socketPath,
    tlsCaFile: normalize(env[`${prefix}_TLS_CA_FILE`]) || normalize(env.DB_TLS_CA_FILE),
  });
}

module.exports = { getDatabaseTransport, getDatabaseTransportFromEnv };
