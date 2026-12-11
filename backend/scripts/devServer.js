const { createServer } = require("node:http");
const { BlockList } = require("node:net");
const { networkInterfaces } = require("node:os");
const { resolve } = require("node:path");
const {
  assertSelectedKeynivoTestDatabase,
  loadKeynivoTestDatabaseConfig,
} = require("../modules/keynivo/testDatabase");
const { PUBLIC_API_PREFIX } = require("../config/constants");
const { createKeynivoLanAccountRelay, lanAccountPath } = require("./keynivoLanAccounts");

const loopback = "127.0.0.1";
const localTestAccountPrefix = "/__keynivo_test/account/";
const accountPath = `${PUBLIC_API_PREFIX}/keynivo/account/`;
const testAccountGets = new Set(["capabilities", "me", "vault"]);
const testAccountPosts = new Set(["signup", "verify-email", "login", "logout",
  "delete-account/start", "delete-account/confirm", "delete-account/direct", "delete-account/status",
  "email-change/start", "email-change/confirm", "password/change", "password-reset/start", "password-reset/confirm"]);
const lanHealthPath = `${PUBLIC_API_PREFIX}/health`;
const privateNetworks = new BlockList();
privateNetworks.addSubnet("10.0.0.0", 8);
privateNetworks.addSubnet("172.16.0.0", 12);
privateNetworks.addSubnet("192.168.0.0", 16);

let pool;
let closeRealtime = () => {};
let closeCredentials = async () => {};
let stopping = false;
const servers = [];

function stop(exitCode) {
  if (stopping) return;
  stopping = true;
  process.exitCode = exitCode;
  closeRealtime();
  for (const server of servers) {
    server.close();
    server.closeAllConnections();
  }
  void Promise.allSettled([closeCredentials(), pool?.end()]);
}

function listen(server, host, port) {
  servers.push(server);
  return new Promise((bound, reject) => {
    server.once("error", reject);
    server.listen(port, host, bound);
  });
}

function privateInterfaces() {
  const addresses = new Map();
  for (const entry of Object.values(networkInterfaces()).flat()) {
    if (entry.internal || entry.family !== "IPv4" || !privateNetworks.check(entry.address)) continue;
    const prefix = Number(entry.cidr?.split("/")[1]);
    if (!Number.isInteger(prefix) || prefix < 1) continue;
    const subnet = new BlockList();
    subnet.addSubnet(entry.address, prefix);
    addresses.set(entry.address, subnet);
  }
  return addresses;
}

function acceptsLocalTestAccountRequest(method, operation) {
  if (method === "GET") return testAccountGets.has(operation);
  if (method === "PUT") return operation === "vault";
  if (method !== "POST") return false;
  return testAccountPosts.has(operation) ||
    /^social\/(google|apple)\/(start|complete)$/.test(operation) ||
    /^providers\/(google|apple)\/(start|preview|link|unlink)$/.test(operation);
}

async function start() {
  const database = loadKeynivoTestDatabaseConfig({ env: {}, requireProductionDatabase: true });

  Object.assign(process.env, {
    NODE_ENV: "development",
    APP_ENV: "development",
    DB_ENV: "test",
    NEXERA_LOCAL_DEV: "true",
    TRUST_PROXY: "false",
    DB_NAME: database.database,
    DB_TEST_NAME: database.database,
    DB_TEST_HOST: database.host || "",
    DB_TEST_PORT: String(database.port || 3306),
    DB_TEST_SOCKET_PATH: database.socketPath || "",
    DB_TEST_USER: database.user,
    DB_TEST_PASSWORD: database.password,
    KEYNIVO_PROD_ACCOUNTS_ENABLED: "false",
  });

  pool = require("../config/db");
  const connection = await pool.getConnection();
  try {
    await assertSelectedKeynivoTestDatabase(connection, database.database);
    await connection.execute("SELECT id FROM KeynivoUsers LIMIT 0");
  } finally {
    connection.release();
  }
  if (stopping) return;

  const app = require("../config/app");
  const { attachRealtimeServer, closeRealtimeServer } = require("../services/realtimeSocketService");
  closeRealtime = closeRealtimeServer;
  closeCredentials = require("../middleware/apiKeyAuth").closeCredentialPools;
  const port = Number(process.env.PORT || 5005);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("Set a valid backend PORT.");

  const localHosts = new Set([`${loopback}:${port}`, `localhost:${port}`]);
  const localRequest = (request) => localHosts.has(request.headers.host);
  const local = createServer((request, response) => {
    if (!localRequest(request)) {
      response.writeHead(421).end();
      return;
    }
    const path = request.url?.split("?", 1)[0];
    if (path?.startsWith(localTestAccountPrefix)) {
      const operation = path.slice(localTestAccountPrefix.length);
      if (!acceptsLocalTestAccountRequest(request.method, operation)) {
        response.writeHead(404, { "Cache-Control": "no-store" }).end();
        return;
      }
      if (operation === "capabilities") response.setHeader("X-Keynivo-Local-Test", "1");
      request.url = `${accountPath}${operation}`;
    }
    app(request, response);
  });
  await listen(local, loopback, port);
  if (stopping) return;
  attachRealtimeServer(local, localRequest);
  console.log(`Nexera development API on http://${loopback}:${port} using the verified Test database.`);

  const lanAccount = createKeynivoLanAccountRelay({
    port,
    privateKeyPath: resolve(__dirname, "../.env.keynivo-lan-test"),
    publicKeyPath: resolve(__dirname, "../../mobile/keynivo-app/.expo/keynivo-lan-test.json"),
  });
  for (const [host, subnet] of privateInterfaces()) {
    const lan = createServer((request, response) => {
      const path = request.url?.split("?", 1)[0];
      const { authorization, cookie } = request.headers;
      const address = request.socket.remoteAddress;
      if (request.headers.host !== `${host}:${port}` ||
          authorization || cookie || !address || !privateNetworks.check(address) || !subnet.check(address)) {
        response.writeHead(404, { "Cache-Control": "no-store" }).end();
        return;
      }
      if (request.method === "POST" && request.url === lanAccountPath) return lanAccount(request, response);
      if (request.method === "GET" && path === lanHealthPath) return app(request, response);
      response.writeHead(404, { "Cache-Control": "no-store" }).end();
    });
    await listen(lan, host, port);
    if (stopping) return;
    console.log(`Nexera development health check on http://${host}:${port}`);
  }
  console.log("Keynivo encrypted LAN Test account relay is ready for Expo Go.");
}

process.once("SIGINT", () => stop(0));
process.once("SIGTERM", () => stop(0));

start().catch((error) => {
  if (stopping) return;
  console.error("Nexera development startup failed.", error.code || error.message);
  stop(1);
});
