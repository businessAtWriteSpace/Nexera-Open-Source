import { useEffect, useState } from "react";
import { ArrowLeft, CircleAlert, CreditCard, ExternalLink, Loader2, Mail, ShieldCheck, Settings2, Trash2 } from "lucide-react";
import { useNavigate, useSearchParams } from "react-router-dom";
import ConsoleLayout from "../../layouts/ConsoleLayout";
import { useAuth } from "../../context/AuthContext";
import apiClient from "../../services/apiClient";
import authService from "../../services/authService";
import Button from "../../components/ui/Button";
import Field from "../../components/ui/Field";

function StatusBanner({ tone = "neutral", children }) {
  const toneClass =
    tone === "success"
      ? "border-[rgba(34,197,94,0.3)] bg-[rgba(34,197,94,0.12)] text-green-100"
      : tone === "danger"
        ? "border-[rgba(239,68,68,0.3)] bg-[rgba(239,68,68,0.12)] text-red-100"
        : "border-[var(--border-subtle)] bg-[rgba(255,255,255,0.03)] text-[var(--text-secondary)]";

  return (
    <div className={`flex items-start gap-2 rounded-[1.2rem] border px-4 py-3 ${toneClass}`}>
      {tone === "danger" ? <CircleAlert size={16} className="mt-0.5 shrink-0" /> : null}
      {tone === "success" ? <ShieldCheck size={16} className="mt-0.5 shrink-0" /> : null}
      <span className="text-[0.95rem] leading-6">{children}</span>
    </div>
  );
}

const AUTOPAY_ENDPOINT = "/api/developer/billing/autopay";
const AUTOPAY_STATES = {
  disabled: { label: "Off", tone: "neutral" },
  pending: { label: "Awaiting authorization", tone: "warning" },
  active: { label: "On", tone: "success" },
  revoking: { label: "Turning off", tone: "warning" },
};
const inr = new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR", maximumFractionDigits: 2 });

function getRazorpayAuthorizationUrl(value) {
  if (!value) return null;

  try {
    const url = new URL(value);
    const trustedHost = ["razorpay.com", "rzp.io"].some(
      (host) => url.hostname === host || url.hostname.endsWith(`.${host}`)
    );
    return url.protocol === "https:" && trustedHost && !url.username && !url.password && !url.port
      ? url.href
      : null;
  } catch {
    return null;
  }
}

