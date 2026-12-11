import apiClient from "./apiClient";

const DEVELOPER_API_BASE = "/api/developer";

function toBoolean(value) {
  return value === true || value === 1 || value === "1";
}

const ROLE_TIMEOUT_LIMITS = {
  hours: 24,
  days: 30,
  months: 36,
};

const AUTH_MODE_LABELS = {
  central_session: "Central validation",
  local_jwt: "Local JWT verification",
  hybrid: "Hybrid validation",
};

function normalizeTimeoutUnit(value, fallback = "hours") {
  const normalized = String(value || "").trim().toLowerCase();
  return ROLE_TIMEOUT_LIMITS[normalized] ? normalized : fallback;
}

function validateTimeoutValue(label, value, unit, fallbackUnit = "hours") {
  const normalizedUnit = normalizeTimeoutUnit(unit, fallbackUnit);
  const limit = ROLE_TIMEOUT_LIMITS[normalizedUnit];
  const rawValue = String(value ?? "").trim();

  if (!rawValue) {
    const error = new Error(`${label} is required.`);
    error.statusCode = 400;
    throw error;
  }

  if (!/^\d+$/.test(rawValue)) {
    const error = new Error(`${label} must be a whole number.`);
    error.statusCode = 400;
    throw error;
  }

  const parsed = Number(rawValue);
  if (parsed < 1 || parsed > limit) {
    const error = new Error(`${label} must be between 1 and ${limit} ${normalizedUnit}.`);
    error.statusCode = 400;
    throw error;
  }

  return parsed;
}

function normalizeApiCredentials(raw) {
  const source = raw || {};

  return {
    live: {
      apiKeyId: source.live?.apiKeyId ?? source.live?.api_key_id ?? null,
      apiKeySecret: source.live?.apiKeySecret ?? source.live?.api_key_secret ?? null,
    },
    test: {
      apiKeyId: source.test?.apiKeyId ?? source.test?.api_key_id ?? null,
      apiKeySecret: source.test?.apiKeySecret ?? source.test?.api_key_secret ?? null,
    },
  };
}

function normalizeApplication(raw) {
  if (!raw) {
    return null;
  }

  return {
    appId: raw.appId ?? raw.app_id ?? null,
    tenantId: raw.tenantId ?? raw.tenant_id ?? null,
    name: raw.name ?? "",
    appType: raw.appType ?? raw.app_type ?? "web_spa",
    clientType: raw.clientType ?? raw.client_type ?? "public",
    environment: raw.environment ?? "production",
    primaryBaseUrl: raw.primaryBaseUrl ?? raw.primary_base_url ?? null,
    status: raw.status ?? "active",
    setupStatus: raw.setupStatus ?? raw.setup_status ?? "draft",
    serviceStatus: raw.serviceStatus ?? raw.service_status ?? "active",
    serviceStopReason: raw.serviceStopReason ?? raw.service_stop_reason ?? "none",
    serviceStoppedAt: raw.serviceStoppedAt ?? raw.service_stopped_at ?? null,
    billingStatus:
      raw.billingStatus ??
      raw.billing_status ??
      raw.paymentState?.billingStatus ??
      raw.payment_state?.billing_status ??
      null,
    billingServiceStopReason:
      raw.billingServiceStopReason ??
      raw.billing_service_stop_reason ??
      raw.paymentState?.serviceStopReason ??
      raw.payment_state?.service_stop_reason ??
      null,
    emailSetupStatus: raw.emailSetupStatus ?? raw.email_setup_status ?? "required",
    supportsWeb: toBoolean(raw.supportsWeb ?? raw.supports_web),
    supportsMobile: toBoolean(raw.supportsMobile ?? raw.supports_mobile),
    authMode: raw.authMode ?? raw.auth_mode ?? "central_session",
    allowCentralValidation: toBoolean(raw.allowCentralValidation ?? raw.allow_central_validation),
    issueJwtAccessTokens: toBoolean(raw.issueJwtAccessTokens ?? raw.issue_jwt_access_tokens),
    issueIdTokens: toBoolean(raw.issueIdTokens ?? raw.issue_id_tokens),
    allowRevocationFeed: toBoolean(raw.allowRevocationFeed ?? raw.allow_revocation_feed),
    accessTokenTtlSeconds: Number(raw.accessTokenTtlSeconds ?? raw.access_token_ttl_seconds ?? 900),
    idTokenTtlSeconds: Number(raw.idTokenTtlSeconds ?? raw.id_token_ttl_seconds ?? 900),
    refreshTokenTtlSeconds: Number(raw.refreshTokenTtlSeconds ?? raw.refresh_token_ttl_seconds ?? 2592000),
    clientId: raw.clientId ?? raw.client_id ?? null,
    clientSecretHash: raw.clientSecretHash ?? raw.client_secret_hash ?? null,
    apiKeySecret: raw.apiKeySecret ?? raw.api_key_secret ?? null,
    testApiKeyId: raw.testApiKeyId ?? raw.test_api_key_id ?? null,
    testApiKeySecret: raw.testApiKeySecret ?? raw.test_api_key_secret ?? null,
    apiCredentials: normalizeApiCredentials(raw.apiCredentials ?? raw.api_credentials),
    apiCredentialsGeneratedAt: raw.apiCredentialsGeneratedAt ?? raw.api_credentials_generated_at ?? null,
    webSessionTimeoutHours: raw.webSessionTimeoutHours ?? raw.web_session_timeout_hours ?? null,
    mobileSessionTimeoutMonths: raw.mobileSessionTimeoutMonths ?? raw.mobile_session_timeout_months ?? null,
    requireEmailVerification: toBoolean(raw.requireEmailVerification ?? raw.require_email_verification),
    createdAt: raw.createdAt ?? raw.created_at ?? null,
    updatedAt: raw.updatedAt ?? raw.updated_at ?? null,
    setupProgress: raw.setupProgress
      ? {
          hasRoles: Boolean(raw.setupProgress.hasRoles),
          roleCount: Number(raw.setupProgress.roleCount || 0),
          hasBaseUrl: Boolean(raw.setupProgress.hasBaseUrl),
          hasEmailConfig: Boolean(raw.setupProgress.hasEmailConfig),
          emailSetupStatus: raw.setupProgress.emailSetupStatus ?? raw.setup_progress?.email_setup_status ?? "required",
          hasApiCredentials: Boolean(raw.setupProgress.hasApiCredentials),
          readyForActivation: Boolean(raw.setupProgress.readyForActivation),
        }
      : null,
  };
}

