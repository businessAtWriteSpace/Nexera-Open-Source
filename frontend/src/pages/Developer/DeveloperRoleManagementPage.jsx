import { useEffect, useMemo, useState } from "react";
import { ArrowLeft, CircleAlert, Loader2, Plus, Save, ShieldCheck, Trash2, UsersRound } from "lucide-react";
import { Link, useParams } from "react-router-dom";
import ConsoleLayout from "../../layouts/ConsoleLayout";
import { useAuth } from "../../context/AuthContext";
import developerApplicationsService, {
  ROLE_TIMEOUT_LIMITS,
  buildRoleUpdatePayload,
  normalizeApplication,
  normalizeRole,
} from "../../services/developerApplicationsService";
import Button from "../../components/ui/Button";

function Badge({ children, tone = "neutral" }) {
  return <span className={`nexera-badge nexera-badge-${tone}`}>{children}</span>;
}

function Field({ label, error, children }) {
  return (
    <label className="nexera-form-field">
      <span>{label}</span>
      {children}
      {error ? <small>{error}</small> : null}
    </label>
  );
}

function Toggle({ label, checked, onChange, description, splitHeader = false }) {
  if (splitHeader) {
    return (
      <div className="nexera-split-toggle">
        <span className="nexera-split-toggle-header">{label}</span>
        <label className={`nexera-toggle nexera-split-toggle-card ${checked ? "is-checked" : ""}`}>
          <input type="checkbox" checked={checked} onChange={onChange} />
          <span>{description ? <small>{description}</small> : null}</span>
        </label>
      </div>
    );
  }

  return (
    <label className={`nexera-toggle ${checked ? "is-checked" : ""}`}>
      <input type="checkbox" checked={checked} onChange={onChange} />
      <span>
        <strong>{label}</strong>
        {description ? <small>{description}</small> : null}
      </span>
    </label>
  );
}

