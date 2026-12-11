import { useDeferredValue, useEffect, useMemo, useState } from "react";
import { AnimatePresence, motion } from "framer-motion";
import {
  ArrowRight,
  CheckCircle2,
  CircleAlert,
  Layers3,
  Loader2,
  Plus,
  Settings2,
  Trash2,
  ShieldCheck,
  Sparkles,
  UsersRound,
  Mail,
} from "lucide-react";
import { useNavigate } from "react-router-dom";
import ConsoleLayout from "../../layouts/ConsoleLayout";
import { useAuth } from "../../context/AuthContext";
import developerApplicationsService, { AUTH_MODE_LABELS } from "../../services/developerApplicationsService";
import Button from "../../components/ui/Button";
import Field from "../../components/ui/Field";

const CARD_STATUS_LABELS = {
  draft: "Draft",
  configuring: "Configuring",
  active: "Active",
  disabled: "Disabled",
  stopped: "Service stopped",
};

const SERVICE_STATUS_LABELS = {
  active: "Active",
  stopped: "Stopped",
  paused: "Paused",
  disabled: "Disabled",
};

const APP_TYPE_LABELS = {
  web_spa: "Web app",
  traditional_web: "Web app",
  mobile: "Mobile app",
  backend_api: "Backend API",
  machine_to_machine: "Machine-to-machine",
};

function Badge({ children, tone = "neutral" }) {
  return <span className={`nexera-badge nexera-badge-${tone}`}>{children}</span>;
}

function formatUrl(value) {
  if (!value) {
    return "No trusted base URL yet";
  }

  return String(value).replace(/\/$/, "");
}

function getCompletionFlags(app) {
  const progress = app?.setupProgress || {};
  const emailComplete = Boolean(progress.hasEmailConfig || app?.emailSetupStatus === "skipped" || app?.emailSetupStatus === "configured");
  const credentialsComplete = Boolean(progress.hasApiCredentials || app?.clientId);

  return [
    { label: "Roles", complete: Boolean(progress.hasRoles), detail: `${progress.roleCount || 0} role(s)` },
    { label: "Base URL", complete: Boolean(progress.hasBaseUrl), detail: formatUrl(app?.primaryBaseUrl) },
    {
      label: "Email",
      complete: emailComplete,
      detail:
        app?.emailSetupStatus === "configured" || progress.emailSetupStatus === "configured"
          ? "Custom email ready"
          : "Nexera default service",
    },
    {
      label: "Credentials",
      complete: credentialsComplete,
      detail: app?.clientId ? "API key generated" : "Generated at activation",
    },
  ];
}

function getApplicationStatusView(app) {
  if (app?.serviceStatus === "stopped") {
    return {
      label: app.serviceStopReason === "overdue_invoice" ? "Stopped: invoice overdue" : "Service stopped",
      tone: "danger",
      filterStatus: "stopped",
    };
  }

  if (app?.status === "disabled" || app?.setupStatus === "disabled") {
    return { label: "Disabled", tone: "danger", filterStatus: "disabled" };
  }

  if (app?.setupStatus === "active") {
    return { label: "Active", tone: "success", filterStatus: "active" };
  }

  return {
    label: CARD_STATUS_LABELS[app?.setupStatus] || app?.setupStatus || "Draft",
    tone: app?.setupStatus === "configuring" ? "info" : "neutral",
    filterStatus: app?.setupStatus || "draft",
  };
}

function formatStatusLabel(value, labels = CARD_STATUS_LABELS) {
  const normalized = String(value || "").trim();
  if (!normalized) {
    return "Unknown";
  }

  return labels[normalized] || normalized.replace(/_/g, " ");
}

function getStatusTone(value) {
  const normalized = String(value || "").trim().toLowerCase();
  if (["active", "configured"].includes(normalized)) return "success";
  if (["configuring", "draft", "required", "skipped"].includes(normalized)) return "info";
  if (["stopped", "disabled", "suspended", "overdue", "overdue_invoice"].includes(normalized)) return "danger";
  return "neutral";
}

function getBillingState(app) {
  if (app?.billingServiceStopReason === "overdue_invoice" || app?.serviceStopReason === "overdue_invoice") {
    return {
      label: "Stopped: invoice overdue",
      tone: "danger",
    };
  }

  if (app?.billingStatus) {
    return {
      label: formatStatusLabel(app.billingStatus),
      tone: getStatusTone(app.billingStatus),
    };
  }

  return {
    label: app?.serviceStatus === "stopped" ? "Service stopped" : "Active",
    tone: app?.serviceStatus === "stopped" ? "danger" : "success",
  };
}

