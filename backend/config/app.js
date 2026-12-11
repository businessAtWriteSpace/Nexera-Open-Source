const express = require("express");
const cors = require("cors");
const helmet = require("helmet");
const cookieParser = require("cookie-parser");
const fs = require("fs");
const path = require("path");
require("dotenv").config({ path: path.join(__dirname, "..", ".env") });

const {
  apiKeyLimiter,
  apiKeyTargetLimiter,
  fullTestLimiter,
  globalLimiter,
  parsePositiveInteger,
} = require("../middleware/rateLimiter");
const {
  v1PublicAuthRouter,
  v1DeveloperAuthRouter,
  v1PlatformAdminAuthRouter,
} = require("../routes/authRoutes");
const integrationRoutes = require("../routes/integrationRoutes");
const oidcRoutes = require("../routes/oidcRoutes");
const oauthRoutes = require("../routes/oauthRoutes");
const createKeynivoRouter = require("../modules/keynivo");
const adminRoutes = require("../roles/admin");
const developerRoutes = require("../roles/developer");
const authMiddleware = require("../middleware/authMiddleware");
const { requireCsrfToken } = require("../middleware/csrfProtection");
const errorHandler = require("../middleware/errorHandler");
const operationsMetrics = require("../middleware/operationsMetrics");
const publicEndpointEvents = require("../middleware/publicEndpointEvents");
const sensitiveResponseFilter = require("../middleware/sensitiveResponseFilter");
const requireConsoleDatabase = require("../middleware/requireConsoleDatabase");
const packageMetadata = require("../package.json");
const { PUBLIC_API_PREFIX, PUBLIC_REALTIME_SOCKET_PATH } = require("./constants");
const {
  isProductionRuntime,
  isSecureProductionOrigin,
  normalizeOriginCandidate,
} = require("../utils/securityConfig");

const app = express();

function parseTrustProxy(value) {
  if (value === undefined || value === null || String(value).trim() === "") {
    return isProductionRuntime() ? 1 : false;
  }

  const normalized = String(value).trim().toLowerCase();
  if (["true", "yes", "on"].includes(normalized)) return true;
  if (["false", "no", "off"].includes(normalized)) return false;

  const parsed = Number(normalized);
  if (Number.isInteger(parsed) && parsed >= 0) return parsed;

  return value;
}

function resolveRequestBodyLimit(value) {
  const normalized = String(value || "").trim().toLowerCase();
  if (/^\d+(b|kb|mb)$/.test(normalized)) {
    return normalized;
  }
  return "256kb";
}

function buildHelmetConfig() {
  const isProduction = isProductionRuntime();
  const developmentConnectSources = isProduction
    ? []
    : ["http://localhost:*", "http://127.0.0.1:*", "ws://localhost:*", "ws://127.0.0.1:*"];

  return {
    contentSecurityPolicy: {
      useDefaults: true,
      directives: {
        defaultSrc: ["'self'"],
        baseUri: ["'self'"],
        objectSrc: ["'none'"],
        formAction: ["'self'"],
        frameAncestors: ["'none'"],
        scriptSrc: ["'self'", "'unsafe-inline'", "https://www.googletagmanager.com", "https://checkout.razorpay.com"],
        scriptSrcAttr: ["'none'"],
        styleSrc: ["'self'", "'unsafe-inline'", "https://fonts.googleapis.com"],
        fontSrc: ["'self'", "data:", "https://fonts.gstatic.com"],
        imgSrc: ["'self'", "data:", "blob:", "https:"],
        connectSrc: [
          "'self'",
          "https://www.google-analytics.com",
          "https://region1.google-analytics.com",
          "https://checkout.razorpay.com",
          "https://api.razorpay.com",
          "https://*.razorpay.com",
          "wss:",
          ...developmentConnectSources,
        ],
        frameSrc: [
          "'self'",
          "data:",
          "blob:",
          "https://api.razorpay.com",
          "https://checkout.razorpay.com",
          "https://*.razorpay.com",
        ],
        workerSrc: ["'self'", "blob:"],
        upgradeInsecureRequests: isProduction ? [] : null,
      },
    },
    crossOriginEmbedderPolicy: false,
    referrerPolicy: { policy: "strict-origin-when-cross-origin" },
  };
}