function RoleCard({ role, draft, onChange, onSave, onDelete, saving, deleting, supportsWeb, supportsMobile }) {
  const timeoutPanelCount = Number(Boolean(supportsWeb)) + Number(Boolean(supportsMobile));
  const singleTimeoutLayout = timeoutPanelCount === 1;
  const webTimeoutMax = ROLE_TIMEOUT_LIMITS[draft.webSessionTimeoutUnit] || ROLE_TIMEOUT_LIMITS.hours;
  const mobileTimeoutMax = ROLE_TIMEOUT_LIMITS[draft.mobileSessionTimeoutUnit] || ROLE_TIMEOUT_LIMITS.months;

  return (
    <article className="nexera-role-editor">
      <div className="nexera-role-editor-header">
        <div className="nexera-role-title-row">
          <h3>{draft.roleName || role.roleName}</h3>
        </div>
        <p>
          Public ID is locked. Status: <strong>{role.status}</strong>
        </p>
        <p>
          Public role ID: <strong>{role.publicRoleId || "Not issued yet"}</strong>
        </p>
      </div>

      <div className="nexera-role-editor-grid">
        <div className="nexera-role-editor-grid-two">
          <Field label="Role name">
            <input
              className="nexera-input"
              value={draft.roleName}
              onChange={(event) => onChange(role.tenantRoleId, "roleName", event.target.value)}
            />
          </Field>
          <Field label="Status">
            <select
              className="nexera-input"
              value={draft.status}
              onChange={(event) => onChange(role.tenantRoleId, "status", event.target.value)}
            >
              <option value="active">Active</option>
              <option value="disabled">Disabled</option>
            </select>
          </Field>
          <Field label="Authenticator 2FA">
            <select
              className="nexera-input"
              value={draft.totpMfaPolicy || "optional"}
              onChange={(event) => onChange(role.tenantRoleId, "totpMfaPolicy", event.target.value)}
            >
              <option value="optional">Optional</option>
              <option value="required">Required</option>
              <option value="off">Off</option>
            </select>
          </Field>
        </div>

        <div className={`nexera-role-editor-timeout-layout ${singleTimeoutLayout ? "is-single" : "is-both"}`}>
          <div className={`nexera-role-editor-timeouts ${singleTimeoutLayout ? "is-single" : "is-both"}`}>
            {supportsWeb ? (
              <div className="nexera-time-grid">
                <Field label="Web timeout">
                  <input
                    className="nexera-input"
                    type="number"
                    step="1"
                    min="1"
                    max={webTimeoutMax}
                    value={draft.webSessionTimeoutValue}
                    onChange={(event) => onChange(role.tenantRoleId, "webSessionTimeoutValue", event.target.value)}
                  />
                </Field>
                <Field label="Unit">
                  <select
                    className="nexera-input"
                    value={draft.webSessionTimeoutUnit}
                    onChange={(event) => onChange(role.tenantRoleId, "webSessionTimeoutUnit", event.target.value)}
                  >
                    <option value="hours">Hours</option>
                    <option value="days">Days</option>
                    <option value="months">Months</option>
                  </select>
                </Field>
              </div>
            ) : null}

            {supportsMobile ? (
              <div className="nexera-time-grid">
                <Field label="Mobile timeout">
                  <input
                    className="nexera-input"
                    type="number"
                    step="1"
                    min="1"
                    max={mobileTimeoutMax}
                    value={draft.mobileSessionTimeoutValue}
                    onChange={(event) => onChange(role.tenantRoleId, "mobileSessionTimeoutValue", event.target.value)}
                  />
                </Field>
                <Field label="Unit">
                  <select
                    className="nexera-input"
                    value={draft.mobileSessionTimeoutUnit}
                    onChange={(event) => onChange(role.tenantRoleId, "mobileSessionTimeoutUnit", event.target.value)}
                  >
                    <option value="hours">Hours</option>
                    <option value="days">Days</option>
                    <option value="months">Months</option>
                  </select>
                </Field>
              </div>
            ) : null}

            {!supportsWeb && !supportsMobile ? (
              <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-primary)] px-4 py-3 text-c2 text-[var(--text-muted)]">
                This application does not use web or mobile sessions, so no session timeout values are shown.
              </div>
            ) : null}
          </div>

          <div className={`nexera-role-editor-toggle-slot ${singleTimeoutLayout ? "is-single" : "is-both"}`}>
            <Toggle
              label="Require signup OTP"
              checked={draft.requireSignupOtp}
              description="If enabled, the final tenant user row is created only after OTP verification."
              splitHeader
              onChange={(event) => onChange(role.tenantRoleId, "requireSignupOtp", event.target.checked)}
            />
          </div>
        </div>
      </div>

      <div className="nexera-role-editor-actions">
        <Button
          variant="danger"
          onClick={() => onDelete(role.tenantRoleId)}
          disabled={saving || deleting}
        >
          {deleting ? <Loader2 className="animate-spin" size={16} /> : <Trash2 size={16} />}
          Delete role
        </Button>
        <Button variant="ghost" onClick={() => onSave(role.tenantRoleId)} disabled={saving || deleting}>
          {saving ? <Loader2 className="animate-spin" size={16} /> : <Save size={16} />}
          Save role
        </Button>
      </div>
    </article>
  );
}

