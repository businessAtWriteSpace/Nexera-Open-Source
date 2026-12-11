const express = require("express");
const pool = require("../../../config/db");
const { recordAuditLog } = require("../../../services/authService");

const router = express.Router({ mergeParams: true });

function parseAppId(value) {
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : null;
}

function parseResourceId(value) {
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : null;
}

function normalizeBooleanCandidate(value, fallback = false) {
  if (value === undefined || value === null) {
    return fallback;
  }

  if (typeof value === "boolean") {
    return value;
  }

  if (typeof value === "string") {
    const normalized = value.trim().toLowerCase();
    if (["true", "1", "yes", "on"].includes(normalized)) return true;
    if (["false", "0", "no", "off"].includes(normalized)) return false;
  }

  return fallback;
}

function normalizeBaseUrlCandidate(value) {
  if (!value) {
    return null;
  }

  const raw = String(value).trim().toLowerCase();
  if (!raw) {
    return null;
  }

  const candidate = /^https?:\/\//i.test(raw) ? raw : `https://${raw}`;

  try {
    const parsed = new URL(candidate);
    if (!["http:", "https:"].includes(parsed.protocol)) {
      return null;
    }
    if (parsed.username || parsed.password || parsed.hash || parsed.search) {
      return null;
    }
    if (parsed.pathname && parsed.pathname !== "/") {
      return null;
    }
    return parsed.origin;
  } catch (error) {
    return null;
  }
}

function normalizeOriginCandidate(value) {
  if (!value) {
    return null;
  }

  try {
    const parsed = new URL(String(value).trim());
    if (!["http:", "https:"].includes(parsed.protocol)) {
      return null;
    }
    if (parsed.username || parsed.password || parsed.hash || parsed.search) {
      return null;
    }
    if (parsed.pathname && parsed.pathname !== "/") {
      return null;
    }
    return parsed.origin;
  } catch (error) {
    return null;
  }
}

function normalizeRedirectUriCandidate(value) {
  if (!value) {
    return null;
  }

  try {
    const parsed = new URL(String(value).trim());
    if (!["http:", "https:"].includes(parsed.protocol)) {
      return null;
    }
    if (parsed.username || parsed.password || parsed.hash) {
      return null;
    }
    return parsed.toString();
  } catch (error) {
    return null;
  }
}

function normalizeDomainCandidate(value) {
  if (!value) {
    return null;
  }

  const raw = String(value).trim().toLowerCase();
  if (!raw) {
    return null;
  }

  let candidate = raw;
  if (!/^https?:\/\//i.test(candidate)) {
    candidate = `https://${candidate}`;
  }

  try {
    const parsed = new URL(candidate);
    if (!["http:", "https:"].includes(parsed.protocol)) {
      return null;
    }
    if (parsed.username || parsed.password || parsed.hash || parsed.search) {
      return null;
    }
    if (parsed.pathname && parsed.pathname !== "/") {
      return null;
    }
    if (parsed.port) {
      return null;
    }
    return parsed.hostname.toLowerCase();
  } catch (error) {
    return null;
  }
}

async function getOwnedApplication(appId, tenantId) {
  if (!appId) {
    return null;
  }

  const [rows] = await pool.execute(
    `SELECT app_id, tenant_id, name, primary_base_url, status
     FROM Applications
     WHERE app_id = ? AND tenant_id = ?
     LIMIT 1`,
    [appId, tenantId]
  );

  return rows[0] || null;
}