function normalizeVerificationGuide(raw) {
  const source = raw?.data || raw || {};
  return {
    ...source,
    issuer: source.issuer ?? null,
    audience: source.audience ?? null,
    jwksUrl: source.jwksUrl ?? source.jwks_url ?? source.endpoints?.jwks_url ?? null,
    introspectionUrl: source.introspectionUrl ?? source.introspection_url ?? source.endpoints?.introspection_url ?? null,
    revocationUrl: source.revocationUrl ?? source.revocation_url ?? source.endpoints?.revocation_url ?? null,
    sessionValidationUrl:
      source.sessionValidationUrl ?? source.session_validation_url ?? source.endpoints?.session_validation_url ?? null,
    tokenValidationUrl:
      source.tokenValidationUrl ?? source.token_validation_url ?? source.endpoints?.token_validation_url ?? null,
    centralValidationUrl:
      source.centralValidationUrl ?? source.central_validation_url ?? source.endpoints?.central_validation_url ??
      source.endpoints?.session_validation_url ?? null,
    revocationFeedUrl:
      source.revocationFeedUrl ?? source.revocation_feed_url ?? source.endpoints?.revocation_feed_url ?? null,
    revocationCheckUrl:
      source.revocationCheckUrl ?? source.revocation_check_url ?? source.endpoints?.revocation_check_url ?? null,
    endpoints: source.endpoints || {},
    cache: source.cache || {},
    sampleMiddleware: source.sampleMiddleware ?? source.sample_middleware ?? null,
    expectedClaims: source.expectedClaims ?? source.expected_claims ?? null,
    requiredClaims: source.requiredClaims ?? source.required_claims ?? [],
  };
}

function normalizeSigningKeyStatus(raw) {
  const source = raw?.data || raw || {};
  return {
    ...source,
    ready: toBoolean(source.ready),
    missingActiveSigningKey: toBoolean(source.missingActiveSigningKey ?? source.missing_active_signing_key),
    activeKid: source.activeKid ?? source.active_kid ?? null,
    previousKids: source.previousKids ?? source.previous_kids ?? [],
    keysInJwks: source.keysInJwks ?? source.keys_in_jwks ?? [],
    readiness: source.readiness ?? null,
  };
}

function normalizeApiKey(raw) {
  if (!raw) {
    return null;
  }

  let permissionScopes = raw.permissionScopes ?? raw.permission_scope_json ?? [];
  if (typeof permissionScopes === "string") {
    try {
      permissionScopes = JSON.parse(permissionScopes);
    } catch (error) {
      permissionScopes = [];
    }
  }

  return {
    apiKeyRecordId: raw.apiKeyRecordId ?? raw.api_key_record_id ?? null,
    apiKeyId: raw.apiKeyId ?? raw.api_key_id ?? null,
    name: raw.name ?? "",
    status: raw.status ?? "active",
    environment: raw.environment ?? "production",
    permissionScopes: Array.isArray(permissionScopes) ? permissionScopes : [],
    lastUsedAt: raw.lastUsedAt ?? raw.last_used_at ?? null,
    rotatedAt: raw.rotatedAt ?? raw.rotated_at ?? null,
    createdAt: raw.createdAt ?? raw.created_at ?? null,
  };
}

