const {
  createCipheriv, createDecipheriv, createPrivateKey, createPublicKey, diffieHellman,
  generateKeyPairSync, hkdfSync, randomBytes,
} = require("node:crypto");
const { lstatSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } = require("node:fs");
const { dirname } = require("node:path");

const lanAccountPath = "/__keynivo_test/lan-account";
const accountPrefix = "/__keynivo_test/account/";
const keyContext = "Keynivo LAN account test v1";
const x25519Prefix = Buffer.from("302a300506032b656e032100", "hex");
const maxEnvelope = 16 * 1024;
const maxAccountBody = 4 * 1024;
const requestWindow = 90_000;
const maxRecentRequests = 4096;
const maxInFlight = 16;
const getters = new Set(["capabilities", "me"]);
const deletionOperations = ["delete-account/start", "delete-account/confirm", "delete-account/direct", "delete-account/status"];
const credentialOperations = ["email-change/start", "email-change/confirm", "password/change"];
const posters = new Set(["signup", "verify-email", "login", "logout", "password-reset/start", "password-reset/confirm",
  ...deletionOperations, ...credentialOperations]);
const protectedOperations = new Set(["me", "logout", ...deletionOperations, ...credentialOperations]);
const unavailable = { status: 503, body: { error: "test_server_unavailable" } };

function decode(value, length) {
  if (typeof value !== "string" || !/^[A-Za-z0-9_-]+$/.test(value)) throw new Error("Invalid encoding.");
  const bytes = Buffer.from(value, "base64url");
  if ((length !== undefined && bytes.length !== length) || bytes.toString("base64url") !== value) {
    throw new Error("Invalid encoding.");
  }
  return bytes;
}

function loadPrivateKey(path) {
  try {
    const file = lstatSync(path);
    if (!file.isFile() || file.mode & 0o077) throw new Error("The Keynivo LAN Test private key must be a private file.");
    const key = createPrivateKey({ key: decode(readFileSync(path, "utf8").trim()), type: "pkcs8", format: "der" });
    if (key.asymmetricKeyType !== "x25519") throw new Error("Invalid Keynivo LAN Test private key.");
    return key;
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
    const { privateKey } = generateKeyPairSync("x25519");
    try {
      writeFileSync(path, `${privateKey.export({ format: "der", type: "pkcs8" }).toString("base64url")}\n`, {
        flag: "wx", mode: 0o600,
      });
    } catch (writeError) {
      if (writeError.code === "EEXIST") return loadPrivateKey(path);
      throw writeError;
    }
    return privateKey;
  }
}

function publishPublicKey(path, privateKey) {
  const { x: publicKey } = createPublicKey(privateKey).export({ format: "jwk" });
  decode(publicKey, 32);
  mkdirSync(dirname(path), { recursive: true });
  const pending = `${path}.${randomBytes(12).toString("hex")}.tmp`;
  try {
    writeFileSync(pending, `${JSON.stringify({ publicKey })}\n`, { flag: "wx", mode: 0o600 });
    renameSync(pending, path);
  } finally {
    rmSync(pending, { force: true });
  }
}

async function readEnvelope(request) {
  const chunks = [];
  let length = 0;
  for await (const bytes of request.iterator({ destroyOnReturn: false })) {
    length += bytes.length;
    if (length > maxEnvelope) throw new RangeError("Account request too large.");
    chunks.push(bytes);
  }
  const envelope = JSON.parse(Buffer.concat(chunks, length).toString("utf8"));
  if (!envelope || typeof envelope !== "object" || Array.isArray(envelope) || Object.keys(envelope).length !== 3) {
    throw new Error("Invalid account envelope.");
  }
  return envelope;
}

function requestKeys(privateKey, rawPublicKey, nonce) {
  const publicKey = createPublicKey({ key: Buffer.concat([x25519Prefix, rawPublicKey]), type: "spki", format: "der" });
  const shared = diffieHellman({ privateKey, publicKey });
  try {
    return Buffer.from(hkdfSync("sha256", shared, nonce, keyContext, 64));
  } finally {
    shared.fill(0);
  }
}

function openRequest(key, nonce, ciphertext) {
  if (ciphertext.length <= 16) throw new Error("Invalid account ciphertext.");
  const decipher = createDecipheriv("aes-256-gcm", key, nonce);
  decipher.setAuthTag(ciphertext.subarray(-16));
  const plaintext = Buffer.concat([decipher.update(ciphertext.subarray(0, -16)), decipher.final()]);
  try {
    return JSON.parse(plaintext.toString("utf8"));
  } finally {
    plaintext.fill(0);
  }
}

function sealResponse(key, nonce, value) {
  const cipher = createCipheriv("aes-256-gcm", key, nonce);
  const plaintext = Buffer.from(JSON.stringify(value), "utf8");
  try {
    return Buffer.concat([cipher.update(plaintext), cipher.final(), cipher.getAuthTag()]).toString("base64url");
  } finally {
    plaintext.fill(0);
  }
}

