const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const repoRoot = path.join(__dirname, "..", "..");

function readRepoFile(relativePath) {
  return fs.readFileSync(path.join(repoRoot, relativePath), "utf8");
}

test("middleware examples are syntax-checkable JavaScript", () => {
  const source = readRepoFile("backend/examples/nexeraMiddlewareExamples.js");
  assert.doesNotThrow(() => new vm.Script(source));
});

test("OpenAPI and Postman docs cover canonical v1 validation routes", () => {
  const openApi = readRepoFile("openapi.yaml");
  const postman = JSON.parse(readRepoFile("postman_collection.json"));
  const publicDocs = readRepoFile("frontend/src/pages/Public/apiDocs/endpointDocsData.js");
  const postmanText = JSON.stringify(postman);
  const requiredRoutes = [
    "/public/api/v1/health",
    "/public/api/v1/version",
    "/public/api/v1/docs/nexera-setup.md",
    "/public/api/v1/users/me",
    "/public/api/v1/sessions/passkeys/login/options",
    "/public/api/v1/sessions/passkeys/login/verify",
    "/public/api/v1/sessions/mfa/totp/verify",
    "/public/api/v1/sessions/mfa/totp/enrollment/options",
    "/public/api/v1/sessions/mfa/totp/enrollment/verify",
    "/public/api/v1/users/me/passkeys",
    "/public/api/v1/users/me/passkeys/register/options",
    "/public/api/v1/users/me/passkeys/register/verify",
    "/public/api/v1/users/me/mfa/totp",
    "/public/api/v1/users/me/mfa/totp/enrollment/options",
    "/public/api/v1/users/me/mfa/totp/enrollment/verify",
    "/public/api/v1/users/me/mfa/totp/recovery-codes/rotate",
    "/public/api/v1/sessions/social/facebook/complete",
    "/public/api/v1/users/me/social/facebook",
    "/public/api/v1/sessions/social/apple/complete",
    "/public/api/v1/users/me/social/apple",
    "/public/api/v1/tokens/refresh",
    "/public/api/v1/integration/sessions/validate",
    "/public/api/v1/integration/tokens/validate",
    "/public/api/v1/oauth2/introspect",
    "/public/api/v1/security/csrf",
    "/public/api/v1/.well-known/jwks.json",
    "/public/api/v1/integration/application/config",
    "/public/api/v1/integration/revocations",
    "/public/api/v1/integration/revocations/check",
  ];

  for (const route of requiredRoutes) {
    const openApiRoute = route.replace(/social\/(?:google|facebook|apple)(?=\/|$)/, "social/{provider}");
    assert.ok(openApi.includes(route) || openApi.includes(openApiRoute), `OpenAPI missing ${route}`);
    assert.ok(postmanText.includes(route), `Postman collection missing ${route}`);
    assert.ok(publicDocs.includes(route), `Public API docs missing ${route}`);
  }
});

test("public docs state social login credential requirements and explain validation modes", () => {
  const homeDocs = readRepoFile("frontend/src/pages/Public/apiDocs/sections/home.jsx");
  const endpointDocs = readRepoFile("frontend/src/pages/Public/apiDocs/endpointDocsData.js");

  assert.ok(homeDocs.includes("Google, Facebook/Meta, and Apple sign up and sign in complete through Nexera"));
  assert.ok(endpointDocs.includes("Google, Facebook/Meta, and Apple sign up and sign in require app-owned provider credentials"));
  assert.ok(endpointDocs.includes('label: "Google Auth"'));
  assert.ok(endpointDocs.includes('label: "Facebook/Meta Auth"'));
  assert.ok(endpointDocs.includes('label: "Apple Auth"'));
  assert.equal(endpointDocs.includes('label: "Social auth"'), false);
  assert.ok(endpointDocs.includes("/public/api/v1/sessions/social/facebook/complete"));
  assert.ok(endpointDocs.includes("/public/api/v1/users/me/social/facebook"));
  assert.ok(endpointDocs.includes("/public/api/v1/users/me/social/facebook/complete"));
  assert.ok(endpointDocs.includes("/public/api/v1/sessions/social/apple/complete"));
  assert.ok(endpointDocs.includes("/public/api/v1/users/me/social/apple"));
  assert.ok(endpointDocs.includes("/public/api/v1/users/me/social/apple/complete"));
  assert.ok(homeDocs.includes("Central validation:"));
  assert.ok(homeDocs.includes("Local JWT verification:"));
  assert.ok(homeDocs.includes("Hybrid mode:"));
});