function normalizeRole(raw) {
  if (!raw) {
    return null;
  }

  return {
    publicRoleId: raw.publicRoleId ?? raw.public_role_id ?? null,
    tenantRoleId: raw.tenantRoleId ?? raw.tenant_role_id ?? raw.publicRoleId ?? raw.public_role_id ?? null,
    tenantId: raw.tenantId ?? raw.tenant_id ?? null,
    appId: raw.appId ?? raw.app_id ?? null,
    roleCode: raw.roleCode ?? raw.role_code ?? null,
    roleName: raw.roleName ?? raw.role_name ?? "",
    status: raw.status ?? "active",
    permissionsJson: raw.permissionsJson ?? raw.permissions_json ?? null,
    webSessionTimeoutValue: raw.webSessionTimeoutValue ?? raw.web_session_timeout_value ?? 10,
    webSessionTimeoutUnit: raw.webSessionTimeoutUnit ?? raw.web_session_timeout_unit ?? "hours",
    mobileSessionTimeoutValue: raw.mobileSessionTimeoutValue ?? raw.mobile_session_timeout_value ?? 6,
    mobileSessionTimeoutUnit: raw.mobileSessionTimeoutUnit ?? raw.mobile_session_timeout_unit ?? "months",
    requireSignupOtp: toBoolean(raw.requireSignupOtp ?? raw.require_signup_otp),
    totpMfaPolicy: ["off", "optional", "required"].includes(String(raw.totpMfaPolicy ?? raw.totp_mfa_policy ?? "").toLowerCase())
      ? String(raw.totpMfaPolicy ?? raw.totp_mfa_policy).toLowerCase()
      : "optional",
  };
}

function normalizeSocialProvider(raw) {
  if (!raw) {
    return null;
  }

  return {
    id: raw.id ?? raw.applicationSocialProviderId ?? raw.application_social_provider_id ?? null,
    provider: raw.provider ?? "",
    configured: toBoolean(raw.configured),
    clientId: raw.clientId ?? raw.client_id ?? "",
    hasClientSecret: toBoolean(raw.hasClientSecret ?? raw.has_client_secret),
    teamId: raw.teamId ?? raw.team_id ?? raw.appleTeamId ?? raw.apple_team_id ?? "",
    keyId: raw.keyId ?? raw.key_id ?? raw.appleKeyId ?? raw.apple_key_id ?? "",
    hasPrivateKey: toBoolean(raw.hasPrivateKey ?? raw.has_private_key),
    createdAt: raw.createdAt ?? raw.created_at ?? null,
    updatedAt: raw.updatedAt ?? raw.updated_at ?? null,
  };
}

function normalizeEmailTemplate(raw) {
  if (!raw) {
    return null;
  }

  return {
    templateHtmlSignup: raw.templateHtmlSignup ?? raw.template_html_signup ?? raw.templateHtml ?? null,
    templateHtmlLogin: raw.templateHtmlLogin ?? raw.template_html_login ?? null,
    templateHtmlForgotPassword:
      raw.templateHtmlForgotPassword ?? raw.template_html_forgot_password ?? null,
    templateHtmlEmailVerification:
      raw.templateHtmlEmailVerification ?? raw.template_html_email_verification ?? null,
    templateHtmlEmailChangeOtp:
      raw.templateHtmlEmailChangeOtp ?? raw.template_html_email_change_otp ?? null,
    templateHtml: raw.templateHtml ?? raw.template_html ?? raw.templateHtmlSignup ?? raw.template_html_signup ?? null,
  };
}

function buildRoleUpdatePayload(draft, { supportsWeb = true, supportsMobile = true } = {}) {
  const payload = {
    roleName: String(draft?.roleName || "").trim(),
    status: draft?.status,
    requireSignupOtp: Boolean(draft?.requireSignupOtp),
    totpMfaPolicy: ["off", "optional", "required"].includes(String(draft?.totpMfaPolicy || "").toLowerCase())
      ? String(draft.totpMfaPolicy).toLowerCase()
      : "optional",
  };

  if (supportsWeb) {
    payload.webSessionTimeoutUnit = normalizeTimeoutUnit(draft?.webSessionTimeoutUnit, "hours");
    payload.webSessionTimeoutValue = validateTimeoutValue(
      "Web timeout",
      draft?.webSessionTimeoutValue,
      payload.webSessionTimeoutUnit,
      "hours"
    );
  }

  if (supportsMobile) {
    payload.mobileSessionTimeoutUnit = normalizeTimeoutUnit(draft?.mobileSessionTimeoutUnit, "months");
    payload.mobileSessionTimeoutValue = validateTimeoutValue(
      "Mobile timeout",
      draft?.mobileSessionTimeoutValue,
      payload.mobileSessionTimeoutUnit,
      "months"
    );
  }

  return payload;
}