async function ensureNoCrossTenantBaseUrlCollision({ tenantId, appId, baseUrl }) {
  const [rows] = await pool.execute(
    `SELECT app_id, tenant_id, primary_base_url
     FROM Applications
     WHERE primary_base_url IS NOT NULL`,
    []
  );

  for (const row of rows) {
    if (Number(row.app_id) === Number(appId) && Number(row.tenant_id) === Number(tenantId)) {
      continue;
    }

    const existing = normalizeBaseUrlCandidate(row.primary_base_url);
    if (existing && existing === baseUrl) {
      return {
        conflict: true,
        source: "Applications.primary_base_url",
      };
    }
  }

  const [domainRows] = await pool.execute(
    `SELECT d.domain, a.app_id, a.tenant_id
     FROM ApplicationDomains d
     INNER JOIN Applications a ON a.app_id = d.app_id
     WHERE d.status = 'active'`,
    []
  );

  for (const row of domainRows) {
    if (Number(row.app_id) === Number(appId) && Number(row.tenant_id) === Number(tenantId)) {
      continue;
    }

    const domain = normalizeDomainCandidate(row.domain);
    if (domain && `https://${domain}` === baseUrl) {
      return {
        conflict: true,
        source: "ApplicationDomains.domain",
      };
    }
  }

  return { conflict: false };
}

async function ensureNoCrossTenantDomainCollision({ tenantId, appId, domain }) {
  const [domainRows] = await pool.execute(
    `SELECT d.domain, a.app_id, a.tenant_id, a.primary_base_url
     FROM ApplicationDomains d
     INNER JOIN Applications a ON a.app_id = d.app_id
     WHERE d.status = 'active'`,
    []
  );

  for (const row of domainRows) {
    if (Number(row.app_id) === Number(appId) && Number(row.tenant_id) === Number(tenantId)) {
      continue;
    }

    const existingDomain = normalizeDomainCandidate(row.domain);
    if (existingDomain && existingDomain === domain) {
      return {
        conflict: true,
        source: "ApplicationDomains.domain",
      };
    }

    const baseUrl = normalizeBaseUrlCandidate(row.primary_base_url);
    if (baseUrl) {
      try {
        const host = new URL(baseUrl).hostname.toLowerCase();
        if (host === domain) {
          return {
            conflict: true,
            source: "Applications.primary_base_url",
          };
        }
      } catch (error) {
        // Ignore invalid stored URLs and continue.
      }
    }
  }

  return { conflict: false };
}

async function ensureNoCrossTenantExactUrlCollision({ tenantId, appId, table, column, value }) {
  const [rows] = await pool.execute(
    `SELECT t.${column} AS value, t.app_id, a.tenant_id
     FROM ${table} t
     INNER JOIN Applications a ON a.app_id = t.app_id
     WHERE t.status = 'active'
       AND t.${column} = ?`,
    [value]
  );

  for (const row of rows) {
    if (Number(row.app_id) === Number(appId) && Number(row.tenant_id) === Number(tenantId)) {
      continue;
    }

    return {
      conflict: true,
      source: table,
    };
  }

  const [applicationRows] = await pool.execute(
    `SELECT a.app_id, a.tenant_id, a.primary_base_url, d.domain
     FROM Applications a
     LEFT JOIN ApplicationDomains d
       ON d.app_id = a.app_id
      AND d.status = 'active'
      AND d.is_primary = 1
     WHERE a.status = 'active'`,
    []
  );

  for (const row of applicationRows) {
    if (Number(row.app_id) === Number(appId) && Number(row.tenant_id) === Number(tenantId)) {
      continue;
    }

    const baseUrl = normalizeBaseUrlCandidate(row.primary_base_url);
    if (baseUrl && baseUrl === value) {
      return {
        conflict: true,
        source: "Applications.primary_base_url",
      };
    }

    const primaryDomain = normalizeDomainCandidate(row.domain);
    if (primaryDomain && `https://${primaryDomain}` === value) {
      return {
        conflict: true,
        source: "ApplicationDomains.domain",
      };
    }
  }

  return { conflict: false };
}

async function clearPrimaryDomainForApp(appId) {
  await pool.execute(
    `UPDATE ApplicationDomains
     SET is_primary = FALSE
     WHERE app_id = ?`,
    [appId]
  );
}