function validateRequest(value, now) {
  if (!value || typeof value !== "object" || Array.isArray(value) ||
      !Number.isSafeInteger(value.sentAt) || Math.abs(value.sentAt - now) > requestWindow ||
      !((value.method === "GET" && getters.has(value.operation)) || (value.method === "POST" && posters.has(value.operation)))) {
    throw new Error("Invalid account request.");
  }
  const needsAuth = protectedOperations.has(value.operation);
  if (needsAuth ? typeof value.authorization !== "string" || !/^Bearer [A-Za-z0-9_-]{43}$/.test(value.authorization)
    : value.authorization !== undefined) {
    throw new Error("Invalid account authorization.");
  }
  if (value.method === "GET" && value.body !== undefined) throw new Error("Invalid account body.");
  if (value.body !== undefined && (!value.body || typeof value.body !== "object" || Array.isArray(value.body))) {
    throw new Error("Invalid account body.");
  }
  const body = value.body === undefined ? undefined : JSON.stringify(value.body);
  if (body && Buffer.byteLength(body) > maxAccountBody) throw new Error("Invalid account body.");
  return { ...value, body };
}

async function forwardAccount(fetcher, port, request, signal) {
  const headers = {
    Accept: "application/json",
    "Cache-Control": "no-store",
    ...(request.authorization && { Authorization: request.authorization }),
    ...(request.body && { "Content-Type": "application/json" }),
  };
  const upstream = await fetcher(`http://127.0.0.1:${port}${accountPrefix}${request.operation}`, {
    method: request.method, body: request.body, headers, redirect: "error", signal,
  });
  if (request.operation === "capabilities" && upstream.headers.get("X-Keynivo-Local-Test") !== "1") return unavailable;
  if (upstream.status === 204) return { status: 204, body: null };
  const body = await upstream.json();
  if (request.operation !== "capabilities" || !upstream.ok) return { status: upstream.status, body };
  return { status: upstream.status, body: {
    available: body?.available === true && body.methods?.emailPassword === true,
    methods: { emailPassword: body?.methods?.emailPassword === true, google: false, apple: false },
    ...(body?.credentialManagement === true && { credentialManagement: true }),
    ...(body?.accountDeletion === true && { accountDeletion: true }),
    ...(body?.directAccountDeletion === true && { directAccountDeletion: true }),
    ...(body?.deletionStatus === true && { deletionStatus: true }),
  } };
}

function createKeynivoLanAccountRelay({ port, privateKeyPath, publicKeyPath, fetcher = fetch, now = Date.now }) {
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("Invalid Keynivo Test relay port.");
  const privateKey = loadPrivateKey(privateKeyPath);
  publishPublicKey(publicKeyPath, privateKey);
  const seen = new Map();
  let active = 0;

  return (request, response) => {
    const json = /^application\/json(?:\s*;|$)/i.test(request.headers["content-type"] || "");
    if (!json || request.headers["content-encoding"] || Number(request.headers["content-length"]) > maxEnvelope) {
      response.writeHead(400, { "Cache-Control": "no-store" }).end();
      return;
    }
    if (active >= maxInFlight) {
      response.writeHead(429, { "Cache-Control": "no-store" }).end();
      return;
    }
    active++;
    const controller = new AbortController();
    response.once("close", () => controller.abort());
    void (async () => {
      let keys;
      try {
        const { clientKey, nonce: encodedNonce, ciphertext } = await readEnvelope(request);
        const at = now();
        for (const [key, deadline] of seen) if (deadline < at) seen.delete(key);
        const replayKey = `${clientKey}.${encodedNonce}`;
        if (seen.has(replayKey) || seen.size >= maxRecentRequests) throw new Error("Duplicate account request.");
        const nonce = decode(encodedNonce, 12);
        keys = requestKeys(privateKey, decode(clientKey, 32), nonce);
        const inner = validateRequest(openRequest(keys.subarray(0, 32), nonce, decode(ciphertext)), at);
        seen.set(replayKey, inner.sentAt + requestWindow);
        const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(30_000)]);
        const result = await forwardAccount(fetcher, port, inner, signal).catch(() => unavailable);
        if (controller.signal.aborted) return;
        const encrypted = sealResponse(keys.subarray(32), nonce, result);
        response.writeHead(200, { "Cache-Control": "no-store", "Content-Type": "application/json" })
          .end(JSON.stringify({ ciphertext: encrypted }));
      } catch {
        if (!controller.signal.aborted && !response.headersSent) {
          response.writeHead(400, { "Cache-Control": "no-store" }).end();
        }
      } finally {
        keys?.fill(0);
        active--;
      }
    })();
  };
}

module.exports = { createKeynivoLanAccountRelay, lanAccountPath };