function normalizeBillingProfile(raw) {
  if (!raw) {
    return null;
  }

  return {
    tenantBillingProfileId: raw.tenantBillingProfileId ?? raw.tenant_billing_profile_id ?? null,
    tenantId: raw.tenantId ?? raw.tenant_id ?? null,
    billingCurrency: raw.billingCurrency ?? raw.billing_currency ?? "INR",
    billingTimezone: raw.billingTimezone ?? raw.billing_timezone ?? "Asia/Kolkata",
    billingStatus: raw.billingStatus ?? raw.billing_status ?? "active",
    serviceStoppedAt: raw.serviceStoppedAt ?? raw.service_stopped_at ?? null,
    serviceStopReason: raw.serviceStopReason ?? raw.service_stop_reason ?? "none",
    outstandingAmountInr: Number(raw.outstandingAmountInr ?? raw.outstanding_amount_inr ?? 0),
    createdAt: raw.createdAt ?? raw.created_at ?? null,
    updatedAt: raw.updatedAt ?? raw.updated_at ?? null,
  };
}

function normalizeBillingPolicy(raw) {
  if (!raw) {
    return {
      paymentRequired: false,
      billingNotRequired: true,
      billingSettingsAvailable: true,
      noCardRequired: true,
      nodeEnv: "development",
      tenantId: null,
    };
  }

  return {
    tenantId: raw.tenantId ?? raw.tenant_id ?? null,
    nodeEnv: raw.nodeEnv ?? raw.node_env ?? "development",
    paymentRequired: toBoolean(raw.paymentRequired ?? raw.payment_required),
    noCardRequired: raw.noCardRequired !== undefined || raw.no_card_required !== undefined
      ? toBoolean(raw.noCardRequired ?? raw.no_card_required)
      : true,
    billingNotRequired: toBoolean(raw.billingNotRequired ?? raw.billing_not_required),
    billingSettingsAvailable: raw.billingSettingsAvailable !== undefined || raw.billing_settings_available !== undefined
      ? toBoolean(raw.billingSettingsAvailable ?? raw.billing_settings_available)
      : true,
  };
}

function normalizeBillingApplication(raw) {
  if (!raw) {
    return null;
  }

  return {
    appId: raw.appId ?? raw.app_id ?? null,
    name: raw.name ?? "",
    status: raw.status ?? "active",
    setupStatus: raw.setupStatus ?? raw.setup_status ?? "draft",
    serviceStatus: raw.serviceStatus ?? raw.service_status ?? "active",
    serviceStopReason: raw.serviceStopReason ?? raw.service_stop_reason ?? "none",
    serviceStoppedAt: raw.serviceStoppedAt ?? raw.service_stopped_at ?? null,
  };
}

function normalizeBillingOverview(data) {
  return {
    profile: normalizeBillingProfile(data.profile),
    policy: normalizeBillingPolicy(data.policy),
    applications: Array.isArray(data.applications) ? data.applications.map(normalizeBillingApplication) : [],
    invoices: Array.isArray(data.invoices) ? data.invoices.map(normalizeBillingInvoice) : [],
    pricing: data.pricing ?? null,
  };
}

function resolveBillingRoute(appId, suffix = "") {
  if (appId) {
    return `${DEVELOPER_API_BASE}/applications/${appId}/billing${suffix}`;
  }

  return `${DEVELOPER_API_BASE}/billing${suffix}`;
}

function normalizeBillingInvoiceLineItem(raw) {
  if (!raw) {
    return null;
  }

  return {
    tenantInvoiceLineItemId: raw.tenantInvoiceLineItemId ?? raw.tenant_invoice_line_item_id ?? null,
    tenantInvoiceId: raw.tenantInvoiceId ?? raw.tenant_invoice_id ?? null,
    tenantId: raw.tenantId ?? raw.tenant_id ?? null,
    appId: raw.appId ?? raw.app_id ?? null,
    tenantRoleId: raw.tenantRoleId ?? raw.tenant_role_id ?? null,
    lineType: raw.lineType ?? raw.line_type ?? null,
    description: raw.description ?? "",
    quantity: Number(raw.quantity ?? 0),
    unitPriceInr: Number(raw.unitPriceInr ?? raw.unit_price_inr ?? 0),
    amountInr: Number(raw.amountInr ?? raw.amount_inr ?? 0),
    tierStart: raw.tierStart ?? raw.tier_start ?? null,
    tierEnd: raw.tierEnd ?? raw.tier_end ?? null,
    billingYear: raw.billingYear ?? raw.billing_year ?? null,
    billingMonth: raw.billingMonth ?? raw.billing_month ?? null,
    createdAt: raw.createdAt ?? raw.created_at ?? null,
  };
}