async function promoteFallbackPrimaryDomain(appId, tenantId) {
  const [rows] = await pool.execute(
    `SELECT domain_id, domain
     FROM ApplicationDomains
     WHERE app_id = ?
       AND status = 'active'
       AND is_primary = FALSE
     ORDER BY created_at ASC
     LIMIT 1`,
    [appId]
  );

  const nextDomain = rows[0];
  if (!nextDomain) {
    await pool.execute(
      `UPDATE Applications
       SET primary_base_url = NULL
       WHERE app_id = ? AND tenant_id = ?`,
      [appId, tenantId]
    );
    return null;
  }

  await pool.execute(
    `UPDATE ApplicationDomains
     SET is_primary = TRUE
     WHERE domain_id = ?`,
    [nextDomain.domain_id]
  );

  const nextBaseUrl = `https://${normalizeDomainCandidate(nextDomain.domain)}`;
  await pool.execute(
    `UPDATE Applications
     SET primary_base_url = ?
     WHERE app_id = ? AND tenant_id = ?`,
    [nextBaseUrl, appId, tenantId]
  );

  return nextDomain;
}

async function findExactValueRow({ appId, table, column, idColumn, value }) {
  const [rows] = await pool.execute(
    `SELECT ${idColumn} AS item_id, ${column} AS value, status
     FROM ${table}
     WHERE app_id = ? AND ${column} = ?
     LIMIT 1`,
    [appId, value]
  );

  return rows[0] || null;
}

async function findExactValueRowById({ appId, table, column, idColumn, itemId }) {
  const [rows] = await pool.execute(
    `SELECT ${idColumn} AS item_id, ${column} AS value, status
     FROM ${table}
     WHERE app_id = ? AND ${idColumn} = ?
     LIMIT 1`,
    [appId, itemId]
  );

  return rows[0] || null;
}

