import { useEffect, useMemo, useState } from "react";
import {
  Activity,
  AlertTriangle,
  Clock3,
  Database,
  KeyRound,
  Loader2,
  RefreshCw,
  Server,
  ShieldCheck,
} from "lucide-react";
import { useAuth } from "../../context/AuthContext";
import ConsoleLayout from "../../layouts/ConsoleLayout";
import Button from "../../components/ui/Button";
import adminHealthService from "../../services/adminHealthService";
import { getApiErrorMessage } from "../../utils/apiError";

function Badge({ children, tone = "neutral" }) {
  return <span className={`nexera-badge nexera-badge-${tone}`}>{children}</span>;
}

function boolTone(value) {
  return value ? "success" : "danger";
}

function boolLabel(value) {
  return value ? "Healthy" : "Attention";
}

function formatDuration(seconds) {
  const value = Number(seconds || 0);
  const days = Math.floor(value / 86400);
  const hours = Math.floor((value % 86400) / 3600);
  const minutes = Math.floor((value % 3600) / 60);

  if (days) return `${days}d ${hours}h`;
  if (hours) return `${hours}h ${minutes}m`;
  return `${minutes || 1}m`;
}

function formatDateTime(value) {
  if (!value) return "Not available";

  try {
    return new Intl.DateTimeFormat("en-IN", {
      dateStyle: "medium",
      timeStyle: "short",
    }).format(new Date(value));
  } catch (error) {
    return String(value);
  }
}

function HealthSummaryCard({ icon: Icon, label, value, detail, tone = "neutral" }) {
  return (
    <article className={`nexera-health-summary-card is-${tone}`}>
      <div className="nexera-card-icon">
        <Icon size={20} strokeWidth={2.2} />
      </div>
      <div>
        <span>{label}</span>
        <strong>{value}</strong>
        {detail ? <small>{detail}</small> : null}
      </div>
    </article>
  );
}

function HealthRow({ icon: Icon, title, detail, status, tone = "neutral", meta = [] }) {
  return (
    <article className="nexera-health-row">
      <div className="nexera-health-row-main">
        <div className="nexera-card-icon">
          <Icon size={18} strokeWidth={2.2} />
        </div>
        <div>
          <h3>{title}</h3>
          <p>{detail}</p>
          {meta.length ? (
            <div className="nexera-health-meta">
              {meta.map((item) => (
                <span key={item}>{item}</span>
              ))}
            </div>
          ) : null}
        </div>
      </div>
      <Badge tone={tone}>{status}</Badge>
    </article>
  );
}

function cleanupJobRows(jobs = []) {
  return jobs.map((job) => ({
    name: job.name || job.job || "Background job",
    healthy: job.enabled === false ? true : job.lastStatus !== "failed",
    detail: job.lastRunAt ? `Last run ${formatDateTime(job.lastRunAt)}` : "Waiting for first scheduled run",
    meta: [job.nextRunAt ? `Next ${formatDateTime(job.nextRunAt)}` : null, job.timezone || null].filter(Boolean),
  }));
}