function normalizeBillingInvoice(raw) {
  if (!raw) {
    return null;
  }

  return {
    tenantInvoiceId: raw.tenantInvoiceId ?? raw.tenant_invoice_id ?? null,
    tenantId: raw.tenantId ?? raw.tenant_id ?? null,
    invoiceNumber: raw.invoiceNumber ?? raw.invoice_number ?? null,
    billingYear: raw.billingYear ?? raw.billing_year ?? null,
    billingMonth: raw.billingMonth ?? raw.billing_month ?? null,
    invoiceStatus: raw.invoiceStatus ?? raw.invoice_status ?? null,
    currency: raw.currency ?? "INR",
    subtotalAmountInr: Number(raw.subtotalAmountInr ?? raw.subtotal_amount_inr ?? 0),
    minimumFeeAmountInr: Number(raw.minimumFeeAmountInr ?? raw.minimum_fee_amount_inr ?? 0),
    totalAmountInr: Number(raw.totalAmountInr ?? raw.total_amount_inr ?? 0),
    amountPaidInr: Number(raw.amountPaidInr ?? raw.amount_paid_inr ?? 0),
    outstandingAmountInr: Number(raw.outstandingAmountInr ?? raw.outstanding_amount_inr ?? 0),
    generatedAt: raw.generatedAt ?? raw.generated_at ?? null,
    dueAt: raw.dueAt ?? raw.due_at ?? null,
    paidAt: raw.paidAt ?? raw.paid_at ?? null,
    serviceStoppedAt: raw.serviceStoppedAt ?? raw.service_stopped_at ?? null,
    razorpayOrderId: raw.razorpayOrderId ?? raw.razorpay_order_id ?? null,
    razorpayPaymentId: raw.razorpayPaymentId ?? raw.razorpay_payment_id ?? null,
    paymentAttemptedAt: raw.paymentAttemptedAt ?? raw.payment_attempted_at ?? null,
    paymentError: raw.paymentError ?? raw.payment_error ?? null,
    pricingSnapshotJson: raw.pricingSnapshotJson ?? raw.pricing_snapshot_json ?? null,
    createdAt: raw.createdAt ?? raw.created_at ?? null,
    updatedAt: raw.updatedAt ?? raw.updated_at ?? null,
    lineItems: Array.isArray(raw.lineItems) ? raw.lineItems.map(normalizeBillingInvoiceLineItem) : [],
  };
}

function normalizeBillingUsage(raw) {
  if (!raw) {
    return null;
  }

  return {
    billingYear: raw.billingYear ?? raw.billing_year ?? null,
    billingMonth: raw.billingMonth ?? raw.billing_month ?? null,
    roleUsage: Array.isArray(raw.roleUsage)
      ? raw.roleUsage.map((item) => ({
          appId: item.appId ?? item.app_id ?? null,
          appName: item.appName ?? item.app_name ?? "",
          tenantRoleId: item.tenantRoleId ?? item.tenant_role_id ?? null,
          roleName: item.roleName ?? item.role_name ?? "",
          roleCode: item.roleCode ?? item.role_code ?? null,
          activeUserCount: Number(item.activeUserCount ?? item.active_user_count ?? 0),
          firstEventAt: item.firstEventAt ?? item.first_event_at ?? null,
          lastEventAt: item.lastEventAt ?? item.last_event_at ?? null,
        }))
      : [],
    endpointUsage: Array.isArray(raw.endpointUsage)
      ? raw.endpointUsage.map((item) => ({
          appId: item.appId ?? item.app_id ?? null,
          appName: item.appName ?? item.app_name ?? "",
          tenantRoleId: item.tenantRoleId ?? item.tenant_role_id ?? null,
          roleName: item.roleName ?? item.role_name ?? "",
          endpointKey: item.endpointKey ?? item.endpoint_key ?? "",
          callCount: Number(item.callCount ?? item.call_count ?? 0),
          successCount: Number(item.successCount ?? item.success_count ?? 0),
          failureCount: Number(item.failureCount ?? item.failure_count ?? 0),
        }))
      : [],
  };
}

function formatBillingMonthLabel(year, month) {
  const date = new Date(Date.UTC(Number(year), Number(month) - 1, 1));
  return new Intl.DateTimeFormat("en-IN", {
    month: "long",
    year: "numeric",
    timeZone: "Asia/Kolkata",
  }).format(date);
}