function createExactUrlRoutes({
  table,
  column,
  idColumn,
  responseKey,
  responseItemKey,
  singularLabel,
  eventAdded,
  eventDisabled,
  normalize,
}) {
  const route = express.Router({ mergeParams: true });

  route.get("/", async (req, res, next) => {
    try {
      const appId = parseAppId(req.params.appId);
      const app = await getOwnedApplication(appId, req.auth.tenantId);
      if (!app) {
        return res.status(404).json({ error: "Application not found." });
      }

      const [rows] = await pool.execute(
        `SELECT ${idColumn} AS item_id, ${column} AS value, status, created_at
         FROM ${table}
         WHERE app_id = ?
         ORDER BY created_at ASC`,
        [appId]
      );

      res.json({ [responseKey]: rows });
    } catch (error) {
      next(error);
    }
  });

  route.post("/", async (req, res, next) => {
    try {
      const appId = parseAppId(req.params.appId);
      const app = await getOwnedApplication(appId, req.auth.tenantId);
      if (!app) {
        return res.status(404).json({ error: "Application not found." });
      }

      const normalizedValue = normalize(req.body.value);
      if (!normalizedValue) {
        return res.status(400).json({ error: `Valid ${singularLabel} is required.` });
      }

      const collision = await ensureNoCrossTenantExactUrlCollision({
        tenantId: req.auth.tenantId,
        appId,
        table,
        column,
        value: normalizedValue,
      });

      if (collision.conflict) {
        return res.status(409).json({ error: `This ${singularLabel} is already used by another tenant.` });
      }

      const existingRow = await findExactValueRow({
        appId,
        table,
        column,
        idColumn,
        value: normalizedValue,
      });

      if (existingRow?.status === "active") {
        return res.status(200).json({
          message: `${singularLabel} already exists.`,
          [responseItemKey]: {
            itemId: existingRow.item_id,
            value: existingRow.value,
            status: existingRow.status,
          },
        });
      }

      if (existingRow?.status === "disabled") {
        await pool.execute(
          `UPDATE ${table}
           SET status = 'active'
           WHERE ${idColumn} = ?`,
          [existingRow.item_id]
        );

        await recordAuditLog({
          tenantId: req.auth.tenantId,
          appId,
          actorRole: "developer",
          actorId: req.auth.userId,
          eventType: eventAdded,
          meta: { value: normalizedValue, reactivated: true },
          ipAddress: req.ip,
          userAgent: req.get("user-agent"),
        });

        return res.status(200).json({
          message: `${singularLabel} reactivated successfully.`,
          [responseItemKey]: {
            itemId: existingRow.item_id,
            value: normalizedValue,
            status: "active",
          },
        });
      }

      const [result] = await pool.execute(
        `INSERT INTO ${table}
          (tenant_id, app_id, ${column}, status)
         VALUES (?, ?, ?, 'active')`,
        [req.auth.tenantId, appId, normalizedValue]
      );

      await recordAuditLog({
        tenantId: req.auth.tenantId,
        appId,
        actorRole: "developer",
        actorId: req.auth.userId,
        eventType: eventAdded,
        meta: { value: normalizedValue },
        ipAddress: req.ip,
        userAgent: req.get("user-agent"),
      });

      res.status(201).json({
        message: `${singularLabel} added successfully.`,
        [responseItemKey]: {
          itemId: result.insertId,
          value: normalizedValue,
          status: "active",
        },
      });
    } catch (error) {
      next(error);
    }
  });

  route.delete(`/:itemId`, async (req, res, next) => {
    try {
      const appId = parseAppId(req.params.appId);
      const itemId = parseResourceId(req.params.itemId);
      const app = await getOwnedApplication(appId, req.auth.tenantId);
      if (!app) {
        return res.status(404).json({ error: "Application not found." });
      }

      const row = await findExactValueRowById({
        appId,
        table,
        column,
        idColumn,
        itemId,
      });

      if (!row) {
        return res.status(404).json({ error: `${singularLabel} not found.` });
      }

      await pool.execute(
        `UPDATE ${table}
         SET status = 'disabled'
         WHERE ${idColumn} = ?`,
        [itemId]
      );

      await recordAuditLog({
        tenantId: req.auth.tenantId,
        appId,
        actorRole: "developer",
        actorId: req.auth.userId,
        eventType: eventDisabled,
        meta: { value: row.value },
        ipAddress: req.ip,
        userAgent: req.get("user-agent"),
      });

      res.json({
        message: `${singularLabel} disabled successfully.`,
      });
    } catch (error) {
      next(error);
    }
  });

  return route;
}

router.get("/domains", async (req, res, next) => {
  try {
    const appId = parseAppId(req.params.appId);
    const app = await getOwnedApplication(appId, req.auth.tenantId);
    if (!app) {
      return res.status(404).json({ error: "Application not found." });
    }

    const [rows] = await pool.execute(
      `SELECT domain_id, domain, is_primary, status, created_at
       FROM ApplicationDomains
       WHERE app_id = ?
       ORDER BY is_primary DESC, created_at ASC`,
      [appId]
    );

    res.json({ application: app, domains: rows });
  } catch (error) {
    next(error);
  }
});