test("public docs frame passkeys as tenant-application only", () => {
  const openApi = readRepoFile("openapi.yaml");
  const postmanText = readRepoFile("postman_collection.json");
  const endpointDocs = readRepoFile("frontend/src/pages/Public/apiDocs/endpointDocsData.js");
  const setupGuide = readRepoFile("backend/NexeraSetup.md");
  const endpointMatrix = readRepoFile("Endpoint.md");

  for (const [artifactName, contents] of Object.entries({ openApi, postmanText, endpointDocs, setupGuide, endpointMatrix })) {
    assert.ok(contents.includes("tenant-application") || contents.includes("tenant-owned applications"), `${artifactName} must describe passkeys as tenant-app use`);
    assert.ok(contents.includes("dashboard") && contents.includes("passkey"), `${artifactName} must state dashboard login is not the passkey surface`);
  }

  assert.equal(endpointDocs.includes("The origin must be Nexera-hosted or registered on the application."), false);
  assert.equal(setupGuide.includes("Nexera-hosted origin"), false);
});

test("public docs frame authenticator-app 2FA as tenant-application only", () => {
  const openApi = readRepoFile("openapi.yaml");
  const postmanText = readRepoFile("postman_collection.json");
  const endpointDocs = readRepoFile("frontend/src/pages/Public/apiDocs/endpointDocsData.js");
  const setupGuide = readRepoFile("backend/NexeraSetup.md");
  const endpointMatrix = readRepoFile("Endpoint.md");

  for (const [artifactName, contents] of Object.entries({ openApi, postmanText, endpointDocs, setupGuide, endpointMatrix })) {
    assert.ok(contents.includes("tenant-application") || contents.includes("tenant-owned applications"), `${artifactName} must describe TOTP as tenant-app use`);
    assert.ok(contents.includes("dashboard") && (contents.includes("TOTP") || contents.includes("authenticator-app 2FA")), `${artifactName} must state dashboard login is not the TOTP surface`);
  }

  assert.ok(setupGuide.includes("totpMfaPolicy"));
  assert.ok(endpointDocs.includes("/public/api/v1/sessions/mfa/totp/verify"));
  assert.ok(openApi.includes("/public/api/v1/users/me/mfa/totp/recovery-codes/rotate"));
});

test("public docs render full endpoint URLs from the Vite endpoint env key", () => {
  const panels = readRepoFile("frontend/src/pages/Public/apiDocs/components/DocsPanels.jsx");
  const frontendEnvExample = readRepoFile("frontend/.env.example");
  const homeDocs = readRepoFile("frontend/src/pages/Public/apiDocs/sections/home.jsx");
  const endpointDocs = readRepoFile("frontend/src/pages/Public/apiDocs/endpointDocsData.js");

  assert.ok(panels.includes("import.meta.env.VITE_ENDPOINT_URL"));
  assert.ok(frontendEnvExample.includes("VITE_ENDPOINT_URL=http://localhost:5005"));
  assert.equal(homeDocs.includes("VITE_ENDPOINT_URL"), false);
  assert.equal(endpointDocs.includes("VITE_ENDPOINT_URL"), false);
});