function canonicalHostname(value) {
  return String(value || "")
    .trim()
    .toLowerCase()
    .replace(/^www\./, "");
}

function collectAllowedOrigins() {
  const developmentOrigins = [
    "http://localhost:5173",
    "http://localhost:5005",
    "http://127.0.0.1:5173",
    "http://127.0.0.1:5005",
  ];
  const isProduction = isProductionRuntime();

  const envOrigins = ["FRONTEND_URL", "APP_URL", "PUBLIC_APP_URL", "CORS_ALLOWED_ORIGINS"]
    .flatMap((key) =>
      process.env[key]
        ? String(process.env[key])
            .split(",")
            .map((origin) => normalizeOriginCandidate(origin))
            .filter(Boolean)
        : []
    )
    .filter((origin) => !isProduction || isSecureProductionOrigin(origin));

  return Array.from(new Set([...(isProduction ? [] : developmentOrigins), ...envOrigins]));
}

function collectAllowedOriginHosts() {
  if (isProductionRuntime()) {
    return [];
  }

  const candidateValues = ["FRONTEND_URL", "APP_URL", "PUBLIC_APP_URL", "CORS_ALLOWED_ORIGINS"]
    .flatMap((key) =>
      process.env[key]
        ? String(process.env[key])
            .split(",")
            .map((origin) => normalizeOriginCandidate(origin))
            .filter(Boolean)
        : []
    );

  return Array.from(
    new Set(
      candidateValues
        .map((origin) => {
          try {
            return new URL(origin).hostname;
          } catch (error) {
            return null;
          }
        })
        .filter(Boolean)
        .flatMap((hostname) => {
          const canonical = canonicalHostname(hostname);
          const variants = [canonical];

          if (hostname.startsWith("www.")) {
            variants.push(hostname);
          } else {
            variants.push(`www.${hostname}`);
          }

          return variants;
        })
    )
  );
}

function resolveFrontendDistDir() {
  const candidateDirs = [
    path.join(__dirname, "..", "dist"),
    path.join(__dirname, "..", "..", "frontend", "dist"),
  ];

  return candidateDirs.find((dir) => fs.existsSync(path.join(dir, "index.html"))) || candidateDirs[0];
}

const allowedOrigins = [
  ...collectAllowedOrigins(),
];
const allowedOriginHosts = collectAllowedOriginHosts();
const frontendDistDir = resolveFrontendDistDir();
const csrfForCookieManagementRoutes = requireCsrfToken({ requireOnlyForCookieAuth: true });
const csrfForBillingRoutes = requireCsrfToken({ skipBearerAuthorization: false, skipMobilePlatform: false });
const publicAuthEndpointEvents = publicEndpointEvents({ surface: "public_auth" });
const integrationEndpointEvents = publicEndpointEvents({ surface: "integration" });
const requestBodyLimit = resolveRequestBodyLimit(process.env.REQUEST_BODY_LIMIT || process.env.API_REQUEST_BODY_LIMIT);
const requestParameterLimit = parsePositiveInteger(process.env.REQUEST_PARAMETER_LIMIT, 100);
const keynivoAppleCallback = `${PUBLIC_API_PREFIX}/keynivo/account/social/apple/callback`;
const apiCors = cors({
  origin(origin, callback) {
    if (!origin || allowedOrigins.includes(origin)) {
      return callback(null, true);
    }

    if (isProductionRuntime()) {
      return callback(new Error("CORS denied"));
    }

    try {
      const parsedOrigin = new URL(origin);
      const originHostname = canonicalHostname(parsedOrigin.hostname);

      if (
        ["http:", "https:"].includes(parsedOrigin.protocol) &&
        allowedOriginHosts.includes(originHostname)
      ) {
        return callback(null, true);
      }
    } catch (error) {
      // fall through to denial
    }

    return callback(new Error("CORS denied"));
  },
  credentials: true,
});

app.set("trust proxy", parseTrustProxy(process.env.TRUST_PROXY));