router.post("/domains", async (req, res, next) => {
  try {
    const appId = parseAppId(req.params.appId);
    const app = await getOwnedApplication(appId, req.auth.tenantId);
    if (!app) {
      return res.status(404).json({ error: "Application not found." });
    }

    const normalizedDomain = normalizeDomainCandidate(req.body.domain);
    if (!normalizedDomain) {
      return res.status(400).json({ error: "Valid domain is required." });
    }

    const collision = await ensureNoCrossTenantDomainCollision({
      tenantId: req.auth.tenantId,
      appId,
      domain: normalizedDomain,
    });
    if (collision.conflict) {
      return res.status(409).json({ error: "This domain is already used by another tenant." });
    }

    const makePrimary = normalizeBooleanCandidate(req.body.isPrimary, false);

    const [existingRows] = await pool.execute(
      `SELECT domain_id, domain, is_primary, status
       FROM ApplicationDomains
       WHERE app_id = ? AND domain = ?
       LIMIT 1`,
      [appId, normalizedDomain]
    );

    const existingDomain = existingRows[0] || null;
    if (existingDomain) {
      await pool.execute(
        `UPDATE ApplicationDomains
         SET status = 'active',
             is_primary = ?
         WHERE domain_id = ?`,
        [makePrimary || Boolean(existingDomain.is_primary), existingDomain.domain_id]
      );

      if (makePrimary || (!app.primary_base_url && !existingDomain.is_primary)) {
        await clearPrimaryDomainForApp(appId);
        await pool.execute(
          `UPDATE ApplicationDomains
           SET is_primary = TRUE
           WHERE domain_id = ?`,
          [existingDomain.domain_id]
        );
        await pool.execute(
          `UPDATE Applications
           SET primary_base_url = ?
           WHERE app_id = ? AND tenant_id = ?`,
          [`https://${normalizedDomain}`, appId, req.auth.tenantId]
        );
      }

      await recordAuditLog({
        tenantId: req.auth.tenantId,
        appId,
        actorRole: "developer",
        actorId: req.auth.userId,
        eventType: "developer.domain_added",
        meta: { domain: normalizedDomain, isPrimary: makePrimary || Boolean(existingDomain.is_primary), reactivated: true },
        ipAddress: req.ip,
        userAgent: req.get("user-agent"),
      });

      return res.status(200).json({
        message: "Domain updated successfully.",
        domain: {
          domainId: existingDomain.domain_id,
          domain: normalizedDomain,
          isPrimary: makePrimary || Boolean(existingDomain.is_primary),
          status: "active",
        },
      });
    }

    if (makePrimary) {
      await clearPrimaryDomainForApp(appId);
    }

    const [result] = await pool.execute(
      `INSERT INTO ApplicationDomains
        (tenant_id, app_id, domain, is_primary, status)
       VALUES (?, ?, ?, ?, 'active')`,
      [req.auth.tenantId, appId, normalizedDomain, makePrimary]
    );

    if (makePrimary || !(app.primary_base_url || "")) {
      const nextBaseUrl = `https://${normalizedDomain}`;
      await pool.execute(
        `UPDATE Applications
         SET primary_base_url = ?
         WHERE app_id = ? AND tenant_id = ?`,
        [nextBaseUrl, appId, req.auth.tenantId]
      );
    }

    await recordAuditLog({
      tenantId: req.auth.tenantId,
      appId,
      actorRole: "developer",
      actorId: req.auth.userId,
      eventType: "developer.domain_added",
      meta: { domain: normalizedDomain, isPrimary: makePrimary },
      ipAddress: req.ip,
      userAgent: req.get("user-agent"),
    });

    res.status(201).json({
      message: "Domain added successfully.",
      domain: {
        domainId: result.insertId,
        domain: normalizedDomain,
        isPrimary: makePrimary,
        status: "active",
      },
    });
  } catch (error) {
    next(error);
  }
});