export default function AdminHealthPage() {
  const { user, logout } = useAuth();
  const [health, setHealth] = useState(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState("");

  async function loadHealth({ silent = false } = {}) {
    if (silent) {
      setRefreshing(true);
    } else {
      setLoading(true);
    }
    setError("");

    try {
      const response = await adminHealthService.getHealth();
      setHealth(response);
    } catch (requestError) {
      setError(getApiErrorMessage(requestError, "Unable to load Nexera health right now."));
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }

  useEffect(() => {
    loadHealth();
  }, []);

  const summary = useMemo(() => {
    const databaseOk = Boolean(health?.checks?.database?.ok);
    const signingKeyOk = Boolean(health?.checks?.signingKey?.ready);

    return [
      {
        icon: Server,
        label: "Server",
        value: boolLabel(health?.server?.ok),
        detail: health?.server?.uptimeSeconds ? `Up ${formatDuration(health.server.uptimeSeconds)}` : "Runtime pending",
        tone: boolTone(health?.server?.ok),
      },
      {
        icon: Database,
        label: "Database",
        value: boolLabel(databaseOk),
        detail: databaseOk ? "Connection and schema checked" : "Needs attention",
        tone: boolTone(databaseOk),
      },
      {
        icon: KeyRound,
        label: "Signing",
        value: boolLabel(signingKeyOk),
        detail: signingKeyOk ? "Active key ready" : "No ready active key",
        tone: boolTone(signingKeyOk),
      },
    ];
  }, [health]);

  const jobs = cleanupJobRows(health?.operations?.cleanupJobs || []);
  const alerts = health?.operations?.alerts || [];
  const activeCounters = Object.entries(health?.operations?.metrics?.counters || {}).filter(
    ([, counter]) => Number(counter?.count || 0) > 0
  );
  const recentEvents = health?.operations?.metrics?.recentEvents || [];

  return (
    <ConsoleLayout role="admin" email={user?.email} logout={logout}>
      <section className="nexera-dashboard-stack page-enter">
        <div className="nexera-dashboard-hero nexera-console-hero">
          <div>
            <span className="section-kicker">Nexera Health</span>
            <h1 className="nexera-dashboard-title">Platform health</h1>
            <p className="nexera-dashboard-copy">
              Server readiness, signing keys, database checks, and operational jobs in one admin-only view.
            </p>
          </div>
          <div className="nexera-console-hero-actions">
            <Button variant="ghost" onClick={() => loadHealth({ silent: true })} disabled={loading || refreshing}>
              {refreshing ? <Loader2 className="animate-spin" size={16} /> : <RefreshCw size={16} />}
              Refresh
            </Button>
          </div>
        </div>

        {error ? <div className="auth-error-banner nexera-danger-banner">{error}</div> : null}

        {loading ? (
          <div className="nexera-health-loading">
            <Loader2 className="animate-spin" size={20} />
            Loading health checks...
          </div>
        ) : health ? (
          <>
            <section className="nexera-health-summary-grid" aria-label="Health summary">
              {summary.map((item) => (
                <HealthSummaryCard key={item.label} {...item} />
              ))}
            </section>

            <section className="nexera-health-section" aria-label="Core platform checks">
              <div className="nexera-health-section-head">
                <h2>Core platform</h2>
                <Badge tone={health.status === "healthy" ? "success" : "warning"}>{health.status}</Badge>
              </div>
              <div className="nexera-health-list">
                <HealthRow
                  icon={Server}
                  title="Server runtime"
                  detail={`Environment ${health.server?.nodeEnv || "development"}`}
                  status={boolLabel(health.server?.ok)}
                  tone={boolTone(health.server?.ok)}
                  meta={[`Checked ${formatDateTime(health.checkedAt)}`, `Uptime ${formatDuration(health.server?.uptimeSeconds)}`]}
                />
                <HealthRow
                  icon={ShieldCheck}
                  title="Runtime config"
                  detail="Required environment values and production safety checks"
                  status={boolLabel(health.checks?.env?.ok)}
                  tone={boolTone(health.checks?.env?.ok)}
                  meta={[
                    health.checks?.env?.missing?.length ? `${health.checks.env.missing.length} missing` : "Required values present",
                    health.checks?.env?.warnings?.length ? `${health.checks.env.warnings.length} warning(s)` : null,
                  ].filter(Boolean)}
                />
                <HealthRow
                  icon={Database}
                  title="Database"
                  detail="Connection ping"
                  status={boolLabel(health.checks?.database?.ok)}
                  tone={boolTone(health.checks?.database?.ok)}
                />
                <HealthRow
                  icon={Activity}
                  title="Schema integrity"
                  detail="Required validation tables and columns"
                  status={boolLabel(health.checks?.schema?.ok)}
                  tone={boolTone(health.checks?.schema?.ok)}
                />
                <HealthRow
                  icon={KeyRound}
                  title="Signing keys"
                  detail={health.checks?.signingKey?.reason || "Access and ID token signing"}
                  status={health.checks?.signingKey?.ready ? "Ready" : "Attention"}
                  tone={boolTone(health.checks?.signingKey?.ready)}
                />
              </div>
            </section>

            <section className="nexera-health-section" aria-label="Operations checks">
              <div className="nexera-health-section-head">
                <h2>Operations</h2>
                <Badge tone={alerts.length ? "warning" : "success"}>{alerts.length ? `${alerts.length} alert(s)` : "No alerts"}</Badge>
              </div>
              <div className="nexera-health-list">
                {alerts.length ? (
                  alerts.map((alert) => (
                    <HealthRow
                      key={alert.code || alert.message}
                      icon={AlertTriangle}
                      title={alert.title || alert.code || "Operational alert"}
                      detail={alert.message || "Review the platform operation details."}
                      status="Review"
                      tone="warning"
                    />
                  ))
                ) : (
                  <HealthRow icon={ShieldCheck} title="Operational alerts" detail="No active alerts" status="Clear" tone="success" />
                )}
                <HealthRow
                  icon={Activity}
                  title="Operational counters"
                  detail={`${recentEvents.length} monitored event(s) retained`}
                  status={activeCounters.length ? "Logged" : "Clear"}
                  tone={activeCounters.length ? "info" : "success"}
                  meta={
                    activeCounters.length
                      ? activeCounters.slice(0, 6).map(([type, counter]) => `${type}: ${counter.count}`)
                      : ["No monitored failures"]
                  }
                />
                {jobs.length ? (
                  jobs.map((job) => (
                    <HealthRow
                      key={job.name}
                      icon={Clock3}
                      title={job.name}
                      detail={job.detail}
                      status={job.healthy ? "Scheduled" : "Attention"}
                      tone={job.healthy ? "success" : "warning"}
                      meta={job.meta}
                    />
                  ))
                ) : (
                  <HealthRow icon={Clock3} title="Cleanup jobs" detail="No scheduled jobs reported" status="Not reported" tone="neutral" />
                )}
              </div>
            </section>
          </>
        ) : null}
      </section>
    </ConsoleLayout>
  );
}