function normalizeApiUsageOverview(raw) {
  if (!raw) {
    return null;
  }

  const currentBillingYear = raw.currentBillingYear ?? raw.current_billing_year ?? null;
  const currentBillingMonth = raw.currentBillingMonth ?? raw.current_billing_month ?? null;
  const currentTierBreakdown = raw.currentTierBreakdown ?? raw.current_tier_breakdown;

  return {
    billingTimezone: raw.billingTimezone ?? raw.billing_timezone ?? "Asia/Kolkata",
    minimumMonthlyFeeInr: Number(raw.minimumMonthlyFeeInr ?? raw.minimum_monthly_fee_inr ?? 0),
    billingStatus: raw.billingStatus ?? raw.billing_status ?? null,
    currentBillingYear,
    currentBillingMonth,
    currentLabel:
      raw.currentLabel ||
      raw.current_label ||
      (currentBillingYear && currentBillingMonth
        ? formatBillingMonthLabel(currentBillingYear, currentBillingMonth)
        : "Current period"),
    currentMauTotal: Number(raw.currentMauTotal ?? raw.current_mau_total ?? 0),
    currentBillingAmountInr: Number(raw.currentBillingAmountInr ?? raw.current_billing_amount_inr ?? 0),
    currentMinimumFeeInr: Number(raw.currentMinimumFeeInr ?? raw.current_minimum_fee_inr ?? 0),
    currentMauChargesInr: Number(raw.currentMauChargesInr ?? raw.current_mau_charges_inr ?? 0),
    currentTierBreakdown: Array.isArray(currentTierBreakdown)
      ? currentTierBreakdown.map((tier) => ({
          tier: tier.tier ?? null,
          start: tier.start ?? null,
          end: tier.end ?? null,
          quantity: Number(tier.quantity ?? 0),
          unitPriceInr: Number(tier.unitPriceInr ?? tier.unit_price_inr ?? 0),
          amountInr: Number(tier.amountInr ?? tier.amount_inr ?? 0),
        }))
      : [],
    currentApplicationInvoiceable: toBoolean(raw.currentApplicationInvoiceable ?? raw.current_application_invoiceable),
    billingExempt: toBoolean(raw.billingExempt ?? raw.billing_exempt),
    realtimeIncludesUnprocessedEvents: toBoolean(
      raw.realtimeIncludesUnprocessedEvents ?? raw.realtime_includes_unprocessed_events
    ),
  };
}