router.patch("/domains/:domainId/primary", async (req, res, next) => {
  try {
    const appId = parseAppId(req.params.appId);
    const domainId = parseResourceId(req.params.domainId);
    const app = await getOwnedApplication(appId, req.auth.tenantId);
    if (!app) {
      return res.status(404).json({ error: "Application not found." });
    }

    const [rows] = await pool.execute(
      `SELECT domain_id, domain, status
       FROM ApplicationDomains
       WHERE app_id = ? AND domain_id = ?
       LIMIT 1`,
      [appId, domainId]
    );

    const domainRow = rows[0];
    if (!domainRow || domainRow.status !== "active") {
      return res.status(404).json({ error: "Domain not found." });
    }

    await clearPrimaryDomainForApp(appId);
    await pool.execute(
      `UPDATE ApplicationDomains
       SET is_primary = TRUE
       WHERE domain_id = ?`,
      [domainId]
    );

    const nextBaseUrl = `https://${normalizeDomainCandidate(domainRow.domain)}`;
    await pool.execute(
      `UPDATE Applications
       SET primary_base_url = ?
       WHERE app_id = ? AND tenant_id = ?`,
      [nextBaseUrl, appId, req.auth.tenantId]
    );

    await recordAuditLog({
      tenantId: req.auth.tenantId,
      appId,
      actorRole: "developer",
      actorId: req.auth.userId,
      eventType: "developer.domain_primary_set",
      meta: { domainId, domain: domainRow.domain },
      ipAddress: req.ip,
      userAgent: req.get("user-agent"),
    });

    res.json({
      message: "Primary domain updated successfully.",
    });
  } catch (error) {
    next(error);
  }
});

router.delete("/domains/:domainId", async (req, res, next) => {
  try {
    const appId = parseAppId(req.params.appId);
    const domainId = parseResourceId(req.params.domainId);
    const app = await getOwnedApplication(appId, req.auth.tenantId);
    if (!app) {
      return res.status(404).json({ error: "Application not found." });
    }

    const [rows] = await pool.execute(
      `SELECT domain_id, domain, is_primary, status
       FROM ApplicationDomains
       WHERE app_id = ? AND domain_id = ?
       LIMIT 1`,
      [appId, domainId]
    );

    const domainRow = rows[0];
    if (!domainRow) {
      return res.status(404).json({ error: "Domain not found." });
    }

    await pool.execute(
      `UPDATE ApplicationDomains
       SET status = 'disabled',
           is_primary = FALSE
       WHERE domain_id = ?`,
      [domainId]
    );

    if (Boolean(domainRow.is_primary)) {
      await promoteFallbackPrimaryDomain(appId, req.auth.tenantId);
    }

    await recordAuditLog({
      tenantId: req.auth.tenantId,
      appId,
      actorRole: "developer",
      actorId: req.auth.userId,
      eventType: "developer.domain_disabled",
      meta: { domainId, domain: domainRow.domain },
      ipAddress: req.ip,
      userAgent: req.get("user-agent"),
    });

    res.json({
      message: "Domain disabled successfully.",
    });
  } catch (error) {
    next(error);
  }
});

router.use(
  "/redirect-uris",
  createExactUrlRoutes({
    table: "ApplicationRedirectUris",
    column: "redirect_uri",
    idColumn: "redirect_uri_id",
    responseKey: "redirectUris",
    responseItemKey: "redirectUri",
    singularLabel: "redirect URI",
    eventAdded: "developer.redirect_uri_added",
    eventDisabled: "developer.redirect_uri_disabled",
    normalize: normalizeRedirectUriCandidate,
  })
);

router.use(
  "/allowed-origins",
  createExactUrlRoutes({
    table: "ApplicationAllowedOrigins",
    column: "allowed_origin",
    idColumn: "origin_id",
    responseKey: "allowedOrigins",
    responseItemKey: "allowedOrigin",
    singularLabel: "allowed origin",
    eventAdded: "developer.allowed_origin_added",
    eventDisabled: "developer.allowed_origin_disabled",
    normalize: normalizeOriginCandidate,
  })
);

router.use(
  "/logout-redirect-uris",
  createExactUrlRoutes({
    table: "ApplicationLogoutRedirectUris",
    column: "logout_redirect_uri",
    idColumn: "logout_redirect_uri_id",
    responseKey: "logoutRedirectUris",
    responseItemKey: "logoutRedirectUri",
    singularLabel: "logout redirect URI",
    eventAdded: "developer.logout_redirect_uri_added",
    eventDisabled: "developer.logout_redirect_uri_disabled",
    normalize: normalizeRedirectUriCandidate,
  })
);

module.exports = router;
