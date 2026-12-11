const assert = require("node:assert/strict");
const {
  createCipheriv, createDecipheriv, createPublicKey, diffieHellman, generateKeyPairSync, hkdfSync, randomBytes,
} = require("node:crypto");
const { EventEmitter } = require("node:events");
const { mkdtempSync, readFileSync, rmSync, statSync } = require("node:fs");
const { tmpdir } = require("node:os");
const { join } = require("node:path");
const { Readable } = require("node:stream");
const test = require("node:test");
const { createKeynivoLanAccountRelay } = require("../scripts/keynivoLanAccounts");

const now = 1_800_000_000_000;
const client = { sentAt: now };
const x25519Prefix = Buffer.from("302a300506032b656e032100", "hex");

function access(relay, envelope) {
  const request = Readable.from([Buffer.from(JSON.stringify(envelope))]);
  request.headers = { "content-type": "application/json" };
  return new Promise((resolve) => {
    const response = Object.assign(new EventEmitter(), {
      headersSent: false,
      writeHead(status) { this.headersSent = true; this.status = status; return this; },
      end(body) { resolve({ status: this.status, body: body && JSON.parse(body) }); },
    });
    relay(request, response);
  });
}

function prepare(pin, payload) {
  const { privateKey, publicKey } = generateKeyPairSync("x25519");
  const target = createPublicKey({ key: Buffer.concat([x25519Prefix, Buffer.from(pin, "base64url")]), type: "spki", format: "der" });
  const shared = diffieHellman({ privateKey, publicKey: target });
  const nonce = randomBytes(12);
  const keys = Buffer.from(hkdfSync("sha256", shared, nonce, "Keynivo LAN account test v1", 64));
  const cipher = createCipheriv("aes-256-gcm", keys.subarray(0, 32), nonce);
  const ciphertext = Buffer.concat([cipher.update(JSON.stringify({ ...client, ...payload })), cipher.final(), cipher.getAuthTag()]);
  return {
    envelope: { clientKey: publicKey.export({ format: "jwk" }).x, nonce: nonce.toString("base64url"), ciphertext: ciphertext.toString("base64url") },
    decode({ status, body }) {
      assert.equal(status, 200);
      const encrypted = Buffer.from(body.ciphertext, "base64url");
      const decipher = createDecipheriv("aes-256-gcm", keys.subarray(32), nonce);
      decipher.setAuthTag(encrypted.subarray(-16));
      return JSON.parse(Buffer.concat([decipher.update(encrypted.subarray(0, -16)), decipher.final()]).toString("utf8"));
    },
  };
}

function fixture(t, fetcher) {
  const directory = mkdtempSync(join(tmpdir(), "keynivo-lan-test-"));
  t.after(() => rmSync(directory, { force: true, recursive: true }));
  const privateKeyPath = join(directory, "private");
  const publicKeyPath = join(directory, "public");
  const options = { privateKeyPath, publicKeyPath, port: 5005, now: () => now, fetcher };
  const relay = createKeynivoLanAccountRelay(options);
  const { publicKey: pin } = JSON.parse(readFileSync(publicKeyPath, "utf8"));
  return { relay, pin, options };
}