app.use(helmet(buildHelmetConfig()));
app.use((req, res, next) => {
  if (!req.path.startsWith("/api") && !req.path.startsWith(PUBLIC_API_PREFIX)) {
    return next();
  }

  const origin = req.get("Origin");
  // The provider posts a top-level form. The Keynivo route verifies its one-use state.
  if (req.method === "POST" && req.path === keynivoAppleCallback && req.is("application/x-www-form-urlencoded") &&
      (!origin || origin === "https://appleid.apple.com" || origin === "null")) {
    return next();
  }

  return apiCors(req, res, next);
});
app.use(fullTestLimiter);
app.use(globalLimiter);
app.use(`${PUBLIC_API_PREFIX}/keynivo`, createKeynivoRouter());
app.use(express.json({ limit: requestBodyLimit }));
app.use(express.urlencoded({ extended: false, limit: requestBodyLimit, parameterLimit: requestParameterLimit }));
app.use(cookieParser());
app.use(sensitiveResponseFilter);
app.use(operationsMetrics);
app.use(express.static(frontendDistDir));

app.get("/", (req, res) => {
  const indexPath = path.join(frontendDistDir, "index.html");
  if (fs.existsSync(indexPath)) {
    return res.sendFile(indexPath);
  }

  return res.json({
    name: "Nexera",
    service: "authentication-platform",
    status: "ok",
  });
});

app.get(`${PUBLIC_API_PREFIX}/health`, (_req, res) => {
  return res.json({
    name: "Nexera",
    service: "authentication-platform",
    status: "ok",
    time: new Date().toISOString(),
  });
});

app.get(`${PUBLIC_API_PREFIX}/version`, (_req, res) => {
  return res.json({
    name: "Nexera",
    version: packageMetadata.version || "0.1.0",
    apiPrefix: PUBLIC_API_PREFIX,
    websocketPath: PUBLIC_REALTIME_SOCKET_PATH,
  });
});

app.get(`${PUBLIC_API_PREFIX}/docs/nexera-setup.md`, (req, res, next) => {
  const setupGuidePath = path.join(__dirname, "..", "NexeraSetup.md");
  if (!fs.existsSync(setupGuidePath)) {
    return res.status(404).json({ error: "Nexera setup guide not found." });
  }

  return res.download(setupGuidePath, "NexeraSetup.md", (error) => {
    if (error && !res.headersSent) {
      return next(error);
    }
    return undefined;
  });
});

app.use("/api/admin", requireConsoleDatabase, v1PlatformAdminAuthRouter);
app.use("/api/developer", requireConsoleDatabase, v1DeveloperAuthRouter);
app.use(PUBLIC_API_PREFIX, publicAuthEndpointEvents, oidcRoutes);
app.use(`${PUBLIC_API_PREFIX}/oauth2/introspect`, apiKeyLimiter, apiKeyTargetLimiter);
app.use(`${PUBLIC_API_PREFIX}/oauth2`, publicAuthEndpointEvents, oauthRoutes);
app.use(PUBLIC_API_PREFIX, publicAuthEndpointEvents, v1PublicAuthRouter);
app.use(`${PUBLIC_API_PREFIX}/integration`, integrationEndpointEvents, apiKeyLimiter, apiKeyTargetLimiter, integrationRoutes);

app.use(
  "/api/admin",
  requireConsoleDatabase,
  authMiddleware,
  csrfForCookieManagementRoutes,
  adminRoutes
);
app.use(
  ["/api/developer/billing", "/api/developer/applications/:appId/billing"],
  csrfForBillingRoutes
);
app.use(
  "/api/developer",
  requireConsoleDatabase,
  authMiddleware.authDeveloperConsole,
  csrfForCookieManagementRoutes,
  developerRoutes
);

app.get("*", (req, res, next) => {
  if (req.path.startsWith("/api") || req.path.startsWith(PUBLIC_API_PREFIX)) {
    return next();
  }

  const indexPath = path.join(frontendDistDir, "index.html");
  if (fs.existsSync(indexPath)) {
    return res.sendFile(indexPath);
  }

  return next();
});

app.use(errorHandler);

module.exports = app;