function getApplicationStatusFacts(app) {
  const billingState = getBillingState(app);

  return [
    {
      label: "App status",
      value: formatStatusLabel(app?.status),
      tone: getStatusTone(app?.status),
    },
    {
      label: "Setup status",
      value: formatStatusLabel(app?.setupStatus),
      tone: getStatusTone(app?.setupStatus),
    },
    {
      label: "Service status",
      value: formatStatusLabel(app?.serviceStatus, SERVICE_STATUS_LABELS),
      tone: getStatusTone(app?.serviceStatus),
    },
    {
      label: "Billing state",
      value: billingState.label,
      tone: billingState.tone,
    },
  ];
}

function AppCard({ app, onOpenSetup, onOpenRoles, onOpenEmail, onDelete }) {
  const progress = app.setupProgress || {};
  const completionFlags = getCompletionFlags(app);
  const statusFacts = getApplicationStatusFacts(app);
  const completedCount = completionFlags.filter((item) => item.complete).length;
  const completionPercent = Math.round((completedCount / completionFlags.length) * 100);
  const typeLabel = APP_TYPE_LABELS[app.appType] || app.appType || "Application";
  const statusView = getApplicationStatusView(app);

  return (
    <motion.article
      className="nexera-app-card hover-lift"
      initial={{ opacity: 0, y: 14 }}
      animate={{ opacity: 1, y: 0 }}
      exit={{ opacity: 0, y: -10 }}
      transition={{ duration: 0.24 }}
    >
      <div className="nexera-card-header">
        <div>
          <div className="nexera-card-title-row">
            <h3 className="nexera-card-title">{app.name}</h3>
            <Badge tone={statusView.tone}>{statusView.label}</Badge>
          </div>
          <p className="nexera-card-subtitle">
            {typeLabel} - {formatUrl(app.primaryBaseUrl)}
          </p>
        </div>

        <div className="nexera-card-icon">
          <Layers3 size={18} />
        </div>
      </div>

      <div className="nexera-app-meta">
        <Badge tone={app.supportsWeb ? "success" : "neutral"}>{app.supportsWeb ? "Web" : "No web"}</Badge>
        <Badge tone={app.supportsMobile ? "success" : "neutral"}>{app.supportsMobile ? "Mobile" : "No mobile"}</Badge>
        <Badge tone="info">{AUTH_MODE_LABELS[app.authMode] || "Central validation"}</Badge>
        <Badge tone="info">{progress.roleCount || 0} role(s)</Badge>
      </div>

      <div className="nexera-app-status-grid">
        {statusFacts.map((item) => (
          <div className="nexera-app-status-item" key={item.label}>
            <span>{item.label}</span>
            <Badge tone={item.tone}>{item.value}</Badge>
          </div>
        ))}
      </div>

      <div className="nexera-progress-block">
        <div className="nexera-progress-header">
          <span>Setup progress</span>
          <strong>{completionPercent}%</strong>
        </div>
        <div className="nexera-progress-track">
          <div className="nexera-progress-fill" style={{ width: `${completionPercent}%` }} />
        </div>
        <div className="nexera-flag-grid">
          {completionFlags.map((flag) => (
            <div key={flag.label} className={`nexera-flag ${flag.complete ? "is-complete" : ""}`}>
              <CheckCircle2 size={14} />
              <span>
                <strong>{flag.label}</strong>
                <small>{flag.detail}</small>
              </span>
            </div>
          ))}
        </div>
      </div>

      <div className="nexera-card-actions">
        <div className="nexera-card-action-group">
          <Button variant="ghost" onClick={onOpenSetup}>
            Basic Details
            <ArrowRight size={16} />
          </Button>
          <Button variant="ghost" onClick={onOpenRoles}>
            <UsersRound size={16} />
            Roles
          </Button>
          <Button variant="ghost" onClick={onOpenEmail}>
            <Mail size={16} />
            Email config
          </Button>
          <Button
            variant="ghost"
            onClick={onDelete}
            className="border border-[rgba(239,68,68,0.28)] bg-[rgba(239,68,68,0.1)] text-red-200 hover:border-[rgba(239,68,68,0.5)] hover:bg-[rgba(239,68,68,0.16)] hover:text-red-100"
          >
            <Trash2 size={16} />
            Delete
          </Button>
        </div>
        {app.serviceStatus === "stopped" ? <Badge tone="danger">Restore after invoice payment</Badge> : null}
        {app.setupProgress?.readyForActivation && !app.clientId ? <Badge tone="success">Ready to activate</Badge> : null}
      </div>
    </motion.article>
  );
}