test("LAN account relay encrypts Test-only responses and keeps a stable private key", async (t) => {
  const calls = [];
  const { relay, pin, options } = fixture(t, async (url, request) => {
    calls.push({ url, request });
    return Response.json({ available: true, methods: { emailPassword: true, google: true, apple: true },
      accountDeletion: true, directAccountDeletion: true, deletionStatus: true, cloudBackup: true, credentialManagement: true },
    { headers: { "X-Keynivo-Local-Test": "1" } });
  });
  createKeynivoLanAccountRelay(options);
  assert.equal(statSync(options.privateKeyPath).mode & 0o777, 0o600);
  assert.deepEqual(JSON.parse(readFileSync(options.publicKeyPath, "utf8")), { publicKey: pin });
  const request = prepare(pin, { method: "GET", operation: "capabilities" });
  const response = await access(relay, request.envelope);
  assert.deepEqual(request.decode(response), { status: 200, body: {
    available: true, methods: { emailPassword: true, google: false, apple: false },
    accountDeletion: true, directAccountDeletion: true, deletionStatus: true, credentialManagement: true,
  } });
  assert.equal(calls[0].url, "http://127.0.0.1:5005/__keynivo_test/account/capabilities");
  assert.deepEqual(await access(relay, request.envelope), { status: 400, body: undefined });
  assert.equal(calls.length, 1);

  const legacy = prepare(pin, { method: "GET", operation: "capabilities", platform: "android", appVersion: "0.0.0" });
  assert.deepEqual(legacy.decode(await access(relay, legacy.envelope)), request.decode(response));
  assert.equal(calls[1].request.headers["X-Keynivo-App-Version"], undefined);
  assert.equal(calls[1].request.headers["X-Keynivo-App-Platform"], undefined);
});

test("LAN account relay rejects stale, tampered, and non-email requests before forwarding", async (t) => {
  const calls = [];
  const { relay, pin } = fixture(t, async (url, request) => {
    calls.push({ url, request });
    return new Response(null, { status: 204 });
  });
  for (const untrusted of [
    { method: "GET", operation: "vault" },
    { method: "POST", operation: "providers/google/link" },
    { method: "GET", operation: "capabilities", sentAt: now - 90_001 },
    { method: "POST", operation: "delete-account/confirm", body: {} },
    { method: "POST", operation: "delete-account/direct", body: {} },
    { method: "POST", operation: "password/change", body: {} },
    { method: "POST", operation: "password-reset/start", authorization: `Bearer ${"A".repeat(43)}`, body: {} },
  ]) {
    assert.equal((await access(relay, prepare(pin, untrusted).envelope)).status, 400);
  }
  const valid = prepare(pin, { method: "POST", operation: "delete-account/confirm",
    authorization: `Bearer ${"A".repeat(43)}`, body: { code: "123456", challenge: "synthetic" } });
  const tampered = Buffer.from(valid.envelope.ciphertext, "base64url");
  tampered[0] ^= 0x01;
  assert.equal((await access(relay, { ...valid.envelope, ciphertext: tampered.toString("base64url") })).status, 400);
  assert.equal(calls.length, 0);
  assert.deepEqual(valid.decode(await access(relay, valid.envelope)), { status: 204, body: null });
  assert.equal(calls[0].url, "http://127.0.0.1:5005/__keynivo_test/account/delete-account/confirm");
  assert.equal(calls[0].request.headers.Authorization, `Bearer ${"A".repeat(43)}`);
  assert.equal(calls[0].request.redirect, "error");

  const body = { challenge: "A".repeat(43), userId: `keynivo_user_${"0".repeat(32)}`, confirmed: true };
  const direct = prepare(pin, { method: "POST", operation: "delete-account/direct", body,
    authorization: `Bearer ${"A".repeat(43)}` });
  assert.deepEqual(direct.decode(await access(relay, direct.envelope)), { status: 204, body: null });
  assert.equal(calls[1].url, "http://127.0.0.1:5005/__keynivo_test/account/delete-account/direct");
  assert.equal(calls[1].request.headers.Authorization, `Bearer ${"A".repeat(43)}`);
  assert.deepEqual(JSON.parse(calls[1].request.body), body);

  const reset = prepare(pin, { method: "POST", operation: "password-reset/start", body: { email: "fixture@example.invalid" } });
  assert.deepEqual(reset.decode(await access(relay, reset.envelope)), { status: 204, body: null });
  assert.equal(calls[2].url, "http://127.0.0.1:5005/__keynivo_test/account/password-reset/start");
  assert.equal(calls[2].request.headers.Authorization, undefined);
});