function AutoPaySettings() {
  const [autopay, setAutopay] = useState(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [setupOpen, setSetupOpen] = useState(false);
  const [maximum, setMaximum] = useState("");
  const [phone, setPhone] = useState("");
  const status = autopay?.status;
  const state = AUTOPAY_STATES[status];
  const canSetup = status === "disabled" && autopay.available;
  const canRefresh = status === "pending" || status === "revoking" || Boolean(error);
  const canCancel = status === "pending" || status === "active";
  const authorizationUrl = status === "pending" && getRazorpayAuthorizationUrl(autopay?.authorizationUrl);

  useEffect(() => {
    const controller = new AbortController();
    apiClient
      .get(AUTOPAY_ENDPOINT, { signal: controller.signal })
      .then(({ data }) => setAutopay(data.autopay))
      .catch(() => {
        if (!controller.signal.aborted) setError("Could not load AutoPay settings.");
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, []);

  function closeSetup() {
    setSetupOpen(false);
    setMaximum("");
    setPhone("");
  }

  async function updateAutopay(request, fallback) {
    setBusy(true);
    setError("");

    try {
      const { data } = await request();
      setAutopay(data.autopay);
      closeSetup();
    } catch (requestError) {
      const message = requestError.response?.data?.error;
      setError(typeof message === "string" ? message : fallback);
    } finally {
      setBusy(false);
    }
  }

  function startSetup(event) {
    event.preventDefault();
    const number = phone.replace(/[\s()-]/g, "").replace(/^\+91/, "");
    if (!/^[6-9]\d{9}$/.test(number)) {
      setError("Enter a valid Indian mobile number.");
      return;
    }

    updateAutopay(
      () => apiClient.post(AUTOPAY_ENDPOINT, { maxAmountInr: Number(maximum), contact: `+91${number}` }),
      "Could not start AutoPay setup."
    );
  }

  return (
    <article className="nexera-wizard-panel">
      <div className="nexera-panel-header">
        <div>
          <h2 className="nexera-panel-title">AutoPay</h2>
        </div>
        <div className="nexera-card-icon" aria-hidden="true">
          <CreditCard size={18} />
        </div>
      </div>

      <div className="grid gap-4" aria-busy={loading || busy}>
        {loading ? <p role="status">Loading AutoPay settings…</p> : null}
        {state ? (
          <div className="flex flex-wrap items-center gap-3" role="status">
            <span className={`nexera-badge nexera-badge-${state.tone}`}>{state.label}</span>
            {autopay.maxAmountInr && status !== "disabled" ? (
              <span className="text-sm text-[var(--text-secondary)]">
                Up to {inr.format(autopay.maxAmountInr)} per invoice
              </span>
            ) : null}
          </div>
        ) : null}
        {status === "disabled" && !autopay.available ? (
          <p className="text-sm text-[var(--text-secondary)]">AutoPay is currently unavailable for this account.</p>
        ) : null}
        {canSetup ? (
          <p className="text-sm text-[var(--text-secondary)]">
            Pay monthly invoices automatically with UPI. You can also pay manually.
          </p>
        ) : null}
        {status === "pending" ? (
          <p className="text-sm text-[var(--text-secondary)]">
            Approve the mandate in Razorpay, then refresh to check its status.
          </p>
        ) : null}
        {error ? <div role="alert"><StatusBanner tone="danger">{error}</StatusBanner></div> : null}

        {canSetup && setupOpen ? (
          <form className="grid gap-3" onSubmit={startSetup}>
            <div className="nexera-form-grid">
              <Field
                label="Maximum per invoice (₹)"
                type="number"
                min="1"
                max={autopay.limitInr}
                step="0.01"
                inputMode="decimal"
                value={maximum}
                onChange={(event) => setMaximum(event.target.value)}
                required
                disabled={busy}
              />
              <Field
                label="Indian mobile number"
                type="tel"
                autoComplete="tel"
                value={phone}
                onChange={(event) => setPhone(event.target.value)}
                required
                disabled={busy}
              />
            </div>
            <p className="text-sm text-[var(--text-secondary)]">
              Choose a limit up to {inr.format(autopay.limitInr)}. Razorpay uses your mobile number and a ₹1
              authorization payment to set up the mandate.
            </p>
            <div className="flex flex-wrap gap-3">
              <Button type="submit" disabled={busy}>Create mandate</Button>
              <Button variant="ghost" onClick={() => { closeSetup(); setError(""); }} disabled={busy}>Cancel</Button>
            </div>
          </form>
        ) : null}

        {(canSetup && !setupOpen) || authorizationUrl || canRefresh || canCancel ? (
          <div className="flex flex-wrap items-center gap-3">
            {canSetup && !setupOpen ? (
              <Button onClick={() => setSetupOpen(true)} disabled={busy}>Set up AutoPay</Button>
            ) : null}
            {authorizationUrl && !busy ? (
              <a
                className="nexera-button nexera-button-primary inline-flex items-center gap-2"
                href={authorizationUrl}
                target="_blank"
                rel="noopener noreferrer"
              >
                Authorize with Razorpay <ExternalLink size={14} aria-hidden="true" />
              </a>
            ) : null}
            {canRefresh ? (
              <Button
                variant="ghost"
                onClick={() => updateAutopay(() => apiClient.get(AUTOPAY_ENDPOINT), "Could not refresh AutoPay status.")}
                disabled={busy}
              >
                Refresh status
              </Button>
            ) : null}
            {canCancel ? (
              <Button
                variant="ghost"
                onClick={() => updateAutopay(() => apiClient.delete(AUTOPAY_ENDPOINT), "Could not turn off AutoPay.")}
                disabled={busy}
              >
                {status === "pending" ? "Cancel setup" : "Turn off AutoPay"}
              </Button>
            ) : null}
          </div>
        ) : null}
      </div>
    </article>
  );
}

export default function DeveloperProfileSettingsPage() {
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const { user, logout, refreshUser, clearSession } = useAuth();

  const [passwordForm, setPasswordForm] = useState({
    currentPassword: "",
    newPassword: "",
    confirmPassword: "",
  });
  const [emailForm, setEmailForm] = useState({
    currentPassword: "",
    newEmail: "",
    code: "",
  });
  const [deleteForm, setDeleteForm] = useState({
    currentPassword: "",
    code: "",
  });
  const [passwordBusy, setPasswordBusy] = useState(false);
  const [emailBusy, setEmailBusy] = useState(false);
  const [deleteBusy, setDeleteBusy] = useState(false);
  const [passwordMessage, setPasswordMessage] = useState("");
  const [emailMessage, setEmailMessage] = useState("");
  const [deleteMessage, setDeleteMessage] = useState("");
  const [passwordError, setPasswordError] = useState("");
  const [emailError, setEmailError] = useState("");
  const [deleteError, setDeleteError] = useState("");
  const [emailOtpRequested, setEmailOtpRequested] = useState(false);
  const [deleteOtpRequested, setDeleteOtpRequested] = useState(false);

  useEffect(() => {
    const step = searchParams.get("step");
    if (step === "delete-account") {
      setDeleteOtpRequested(true);
    }
  }, [searchParams]);

  const handlePasswordChange = async (event) => {
    event.preventDefault();
    setPasswordBusy(true);
    setPasswordError("");
    setPasswordMessage("");

    try {
      const response = await authService.changePassword(passwordForm);
      setPasswordMessage(response.message || "Password updated successfully.");
      setPasswordForm({
        currentPassword: "",
        newPassword: "",
        confirmPassword: "",
      });
    } catch (requestError) {
      setPasswordError(requestError.response?.data?.error || "Unable to update the password right now.");
    } finally {
      setPasswordBusy(false);
    }
  };

  const handleRequestEmailOtp = async (event) => {
    event.preventDefault();
    setEmailBusy(true);
    setEmailError("");
    setEmailMessage("");

    try {
      const response = await authService.requestChangeEmail({
        currentPassword: emailForm.currentPassword,
        newEmail: emailForm.newEmail,
      });

      setEmailOtpRequested(true);
      setEmailMessage(response.message || "A verification code has been sent to the new email address.");
    } catch (requestError) {
      setEmailError(requestError.response?.data?.error || "Unable to start the email change right now.");
    } finally {
      setEmailBusy(false);
    }
  };

  const handleVerifyEmailOtp = async (event) => {
    event.preventDefault();
    setEmailBusy(true);
    setEmailError("");
    setEmailMessage("");

    try {
      const response = await authService.verifyChangeEmail({
        email: emailForm.newEmail,
        code: emailForm.code,
      });

      setEmailMessage(response.message || "Email updated successfully.");
      setEmailOtpRequested(false);
      setEmailForm({
        currentPassword: "",
        newEmail: "",
        code: "",
      });
      await refreshUser();
    } catch (requestError) {
      setEmailError(requestError.response?.data?.error || "Unable to verify the email change right now.");
    } finally {
      setEmailBusy(false);
    }
  };

  const handleRequestDeleteOtp = async (event) => {
    event.preventDefault();
    setDeleteBusy(true);
    setDeleteError("");
    setDeleteMessage("");

    try {
      const response = await authService.requestDeleteAccountOtp({
        currentPassword: deleteForm.currentPassword,
      });

      setDeleteOtpRequested(true);
      setDeleteMessage(response.message || "A deletion code has been sent to your email.");
    } catch (requestError) {
      setDeleteError(requestError.response?.data?.error || "Unable to start account deletion right now.");
    } finally {
      setDeleteBusy(false);
    }
  };

  const handleVerifyDeleteOtp = async (event) => {
    event.preventDefault();
    setDeleteBusy(true);
    setDeleteError("");
    setDeleteMessage("");

    try {
      const response = await authService.verifyDeleteAccountOtp({
        code: deleteForm.code,
      });

      setDeleteMessage(response.message || "Tenant account deleted successfully.");
      clearSession();
      navigate("/login", { replace: true });
    } catch (requestError) {
      setDeleteError(requestError.response?.data?.error || "Unable to delete the account right now.");
    } finally {
      setDeleteBusy(false);
    }
  };

  return (
    <ConsoleLayout role="developer" email={user?.email} logout={logout}>
      <section className="nexera-dashboard-stack page-enter">
        <div className="nexera-wizard-topbar">
          <Button variant="ghost" onClick={() => navigate("/developer")} className="justify-start">
            <ArrowLeft size={16} />
            Back to Applications
          </Button>
        </div>

        <div className="nexera-dashboard-hero">
          <span className="section-kicker">Developer Console</span>
          <h1 className="nexera-dashboard-title">Profile Settings</h1>
          <p className="nexera-dashboard-copy">
            Manage the owner account for this tenant, update your password, confirm email changes with a code, and
            remove the tenant when you are sure.
          </p>
        </div>

        <div className="grid gap-4">
          <article className="nexera-wizard-panel">
            <div className="nexera-panel-header">
              <div>
                <div className="nexera-panel-kicker">Account details</div>
                <h2 className="nexera-panel-title">Current profile</h2>
              </div>
              <div className="nexera-card-icon">
                <Settings2 size={18} />
              </div>
            </div>

            <div className="nexera-console-note nexera-profile-email-note">
              <ShieldCheck size={16} />
              <strong>Email</strong>
              <span>{user?.email || "No email available"}</span>
            </div>
          </article>

          <AutoPaySettings />

          <article className="nexera-wizard-panel">
            <div className="nexera-panel-header">
              <div>
                <div className="nexera-panel-kicker">Security</div>
                <h2 className="nexera-panel-title">Change password</h2>
              </div>
              <div className="nexera-card-icon">
                <ShieldCheck size={18} />
              </div>
            </div>

            <form className="grid gap-4" onSubmit={handlePasswordChange}>
              <div className="nexera-form-grid">
                <Field
                  label="Current password"
                  type="password"
                  autoComplete="current-password"
                  value={passwordForm.currentPassword}
                  onChange={(event) =>
                    setPasswordForm((current) => ({ ...current, currentPassword: event.target.value }))
                  }
                  placeholder="Enter your old password"
                />
                <Field
                  label="New password"
                  type="password"
                  autoComplete="new-password"
                  value={passwordForm.newPassword}
                  onChange={(event) => setPasswordForm((current) => ({ ...current, newPassword: event.target.value }))}
                  placeholder="Enter a new password"
                />
              </div>

              <Field
                label="Confirm new password"
                type="password"
                autoComplete="new-password"
                value={passwordForm.confirmPassword}
                onChange={(event) =>
                  setPasswordForm((current) => ({ ...current, confirmPassword: event.target.value }))
                }
                placeholder="Repeat the new password"
              />

              {passwordError ? <StatusBanner tone="danger">{passwordError}</StatusBanner> : null}
              {passwordMessage ? <StatusBanner tone="success">{passwordMessage}</StatusBanner> : null}

              <div className="flex flex-wrap items-center gap-3">
                <Button type="submit" disabled={passwordBusy}>
                  {passwordBusy ? <Loader2 size={16} className="animate-spin" /> : null}
                  Update password
                </Button>
              </div>
            </form>
          </article>

          <article className="nexera-wizard-panel">
            <div className="nexera-panel-header">
              <div>
                <div className="nexera-panel-kicker">Identity</div>
                <h2 className="nexera-panel-title">Change email with OTP</h2>
              </div>
              <div className="nexera-card-icon">
                <Mail size={18} />
              </div>
            </div>

            <form className="grid gap-4" onSubmit={emailOtpRequested ? handleVerifyEmailOtp : handleRequestEmailOtp}>
              <div className="nexera-form-grid">
                <Field
                  label="Current password"
                  type="password"
                  autoComplete="current-password"
                  value={emailForm.currentPassword}
                  onChange={(event) => setEmailForm((current) => ({ ...current, currentPassword: event.target.value }))}
                  placeholder="Enter your current password"
                  disabled={emailOtpRequested}
                />
                <Field
                  label="New email"
                  type="email"
                  autoComplete="email"
                  value={emailForm.newEmail}
                  onChange={(event) => setEmailForm((current) => ({ ...current, newEmail: event.target.value }))}
                  placeholder="user@example.invalid"
                  disabled={emailOtpRequested}
                />
              </div>

              {emailOtpRequested ? (
                <Field
                  label="Verification code"
                  value={emailForm.code}
                  onChange={(event) => setEmailForm((current) => ({ ...current, code: event.target.value }))}
                  placeholder="Enter the code from your email"
                />
              ) : null}

              {emailError ? <StatusBanner tone="danger">{emailError}</StatusBanner> : null}
              {emailMessage ? <StatusBanner tone="success">{emailMessage}</StatusBanner> : null}

              <div className="flex flex-wrap items-center gap-3">
                <Button type="submit" disabled={emailBusy}>
                  {emailBusy ? <Loader2 size={16} className="animate-spin" /> : null}
                  {emailOtpRequested ? "Verify email change" : "Send verification code"}
                </Button>
                {emailOtpRequested ? (
                  <Button
                    type="button"
                    variant="ghost"
                    onClick={() => {
                      setEmailOtpRequested(false);
                      setEmailForm((current) => ({ ...current, code: "" }));
                    }}
                  >
                    Reset email flow
                  </Button>
                ) : null}
              </div>
            </form>
          </article>

          <article className="nexera-wizard-panel">
            <div className="nexera-panel-header">
              <div>
                <div className="nexera-panel-kicker">Danger zone</div>
                <h2 className="nexera-panel-title">Delete tenant account</h2>
              </div>
              <div className="nexera-card-icon text-red-300">
                <Trash2 size={18} />
              </div>
            </div>

            <form className="grid gap-4" onSubmit={deleteOtpRequested ? handleVerifyDeleteOtp : handleRequestDeleteOtp}>
              <Field
                label="Current password"
                type="password"
                autoComplete="current-password"
                value={deleteForm.currentPassword}
                onChange={(event) =>
                  setDeleteForm((current) => ({ ...current, currentPassword: event.target.value }))
                }
                placeholder="Enter your current password"
                disabled={deleteOtpRequested}
              />

              {deleteOtpRequested ? (
                <Field
                  label="Deletion code"
                  value={deleteForm.code}
                  onChange={(event) => setDeleteForm((current) => ({ ...current, code: event.target.value }))}
                  placeholder="Enter the code from your email"
                />
              ) : null}

              {deleteError ? <StatusBanner tone="danger">{deleteError}</StatusBanner> : null}
              {deleteMessage ? <StatusBanner tone="success">{deleteMessage}</StatusBanner> : null}

              <div className="flex flex-wrap items-center gap-3">
                <Button
                  type="submit"
                  disabled={deleteBusy}
                  className="border border-[rgba(239,68,68,0.3)] bg-[rgba(239,68,68,0.12)] text-red-100 hover:border-[rgba(239,68,68,0.48)] hover:bg-[rgba(239,68,68,0.18)] hover:text-red-50"
                >
                  {deleteBusy ? <Loader2 size={16} className="animate-spin" /> : null}
                  {deleteOtpRequested ? "Delete account" : "Send deletion code"}
                </Button>
                {deleteOtpRequested ? (
                  <Button
                    type="button"
                    variant="ghost"
                    onClick={() => {
                      setDeleteOtpRequested(false);
                      setDeleteForm((current) => ({ ...current, code: "" }));
                    }}
                  >
                    Cancel deletion flow
                  </Button>
                ) : null}
              </div>
            </form>
          </article>

        </div>
      </section>
    </ConsoleLayout>
  );
}
