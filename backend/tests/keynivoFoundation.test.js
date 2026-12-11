const test = require("node:test");
const assert = require("node:assert/strict");
const { IncomingMessage, ServerResponse } = require("node:http");
const { Socket } = require("node:net");
const { PUBLIC_API_PREFIX } = require("../config/constants");
const pool = require("../config/db");

const KEYNIVO_BASE_PATH = `${PUBLIC_API_PREFIX}/keynivo`;
const appPath = require.resolve("../config/app");

function request(app, path, { method = "GET", body } = {}) {
  const socket = new Socket();
  Object.defineProperty(socket, "remoteAddress", { value: "127.0.0.1" });
  const req = new IncomingMessage(socket);
  req.url = path;
  req.method = method;
  if (body) {
    req.headers["content-type"] = "application/json";
    req.headers["content-length"] = String(Buffer.byteLength(body));
    req.push(body);
  }
  req.push(null);

  const res = new ServerResponse(req);
  return new Promise((resolve, reject) => {
    res.end = (chunk) => {
      res.emit("finish");
      resolve({ status: res.statusCode, headers: res.getHeaders(), body: JSON.parse(chunk.toString()) });
    };
    app.handle(req, res, (error) => reject(error || new Error(`Unhandled request: ${path}`)));
  });
}

async function withApp(t, capabilitiesFlag, verify) {
  const originalFlag = process.env.KEYNIVO_CAPABILITIES_ENABLED;
  process.env.KEYNIVO_CAPABILITIES_ENABLED = capabilitiesFlag;
  try {
    delete require.cache[appPath];
    const databaseMethods = ["execute", "query", "getConnection"].map((name) =>
      t.mock.method(pool, name, async () => {
        throw new Error("Unexpected database access");
      })
    );
    const app = require(appPath);
    await verify(app);
    for (const method of databaseMethods) {
      assert.equal(method.mock.callCount(), 0);
    }
  } finally {
    delete require.cache[appPath];
    if (originalFlag === undefined) {
      delete process.env.KEYNIVO_CAPABILITIES_ENABLED;
    } else {
      process.env.KEYNIVO_CAPABILITIES_ENABLED = originalFlag;
    }
  }
}

test("Keynivo capability discovery defaults to unavailable", async (t) => {
  await withApp(t, "", async (app) => {
    const response = await request(app, `${KEYNIVO_BASE_PATH}/capabilities`);
    assert.equal(response.status, 404);
    assert.equal(response.headers["cache-control"], "no-store");
    assert.deepEqual(response.body, { error: "Not found." });

    const health = await request(app, `${PUBLIC_API_PREFIX}/health`);
    assert.equal(health.status, 200);
    assert.equal(health.body.name, "Nexera");
  });
});

test("enabling Keynivo discovery leaves cloud routes unavailable", async (t) => {
  await withApp(t, "true", async (app) => {
    const capabilities = await request(app, `${KEYNIVO_BASE_PATH}/capabilities`);
    assert.equal(capabilities.status, 200);
    assert.equal(capabilities.headers["cache-control"], "no-store");
    assert.deepEqual(capabilities.body, {
      product: "Keynivo",
      mode: "offline",
      cloud: { signIn: false, backup: false, synchronization: false },
    });

    const vault = await request(app, `${KEYNIVO_BASE_PATH}/vault`);
    assert.equal(vault.status, 404);
    assert.deepEqual(vault.body, { error: "Not found." });

    for (const path of ["/connection", "/vault", "/devices", "/capabilities"]) {
      const response = await request(app, `${KEYNIVO_BASE_PATH}${path}`, {
        method: "POST",
        body: "{",
      });
      assert.equal(response.status, 404);
      assert.deepEqual(response.body, { error: "Not found." });
    }
  });
});

test("retired Keynivo version discovery returns a noncached 404", async (t) => {
  await withApp(t, "true", async (app) => {
    const response = await request(app, `${KEYNIVO_BASE_PATH}/version?platform=android&version=1.0.5`);
    assert.equal(response.status, 404);
    assert.equal(response.headers["cache-control"], "no-store");
    assert.deepEqual(response.body, { error: "Not found." });
  });
});