const developerApplicationsService = {
  async listApplications() {
    const { data } = await apiClient.get(`${DEVELOPER_API_BASE}/applications`);
    return {
      applications: Array.isArray(data.applications) ? data.applications.map(normalizeApplication) : [],
    };
  },

  async getApplication(appId) {
    const { data } = await apiClient.get(`${DEVELOPER_API_BASE}/applications/${appId}`);
    return {
      application: normalizeApplication(data.application),
    };
  },

  async createApplication(payload) {
    const { data } = await apiClient.post(`${DEVELOPER_API_BASE}/applications`, payload);
    return {
      message: data.message ?? "",
      application: normalizeApplication(data.application),
      apiKeyId: data.apiKeyId ?? null,
      apiKeySecret: data.apiKeySecret ?? null,
    };
  },

  async updateApplication(appId, payload) {
    const { data } = await apiClient.put(`${DEVELOPER_API_BASE}/applications/${appId}`, payload);
    return {
      message: data.message ?? "",
      application: normalizeApplication(data.application),
    };
  },

  async deleteApplication(appId) {
    const { data } = await apiClient.delete(`${DEVELOPER_API_BASE}/applications/${appId}`);
    return {
      message: data.message ?? "",
    };
  },

  async activateApplication(appId) {
    const { data } = await apiClient.post(`${DEVELOPER_API_BASE}/applications/${appId}/activate`);
    return {
      message: data.message ?? "",
      application: normalizeApplication(data.application),
      apiKeyId: data.apiKeyId ?? null,
      apiKeySecret: data.apiKeySecret ?? null,
      testApiKeyId: data.testApiKeyId ?? null,
      testApiKeySecret: data.testApiKeySecret ?? null,
      apiCredentials: normalizeApiCredentials(data.apiCredentials),
    };
  },

  async rotateApplicationCredentials(appId, environment = "production") {
    const { data } = await apiClient.post(`${DEVELOPER_API_BASE}/applications/${appId}/api-credentials/rotate`, {
      environment,
    });
    return {
      message: data.message ?? "",
      rotatedEnvironment: data.rotatedEnvironment ?? environment,
      application: normalizeApplication(data.application),
      apiKeyId: data.apiKeyId ?? null,
      apiKeySecret: data.apiKeySecret ?? null,
      testApiKeyId: data.testApiKeyId ?? null,
      testApiKeySecret: data.testApiKeySecret ?? null,
      apiCredentials: normalizeApiCredentials(data.apiCredentials),
    };
  },

  async verifyApplicationCredentialSecret(appId, environment, apiKeySecret) {
    const { data } = await apiClient.post(`${DEVELOPER_API_BASE}/applications/${appId}/api-credentials/verify`, {
      environment,
      apiKeySecret,
    });
    return {
      message: data.message ?? "",
      environment: data.environment ?? environment,
      apiKeyId: data.apiKeyId ?? null,
      valid: Boolean(data.valid),
    };
  },

  async getVerificationGuide(appId) {
    const { data } = await apiClient.get(`${DEVELOPER_API_BASE}/applications/${appId}/verification-guide`);
    return {
      guide: normalizeVerificationGuide(data.data ?? data),
    };
  },

  async getSigningKeyStatus() {
    const { data } = await apiClient.get("/public/api/v1/oauth2/signing-keys/status");
    return {
      status: normalizeSigningKeyStatus(data.data ?? data),
    };
  },

  async listApiKeys(appId) {
    const { data } = await apiClient.get(`${DEVELOPER_API_BASE}/applications/${appId}/api-keys`);
    return {
      application: normalizeApplication(data.application),
      apiKeys: Array.isArray(data.apiKeys) ? data.apiKeys.map(normalizeApiKey) : [],
    };
  },

  async createApiKey(appId, payload) {
    const { data } = await apiClient.post(`${DEVELOPER_API_BASE}/applications/${appId}/api-keys`, payload);
    return {
      message: data.message ?? "",
      apiKey: normalizeApiKey(data.apiKey),
      apiKeySecret: data.apiKeySecret ?? null,
    };
  },

  async rotateApiKey(appId, apiKeyId) {
    const { data } = await apiClient.post(`${DEVELOPER_API_BASE}/applications/${appId}/api-keys/${apiKeyId}/rotate`);
    return {
      message: data.message ?? "",
      apiKey: normalizeApiKey(data.apiKey),
      apiKeySecret: data.apiKeySecret ?? null,
    };
  },

  async verifyApiKeySecret(appId, apiKeyId, apiKeySecret) {
    const { data } = await apiClient.post(`${DEVELOPER_API_BASE}/applications/${appId}/api-keys/${apiKeyId}/verify`, {
      apiKeySecret,
    });
    return {
      message: data.message ?? "",
      apiKeyId: data.apiKeyId ?? apiKeyId,
      valid: Boolean(data.valid),
    };
  },

  async revokeApiKey(appId, apiKeyId) {
    const { data } = await apiClient.delete(`${DEVELOPER_API_BASE}/applications/${appId}/api-keys/${apiKeyId}`);
    return {
      message: data.message ?? "",
    };
  },

  async listSocialProviders(appId) {
    const { data } = await apiClient.get(`${DEVELOPER_API_BASE}/applications/${appId}/social-providers`);
    return {
      application: normalizeApplication(data.application),
      providers: Array.isArray(data.providers) ? data.providers.map(normalizeSocialProvider).filter(Boolean) : [],
    };
  },

  async saveSocialProviders(appId, providers) {
    const { data } = await apiClient.post(`${DEVELOPER_API_BASE}/applications/${appId}/social-providers`, {
      providers,
    });
    return {
      message: data.message ?? "",
      saved: Boolean(data.saved),
      providers: Array.isArray(data.providers) ? data.providers.map(normalizeSocialProvider).filter(Boolean) : [],
    };
  },

  async deleteSocialProvider(appId, provider) {
    const { data } = await apiClient.delete(`${DEVELOPER_API_BASE}/applications/${appId}/social-providers/${provider}`);
    return {
      message: data.message ?? "",
      removed: Boolean(data.removed),
      providers: Array.isArray(data.providers) ? data.providers.map(normalizeSocialProvider).filter(Boolean) : [],
    };
  },

  async listRoles(appId) {
    const { data } = await apiClient.get(`${DEVELOPER_API_BASE}/applications/${appId}/tenant-roles`);
    return {
      roles: Array.isArray(data.roles) ? data.roles.map(normalizeRole) : [],
    };
  },

  async createRole(appId, payload) {
    const { data } = await apiClient.post(`${DEVELOPER_API_BASE}/applications/${appId}/tenant-roles`, payload);
    return {
      message: data.message ?? "",
      role: normalizeRole(data.role),
    };
  },

  async updateRole(appId, roleRef, payload) {
    const { data } = await apiClient.put(`${DEVELOPER_API_BASE}/applications/${appId}/tenant-roles/${roleRef}`, payload);
    return {
      message: data.message ?? "",
      role: normalizeRole(data.role),
    };
  },

  async deleteRole(appId, roleRef) {
    const { data } = await apiClient.delete(`${DEVELOPER_API_BASE}/applications/${appId}/tenant-roles/${roleRef}`);
    return {
      message: data.message ?? "",
      role: normalizeRole(data.role),
      fallbackDefaultRole: normalizeRole(data.fallbackDefaultRole),
    };
  },

  async getEmailConfig(appId) {
    const { data } = await apiClient.get(`${DEVELOPER_API_BASE}/applications/${appId}/email-config`);
    return {
      emailConfig: data.emailConfig ?? null,
    };
  },

  async saveEmailConfig(appId, payload) {
    const { data } = await apiClient.put(`${DEVELOPER_API_BASE}/applications/${appId}/email-config`, payload);
    return {
      message: data.message ?? "",
      emailConfig: data.emailConfig ?? null,
    };
  },

  async skipEmailConfig(appId) {
    const { data } = await apiClient.delete(`${DEVELOPER_API_BASE}/applications/${appId}/email-config`);
    return {
      message: data.message ?? "",
      skipped: Boolean(data.skipped),
    };
  },

  async getEmailTemplate(appId) {
    const { data } = await apiClient.get(`${DEVELOPER_API_BASE}/applications/${appId}/email-config/template`);
    return {
      template: normalizeEmailTemplate(data.template),
    };
  },

  async saveEmailTemplate(appId, payload) {
    const { data } = await apiClient.put(`${DEVELOPER_API_BASE}/applications/${appId}/email-config/template`, payload);
    return {
      message: data.message ?? "",
      template: normalizeEmailTemplate(data.template),
    };
  },

  async previewEmailTemplate(appId, payload) {
    const { data } = await apiClient.post(`${DEVELOPER_API_BASE}/applications/${appId}/email-config/template/preview`, payload);
    return {
      message: data.message ?? "",
      preview: data.preview ?? null,
    };
  },

  async getBillingOverview(appId) {
    const { data } = await apiClient.get(resolveBillingRoute(appId, appId ? "" : "/summary"));
    return normalizeBillingOverview(data);
  },

  async getBillingSettingsOverview() {
    const { data } = await apiClient.get(`${DEVELOPER_API_BASE}/billing/summary`);
    return normalizeBillingOverview(data);
  },

  async getBillingUsage(appId, params = {}) {
    const route = resolveBillingRoute(appId, "/usage");
    const { data } = await apiClient.get(route, { params });
    return {
      usage: normalizeBillingUsage(data),
    };
  },

  async listBillingInvoices(appId) {
    const { data } = await apiClient.get(resolveBillingRoute(appId, "/invoices"));
    return {
      invoices: Array.isArray(data.invoices) ? data.invoices.map(normalizeBillingInvoice) : [],
    };
  },

  async getBillingInvoice(appId, tenantInvoiceId) {
    const { data } = await apiClient.get(resolveBillingRoute(appId, `/invoices/${tenantInvoiceId}`));
    return {
      invoice: normalizeBillingInvoice(data.invoice),
      lineItems: Array.isArray(data.lineItems) ? data.lineItems.map(normalizeBillingInvoiceLineItem) : [],
    };
  },

  async createBillingInvoicePaymentOrder(appId, tenantInvoiceId) {
    const { data } = await apiClient.post(resolveBillingRoute(appId, `/invoices/${tenantInvoiceId}/payment/order`));
    return data;
  },

  async verifyBillingInvoicePayment(appId, tenantInvoiceId, payload) {
    const { data } = await apiClient.post(
      resolveBillingRoute(appId, `/invoices/${tenantInvoiceId}/payment/verify`),
      payload
    );
    return {
      message: data.message ?? "",
      paid: Boolean(data.paid),
      invoice: data.invoice?.invoice ? normalizeBillingInvoice(data.invoice.invoice) : normalizeBillingInvoice(data.invoice),
    };
  },

  async getBillingPaymentState(appId) {
    const { data } = await apiClient.get(`${DEVELOPER_API_BASE}/billing/applications/${appId}/payment-state`);
    return {
      paymentState: data,
    };
  },

  async getApiUsageOverview(appId) {
    const { data } = await apiClient.get(`${DEVELOPER_API_BASE}/billing/applications/${appId}/api-usage`);
    return {
      application: data.application ?? null,
      overview: normalizeApiUsageOverview(data.overview),
      periods: Array.isArray(data.periods)
        ? data.periods.map((period) => ({
            billingYear: period.billingYear ?? period.billing_year ?? null,
            billingMonth: period.billingMonth ?? period.billing_month ?? null,
            label:
              period.label ||
              formatBillingMonthLabel(period.billingYear ?? period.billing_year, period.billingMonth ?? period.billing_month),
            mauTotal: Number(period.mauTotal ?? period.mau_total ?? 0),
            invoiceNumber: period.invoiceNumber ?? period.invoice_number ?? null,
            invoiceStatus: period.invoiceStatus ?? period.invoice_status ?? null,
            invoiceAmountInr: Number(period.invoiceAmountInr ?? period.invoice_amount_inr ?? 0),
            tenantInvoiceId: period.tenantInvoiceId ?? period.tenant_invoice_id ?? null,
            dueAt: period.dueAt ?? period.due_at ?? null,
            outstandingAmountInr: Number(period.outstandingAmountInr ?? period.outstanding_amount_inr ?? 0),
          }))
        : [],
    };
  },

  async restoreBillingService(appId) {
    const { data } = await apiClient.post(resolveBillingRoute(appId, "/restore"));
    return {
      restored: Boolean(data.restored),
    };
  },
};

export { AUTH_MODE_LABELS, ROLE_TIMEOUT_LIMITS, buildRoleUpdatePayload, normalizeApplication, normalizeRole };
export default developerApplicationsService;