export default function DeveloperRoleManagementPage() {
  const { user, logout } = useAuth();
  const { appId } = useParams();
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [application, setApplication] = useState(null);
  const [roles, setRoles] = useState([]);
  const [roleDrafts, setRoleDrafts] = useState({});
  const [savingRoleIds, setSavingRoleIds] = useState({});
  const [newRoleName, setNewRoleName] = useState("");
  const [newRoleError, setNewRoleError] = useState("");
  const [savingNewRole, setSavingNewRole] = useState(false);
  const [deletingRoleIds, setDeletingRoleIds] = useState({});

  useEffect(() => {
    let mounted = true;

    async function loadData() {
      setLoading(true);
      setError("");

      try {
        const [appResponse, rolesResponse] = await Promise.all([
          developerApplicationsService.getApplication(appId),
          developerApplicationsService.listRoles(appId),
        ]);

        if (!mounted) return;

        const loadedApp = normalizeApplication(appResponse.application);
        const loadedRoles = rolesResponse.roles.map(normalizeRole);
        setApplication(loadedApp);
        setRoles(loadedRoles);
        setRoleDrafts(
          Object.fromEntries(
            loadedRoles.map((role) => [
              role.tenantRoleId,
              {
                roleName: role.roleName,
                status: role.status,
                webSessionTimeoutValue: String(role.webSessionTimeoutValue ?? 10),
                webSessionTimeoutUnit: role.webSessionTimeoutUnit || "hours",
                mobileSessionTimeoutValue: String(role.mobileSessionTimeoutValue ?? 6),
                mobileSessionTimeoutUnit: role.mobileSessionTimeoutUnit || "months",
                requireSignupOtp: Boolean(role.requireSignupOtp),
                totpMfaPolicy: role.totpMfaPolicy || "optional",
              },
            ])
          )
        );
      } catch (requestError) {
        if (!mounted) return;
        setError(requestError.response?.data?.error || "Unable to load the role management page.");
      } finally {
        if (mounted) {
          setLoading(false);
        }
      }
    }

    loadData();

    return () => {
      mounted = false;
    };
  }, [appId]);

  const summary = useMemo(() => {
    const active = roles.filter((role) => role.status === "active").length;
    const disabled = roles.filter((role) => role.status === "disabled").length;

    return {
      total: roles.length,
      active,
      disabled,
    };
  }, [roles]);

  function updateRoleDraft(tenantRoleId, key, value) {
    setRoleDrafts((current) => ({
      ...current,
      [tenantRoleId]: {
        ...current[tenantRoleId],
        [key]: value,
      },
    }));
  }

  async function saveRole(tenantRoleId) {
    const draft = roleDrafts[tenantRoleId];
    if (!draft) {
      return;
    }

    const role = roles.find((item) => item.tenantRoleId === tenantRoleId);
    const roleRef = role?.publicRoleId || tenantRoleId;
    setSavingRoleIds((current) => ({ ...current, [tenantRoleId]: true }));
    setError("");

    try {
      const response = await developerApplicationsService.updateRole(
        appId,
        roleRef,
        buildRoleUpdatePayload(draft, {
          supportsWeb: Boolean(application?.supportsWeb),
          supportsMobile: Boolean(application?.supportsMobile),
        })
      );

      const updatedRole = normalizeRole(response.role);
      const nextRoles = roles.map((role) => (role.tenantRoleId === tenantRoleId ? updatedRole : role));
      setRoles(nextRoles);
      setRoleDrafts((current) => ({
        ...current,
        [tenantRoleId]: {
          roleName: updatedRole.roleName,
          status: updatedRole.status,
          webSessionTimeoutValue: String(updatedRole.webSessionTimeoutValue ?? 10),
          webSessionTimeoutUnit: updatedRole.webSessionTimeoutUnit || "hours",
          mobileSessionTimeoutValue: String(updatedRole.mobileSessionTimeoutValue ?? 6),
          mobileSessionTimeoutUnit: updatedRole.mobileSessionTimeoutUnit || "months",
          requireSignupOtp: Boolean(updatedRole.requireSignupOtp),
          totpMfaPolicy: updatedRole.totpMfaPolicy || "optional",
        },
      }));
    } catch (requestError) {
      setError(requestError.response?.data?.error || requestError.message || "Unable to save the role.");
    } finally {
      setSavingRoleIds((current) => ({ ...current, [tenantRoleId]: false }));
    }
  }

  async function deleteRole(tenantRoleId) {
    const role = roles.find((item) => item.tenantRoleId === tenantRoleId);
    if (!role) {
      return;
    }

    setError("");
    setDeletingRoleIds((current) => ({ ...current, [tenantRoleId]: true }));

    const previousRoles = roles;
    const previousRoleDrafts = roleDrafts;
    setRoles((current) => current.filter((item) => item.tenantRoleId !== tenantRoleId));
    setRoleDrafts((current) => {
      const next = { ...current };
      delete next[tenantRoleId];
      return next;
    });

    try {
      await developerApplicationsService.deleteRole(appId, role.publicRoleId || tenantRoleId);
    } catch (requestError) {
      setRoles(previousRoles);
      setRoleDrafts(previousRoleDrafts);
      setError(requestError.response?.data?.error || "Unable to delete the role.");
    } finally {
      setDeletingRoleIds((current) => ({ ...current, [tenantRoleId]: false }));
    }
  }

  async function addRole() {
    if (!newRoleName.trim()) {
      setNewRoleError("Role name is required.");
      return;
    }

    setSavingNewRole(true);
    setNewRoleError("");
    setError("");

    try {
      const response = await developerApplicationsService.createRole(appId, {
        roleName: newRoleName.trim(),
      });

      const createdRole = normalizeRole(response.role);
      setRoles((current) => [...current, createdRole]);
      setRoleDrafts((current) => ({
        ...current,
        [createdRole.tenantRoleId]: {
          roleName: createdRole.roleName,
          status: createdRole.status,
          webSessionTimeoutValue: String(createdRole.webSessionTimeoutValue ?? 10),
          webSessionTimeoutUnit: createdRole.webSessionTimeoutUnit || "hours",
          mobileSessionTimeoutValue: String(createdRole.mobileSessionTimeoutValue ?? 6),
          mobileSessionTimeoutUnit: createdRole.mobileSessionTimeoutUnit || "months",
          requireSignupOtp: Boolean(createdRole.requireSignupOtp),
          totpMfaPolicy: createdRole.totpMfaPolicy || "optional",
        },
      }));
      setNewRoleName("");
    } catch (requestError) {
      setNewRoleError(requestError.response?.data?.error || "Unable to create the role.");
    } finally {
      setSavingNewRole(false);
    }
  }

  return (
    <ConsoleLayout role="developer" email={user?.email} logout={logout}>
      <section className="nexera-dashboard-stack page-enter">
        <div className="nexera-wizard-topbar">
          <Link to="/developer" className="nexera-back-link">
            <ArrowLeft size={16} />
            Applications
          </Link>
        </div>

        <div className="nexera-dashboard-hero">
          <span className="section-kicker">Developer Console</span>
          <h1 className="nexera-dashboard-title">Role Management</h1>
          <p className="nexera-dashboard-copy">
            Review every role code, edit session timeout behavior, and control signup OTP without exposing the code
            itself as an editable field.
          </p>
        </div>

        {error ? (
          <div className="auth-error-banner">
            <CircleAlert size={16} />
            <span>{error}</span>
          </div>
        ) : null}

        {loading ? (
          <div className="nexera-wizard-panel">
            <div className="nexera-loading-panel">
              <Loader2 className="animate-spin" size={18} />
              Loading roles...
            </div>
          </div>
        ) : null}

        {application ? (
          <>
            <div className="nexera-summary-grid">
              <div className="nexera-summary-card">
                <span>Total roles</span>
                <strong>{summary.total}</strong>
              </div>
              <div className="nexera-summary-card">
                <span>Active</span>
                <strong>{summary.active}</strong>
              </div>
              <div className="nexera-summary-card">
                <span>Disabled</span>
                <strong>{summary.disabled}</strong>
              </div>
              <div className="nexera-summary-card">
                <span>Locked codes</span>
                <strong>{summary.total}</strong>
              </div>
            </div>

            <div className="nexera-console-note">
              <ShieldCheck size={16} />
              <span>
                Timeout edits affect future sessions by default, so active users keep their current expiry until they
                sign in again.
              </span>
            </div>

            <section className="nexera-wizard-panel">
              <div className="nexera-panel-header">
                <div>
                  <span className="section-kicker">Add role</span>
                  <h2>Create a new application role</h2>
                </div>
                <Badge tone="info">{application.name}</Badge>
              </div>

              <div className="nexera-form-grid">
                <label className="nexera-form-field">
                  <span>Role name</span>
                  <input
                    className="nexera-input"
                    placeholder="Support"
                    value={newRoleName}
                    onChange={(event) => setNewRoleName(event.target.value)}
                  />
                  {newRoleError ? <small>{newRoleError}</small> : null}
                </label>

              </div>

              <div className="nexera-panel-actions">
                <Button onClick={addRole} disabled={savingNewRole}>
                  {savingNewRole ? <Loader2 className="animate-spin" size={16} /> : <Plus size={16} />}
                  Add role
                </Button>
              </div>
            </section>

            <div className="nexera-role-list">
              {roles.map((role) => {
                const draft = roleDrafts[role.tenantRoleId];
                if (!draft) return null;

                return (
                  <RoleCard
                    key={role.tenantRoleId}
                    role={role}
                    draft={draft}
                    onChange={updateRoleDraft}
                    onSave={saveRole}
                    onDelete={deleteRole}
                    saving={Boolean(savingRoleIds[role.tenantRoleId])}
                    deleting={Boolean(deletingRoleIds[role.tenantRoleId])}
                    supportsWeb={Boolean(application.supportsWeb)}
                    supportsMobile={Boolean(application.supportsMobile)}
                  />
                );
              })}
            </div>

            <div className="nexera-inline-placeholder">
              <UsersRound size={16} />
              <span>
                Public role IDs are generated and locked by Nexera, so the only editable values are the role name, session
                timeout settings, and signup OTP requirement.
              </span>
            </div>
          </>
        ) : null}
      </section>
    </ConsoleLayout>
  );
}