test("public docs artifacts do not expose internal console or private operations routes", () => {
  const artifacts = {
    openApi: readRepoFile("openapi.yaml"),
    postman: readRepoFile("postman_collection.json"),
    publicDocs: readRepoFile("frontend/src/pages/Public/apiDocs/endpointDocsData.js"),
  };
  const forbiddenRoutes = [
    "/api/developer",
    "/api/admin",
    "/api/auth/v1/health/metrics",
    "/api/auth/v1/health/ready",
    "/api/auth/v1/ready",
    "/public/api/v1/oauth2/signing-keys/status",
  ];

  for (const [artifactName, contents] of Object.entries(artifacts)) {
    for (const route of forbiddenRoutes) {
      assert.equal(contents.includes(route), false, `${artifactName} exposes ${route}`);
    }
  }
});

test("public docs artifacts do not expose legacy public auth prefixes", () => {
  const artifacts = {
    openApi: readRepoFile("openapi.yaml"),
    postman: readRepoFile("postman_collection.json"),
    publicDocs: readRepoFile("frontend/src/pages/Public/apiDocs/endpointDocsData.js"),
    setupGuide: readRepoFile("backend/NexeraSetup.md"),
  };
  const legacyPublicRoutes = [
    "/api/auth/v1/health",
    "/api/auth/v1/version",
    "/api/auth/v1/docs/nexera-setup.md",
    "/api/auth/v1/security/csrf",
    "/api/auth/v1/users",
    "/api/auth/v1/sessions",
    "/api/auth/v1/tokens",
    "/api/auth/v1/integration",
    "/api/auth/v1/oauth2",
    "/api/auth/v1/.well-known",
    "/api/auth/v1/clients",
  ];

  for (const [artifactName, contents] of Object.entries(artifacts)) {
    for (const route of legacyPublicRoutes) {
      assert.equal(contents.includes(route), false, `${artifactName} exposes legacy public route ${route}`);
    }
  }
});

test("public docs artifacts do not ask for internal scope IDs", () => {
  const artifacts = {
    openApi: readRepoFile("openapi.yaml"),
    postman: readRepoFile("postman_collection.json"),
    publicDocs: readRepoFile("frontend/src/pages/Public/apiDocs/endpointDocsData.js"),
    publicDocsHome: readRepoFile("frontend/src/pages/Public/apiDocs/sections/home.jsx"),
  };
  const forbiddenTerms = [
    "tenant_id",
    "app_id",
    "tenantId",
    "appId",
    "tenant_user_id",
    "tenant_user",
    "roleCode",
    "role_code",
    "apiKeyRecordId",
    "revocationEventId",
    "client_id",
    "public_user_id",
    "public_role_id",
    "public_session_id",
    "required_public_role_ids",
    "tenant, app",
    "/apps/",
    "client_42",
    "client_example",
    "nexera_client_example",
  ];

  for (const [artifactName, contents] of Object.entries(artifacts)) {
    for (const term of forbiddenTerms) {
      assert.equal(contents.includes(term), false, `${artifactName} exposes ${term}`);
    }
  }
});

test("console management routes stay behind database, session, and role guards", () => {
  const appConfig = readRepoFile("backend/config/app.js");
  const developerRouter = readRepoFile("backend/roles/developer/index.js");
  const adminRouter = readRepoFile("backend/roles/admin/index.js");

  assert.ok(appConfig.includes('"/api/developer"'), "Developer management route must be mounted.");
  assert.ok(appConfig.includes('"/api/admin"'), "Admin management route must be mounted.");
  assert.ok(appConfig.includes("req.path.startsWith(PUBLIC_API_PREFIX)"), "Public routes must be handled as API traffic.");
  assert.ok(appConfig.includes("authMiddleware"), "Management routes must stay behind authMiddleware.");
  assert.ok(appConfig.includes("csrfForCookieManagementRoutes"), "Cookie-authenticated management routes must enforce CSRF.");
  assert.ok(developerRouter.includes('router.use(requireRole("developer"));'));
  assert.ok(adminRouter.includes('router.use(requireRole("admin"));'));
});