function EmptyState({
  onCreate,
  title = "No applications yet",
  description = "Create your first application to unlock roles, email setup, and API credentials from the same dashboard shell.",
}) {
  return (
    <div className="nexera-empty-state-card">
      <div className="nexera-empty-icon">
        <Sparkles size={24} />
      </div>
      <h2>{title}</h2>
      <p>{description}</p>
      <Button className="nexera-cta-button" onClick={onCreate}>
        <Plus size={16} />
        New Application
      </Button>
    </div>
  );
}

export default function DeveloperApplicationsPage() {
  const navigate = useNavigate();
  const { user, logout } = useAuth();
  const [applications, setApplications] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [searchTerm, setSearchTerm] = useState("");
  const [statusFilter, setStatusFilter] = useState("all");
  const deferredSearchTerm = useDeferredValue(searchTerm.trim().toLowerCase());
  const shouldShowApplicationFilters = applications.length > 3;

  useEffect(() => {
    let mounted = true;

    async function loadApplications() {
      setLoading(true);
      setError("");

      try {
        const response = await developerApplicationsService.listApplications();
        if (!mounted) return;
        setApplications(response.applications);
      } catch (requestError) {
        if (!mounted) return;
        setError(requestError.response?.data?.error || "Unable to load applications right now.");
      } finally {
        if (mounted) {
          setLoading(false);
        }
      }
    }

    loadApplications();

    return () => {
      mounted = false;
    };
  }, []);

  const summary = useMemo(() => {
    const total = applications.length;
    const active = applications.filter((app) => app.status === "active" && app.setupStatus === "active" && app.serviceStatus !== "stopped").length;
    const draft = applications.filter((app) => app.setupStatus === "draft" || app.setupStatus === "configuring").length;
    const stopped = applications.filter((app) => app.serviceStatus === "stopped").length;
    const ready = applications.filter((app) => app.setupProgress?.readyForActivation).length;

    return { total, active, draft, stopped, ready };
  }, [applications]);

  useEffect(() => {
    if (!shouldShowApplicationFilters) {
      setSearchTerm("");
      setStatusFilter("all");
    }
  }, [shouldShowApplicationFilters]);

  const visibleApplications = useMemo(() => {
    if (!shouldShowApplicationFilters) {
      return applications;
    }

    return applications.filter((app) => {
      const haystack = [
        app.name,
        app.appType,
        app.primaryBaseUrl,
        app.clientId,
        app.status,
        app.setupStatus,
        app.serviceStatus,
        app.serviceStopReason,
        getApplicationStatusView(app).label,
      ]
        .filter(Boolean)
        .join(" ")
        .toLowerCase();

      const matchesSearch = !deferredSearchTerm || haystack.includes(deferredSearchTerm);
      const matchesStatus =
        statusFilter === "all"
          ? true
          : statusFilter === "ready"
            ? Boolean(app.setupProgress?.readyForActivation)
            : statusFilter === "stopped"
              ? app.serviceStatus === "stopped"
              : app.setupStatus === statusFilter || app.status === statusFilter || getApplicationStatusView(app).filterStatus === statusFilter;

      return matchesSearch && matchesStatus;
    });
  }, [applications, deferredSearchTerm, shouldShowApplicationFilters, statusFilter]);

  const openWizard = (appId = null) => {
    if (appId) {
      navigate(`/developer/apps/new?appId=${appId}&step=basic`);
      return;
    }

    navigate("/developer/apps/new");
  };

  const openRoles = (appId) => {
    navigate(`/developer/apps/new?appId=${appId}&step=roles`);
  };

  const openEmailConfig = (appId) => {
    navigate(`/developer/apps/new?appId=${appId}&step=email`);
  };

  const deleteApplication = async (app) => {
    const confirmed = window.confirm(
      `Delete ${app.name}? This will permanently delete the application and revoke active sessions.`
    );

    if (!confirmed) {
      return;
    }

    try {
      await developerApplicationsService.deleteApplication(app.appId);
      setApplications((current) => current.filter((item) => String(item.appId) !== String(app.appId)));
    } catch (requestError) {
      setError(requestError.response?.data?.error || "Unable to delete the application right now.");
    }
  };

  return (
    <ConsoleLayout role="developer" email={user?.email} logout={logout}>
      <section className="nexera-dashboard-stack page-enter">
        <div className="nexera-dashboard-hero nexera-console-hero">
          <div>
            <span className="section-kicker">Developer Console</span>
            <h1 className="nexera-dashboard-title">Applications</h1>
            <p className="nexera-dashboard-copy">
              Create each app in a guided flow, watch its setup progress, and keep credentials gated until roles, base
              URL, and email are ready.
            </p>
          </div>
          <div className="nexera-console-hero-actions">
            <Button variant="ghost" onClick={() => navigate("/developer/profile")}>
              <Settings2 size={16} />
              Profile Settings
            </Button>
            <Button className="nexera-cta-button" onClick={() => openWizard()}>
              <Plus size={16} />
              New Application
            </Button>
          </div>
        </div>

        {shouldShowApplicationFilters ? (
          <div className="nexera-dashboard-toolbar">
            <div className="nexera-dashboard-toolbar-grid">
              <Field
                label="Search applications"
                value={searchTerm}
                onChange={(event) => setSearchTerm(event.target.value)}
                placeholder="Search by name, URL, type, or status"
                rightSlot={searchTerm ? null : <Sparkles className="field-static-icon h-4 w-4" />}
                className="nexera-toolbar-field"
              />

              <label className="nexera-form-field nexera-toolbar-field">
                <span>Filter by status</span>
                <select
                  className="nexera-input"
                  value={statusFilter}
                  onChange={(event) => setStatusFilter(event.target.value)}
                >
                  <option value="all">All applications</option>
                  <option value="draft">Draft</option>
                  <option value="configuring">Configuring</option>
                  <option value="active">Active</option>
                  <option value="stopped">Service stopped</option>
                  <option value="disabled">Disabled</option>
                  <option value="ready">Ready to activate</option>
                </select>
              </label>
            </div>
          </div>
        ) : null}

        <div className="nexera-summary-grid">
          <div className="nexera-summary-card">
            <span>Total applications</span>
            <strong>{summary.total}</strong>
          </div>
          <div className="nexera-summary-card">
            <span>Active</span>
            <strong>{summary.active}</strong>
          </div>
          <div className="nexera-summary-card">
            <span>Setup in progress</span>
            <strong>{summary.draft}</strong>
          </div>
          <div className="nexera-summary-card">
            <span>Service stopped</span>
            <strong>{summary.stopped}</strong>
          </div>
        </div>

        {error ? (
          <div className="auth-error-banner">
            <CircleAlert size={16} />
            <span>{error}</span>
          </div>
        ) : null}

        <AnimatePresence mode="wait">
          {loading ? (
            <motion.div
              key="loading"
              className="nexera-app-list"
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
            >
              <div className="nexera-app-card is-loading" />
              <div className="nexera-app-card is-loading" />
            </motion.div>
          ) : visibleApplications.length ? (
            <motion.div
              key="apps"
              className="nexera-app-list"
              initial={{ opacity: 0, y: 10 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -10 }}
            >
              {visibleApplications.map((app) => (
                <AppCard
                  key={app.appId}
                  app={app}
                  onOpenSetup={() => openWizard(app.appId)}
                  onOpenRoles={() => openRoles(app.appId)}
                  onOpenEmail={() => openEmailConfig(app.appId)}
                  onDelete={() => deleteApplication(app)}
                />
              ))}
            </motion.div>
          ) : (
            <motion.div
              key="empty"
              initial={{ opacity: 0, y: 12 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -12 }}
            >
              <EmptyState
                onCreate={() => openWizard()}
                title={applications.length ? "No applications match your filters" : undefined}
                description={
                  applications.length
                    ? "Try another search term or switch the status filter to see more apps."
                    : undefined
                }
              />
            </motion.div>
          )}
        </AnimatePresence>

        <div className="nexera-console-note">
          <ShieldCheck size={16} />
          <span>
            Setup progress is backed by the live backend state, so you always know whether an app is actually ready to
            activate.
          </span>
        </div>
      </section>
    </ConsoleLayout>
  );
}
