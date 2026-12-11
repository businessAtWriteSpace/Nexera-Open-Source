import { useEffect, useMemo, useState } from "react";
import { Link, Navigate, useLocation, useNavigate } from "react-router-dom";
import { motion as Motion } from "framer-motion";
import { ArrowLeft, Mail, Sparkles } from "lucide-react";
import { useAuth } from "../../context/AuthContext";
import NexeraSurface from "../../components/NexeraSurface";
import Button from "../../components/ui/Button";
import authService from "../../services/authService";
import { getApiErrorMessage } from "../../utils/apiError";
import {
  hostedAuthParamsToPayload,
  readHostedAuthParams,
} from "../../utils/hostedAuthParams";

function readSafeReturnTo(value) {
  if (!value || typeof value !== "string") {
    return "/";
  }

  return value.startsWith("/") ? value : "/";
}

export default function TenantLoginOtpPage() {
  const navigate = useNavigate();
  const location = useLocation();
  const { user, isAuthenticated, loading } = useAuth();
  const [form, setForm] = useState({
    clientId: "",
    roleId: "",
    email: "",
    code: "",
    returnTo: "/",
  });
  const [otpStep, setOtpStep] = useState(false);
  const [error, setError] = useState("");
  const [successMessage, setSuccessMessage] = useState("");
  const [isRequesting, setIsRequesting] = useState(false);
  const [isVerifying, setIsVerifying] = useState(false);
  const [hostedAuthParams, setHostedAuthParams] = useState({});

  const inputClass =
    "w-full rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-glass)] px-4 py-3 text-[var(--text-primary)] placeholder-[var(--text-muted)] focus:outline-none focus:ring-2 focus:ring-[var(--accent)]/45 focus:border-[var(--accent)]/45 transition";
  const labelClass = "mb-1.5 block text-sm font-medium text-[var(--text-primary)]";
  const cardClass =
    "auth-card overflow-hidden rounded-[2rem] border border-[var(--border-subtle)] bg-[var(--bg-glass)] shadow-[var(--shadow-md)] backdrop-blur";
  const sectionClass =
    "auth-section rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-glass-strong)] p-4 md:p-5";

  const summaryItems = useMemo(
    () => [
      { label: "Client ID", value: form.clientId || "Not provided" },
      { label: "Public role ID", value: form.roleId || "Not provided" },
      { label: "Email", value: form.email || "Not provided" },
    ],
    [form]
  );

  useEffect(() => {
    const params = new URLSearchParams(location.search);

    setForm({
      clientId: params.get("client_id") || params.get("clientId") || "",
      roleId:
        params.get("public_role_id") ||
        params.get("publicRoleId") ||
        params.get("role_id") ||
        params.get("roleId") ||
        params.get("roleCode") ||
        "",
      email: params.get("email") || "",
      code: "",
      returnTo: readSafeReturnTo(params.get("returnTo")),
    });
    setHostedAuthParams(readHostedAuthParams(params));

    if (params.get("mode") === "otp") {
      setOtpStep(true);
    }
  }, [location.search]);

  if (!loading && isAuthenticated && user?.role && user.role !== "tenant_user") {
    return <Navigate to={user.role === "admin" ? "/admin" : "/developer"} replace />;
  }

  async function handleSubmit(event) {
    event.preventDefault();
    setError("");
    setSuccessMessage("");

    if (!form.clientId || !form.roleId || !form.email) {
      setError("This login link is missing client, public role, or email details.");
      return;
    }

    if (!otpStep) {
      setIsRequesting(true);
      try {
        await authService.requestTenantLoginOtp({
          clientId: form.clientId,
          publicRoleId: form.roleId,
          email: form.email,
          returnTo: form.returnTo,
          ...hostedAuthParamsToPayload(hostedAuthParams),
        });
        setOtpStep(true);
        setSuccessMessage("A login code has been sent to your email.");
      } catch (requestError) {
        setError(getApiErrorMessage(requestError, "Unable to send a login code right now."));
      } finally {
        setIsRequesting(false);
      }
      return;
    }

    if (!form.code) {
      setError("Please enter the login code sent to your email.");
      return;
    }

    setIsVerifying(true);

    try {
      await authService.verifyTenantLoginOtp({
        clientId: form.clientId,
        publicRoleId: form.roleId,
        email: form.email,
        code: form.code,
        platform: "web",
        ...hostedAuthParamsToPayload(hostedAuthParams),
      });
      window.location.assign(form.returnTo);
    } catch (requestError) {
      setError(getApiErrorMessage(requestError, "Invalid email or login code."));
    } finally {
      setIsVerifying(false);
    }
  }

  async function handleResend() {
    setError("");
    setSuccessMessage("");

    if (!form.clientId || !form.roleId || !form.email) {
      setError("This login link is missing client, public role, or email details.");
      return;
    }

    setIsRequesting(true);

    try {
      await authService.requestTenantLoginOtp({
        clientId: form.clientId,
        publicRoleId: form.roleId,
        email: form.email,
        returnTo: form.returnTo,
        ...hostedAuthParamsToPayload(hostedAuthParams),
      });
      setOtpStep(true);
      setSuccessMessage("A fresh login code has been sent.");
    } catch (requestError) {
      setError(getApiErrorMessage(requestError, "Unable to resend the login code right now."));
    } finally {
      setIsRequesting(false);
    }
  }

  return (
    <NexeraSurface>
      <div className="nexera-auth-page">
        <div className="nexera-auth-page-frame">
          <div className="mb-4 flex justify-start">
            <Link
              to="/"
              className="inline-flex items-center justify-center gap-2 rounded-2xl border border-[var(--border-strong)] bg-[var(--bg-glass)] px-5 py-2.5 text-b2 font-medium text-[var(--text-primary)] backdrop-blur transition hover:border-[var(--accent)] hover:text-[var(--accent)]"
            >
              <ArrowLeft className="h-4 w-4" />
              Website
            </Link>
          </div>

          <Motion.div
            className={cardClass}
            initial={{ opacity: 0, y: 18 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.3, ease: [0.22, 1, 0.36, 1] }}
          >
            <div className="border-b border-[var(--border-subtle)] bg-[var(--bg-primary)] px-5 py-6 text-center md:px-8 md:py-7">
              <div className="mx-auto inline-flex items-center gap-2 rounded-full border border-[var(--border-accent)] bg-[rgba(30,166,114,0.08)] px-4 py-2 text-xs font-semibold uppercase tracking-[0.22em] text-[var(--accent)]">
                <Sparkles className="h-3.5 w-3.5" />
                Passwordless login
              </div>
              <h1 className="mt-4 text-2xl font-semibold text-[var(--text-primary)] md:text-3xl">
                Verify your login code
              </h1>
              <p className="mt-2 text-b2 text-[var(--text-secondary)]">
                Use the one-time code sent to your email to log in to this application.
              </p>
            </div>

            <div className="px-5 py-5 md:px-8 md:py-8">
              {error ? (
                <div className="mb-6 rounded-2xl border border-red-500/30 bg-red-500/10 px-4 py-3 text-b2 text-red-200">
                  {error}
                </div>
              ) : null}

              {successMessage ? (
                <div className="mb-6 rounded-2xl border border-emerald-500/30 bg-emerald-500/10 px-4 py-3 text-b2 text-emerald-200">
                  {successMessage}
                </div>
              ) : null}

              <form onSubmit={handleSubmit} className="space-y-6" noValidate>
                <section className={sectionClass}>
                  <div className="mb-4">
                    <h2 className="text-base font-semibold text-[var(--text-primary)] md:text-lg">Login context</h2>
                    <p className="mt-1 text-c2 text-[var(--text-muted)]">
                      These details identify the account that should receive the code.
                    </p>
                  </div>

                  <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                    {summaryItems.map((item) => (
                      <div
                        key={item.label}
                        className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-primary)] px-4 py-3"
                      >
                        <p className="text-c2 uppercase tracking-[0.22em] text-[var(--text-muted)]">{item.label}</p>
                        <p className="mt-2 text-sm font-semibold text-[var(--text-primary)]">{item.value}</p>
                      </div>
                    ))}
                  </div>
                </section>

                <section className={sectionClass}>
                  <div className="mb-4 flex items-center gap-3">
                    <div className="flex h-11 w-11 items-center justify-center rounded-2xl border border-[var(--border-accent)] bg-[rgba(30,166,114,0.08)] text-[var(--accent)]">
                      <Mail className="h-5 w-5" />
                    </div>
                    <div>
                      <h2 className="text-base font-semibold text-[var(--text-primary)] md:text-lg">Login code</h2>
                      <p className="mt-1 text-c2 text-[var(--text-muted)]">
                        {!otpStep ? "Request a code first, then enter it here." : "Enter the code from your email."}
                      </p>
                    </div>
                  </div>

                  <div className="grid grid-cols-1 gap-4">
                    {!otpStep ? (
                      <div className="text-c2 text-[var(--text-muted)]">
                        We&apos;ll send a one-time login code to the email shown above.
                      </div>
                    ) : (
                      <div>
                        <label className={labelClass}>
                          Login code <span className="text-red-500">*</span>
                        </label>
                        <input
                          type="text"
                          name="code"
                          value={form.code}
                          onChange={(event) => setForm((current) => ({ ...current, code: event.target.value }))}
                          placeholder="Enter login code"
                          className={inputClass}
                          required
                        />
                      </div>
                    )}
                  </div>
                </section>

                <section className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-glass)] p-4 md:p-5">
                  <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                    <div className="text-c2 text-[var(--text-muted)]">
                      {otpStep ? "You can resend the code if the previous one expired." : "Start by sending a login code."}
                    </div>
                    <div className="flex flex-col gap-3 sm:flex-row">
                      {otpStep ? (
                        <Button
                          type="button"
                          variant="ghost"
                          onClick={handleResend}
                          disabled={isRequesting}
                          className="rounded-2xl px-5 py-3"
                        >
                          {isRequesting ? "Sending..." : "Resend code"}
                        </Button>
                      ) : null}
                      <Button
                        type="submit"
                        variant="primary"
                        disabled={isRequesting || isVerifying}
                        className="rounded-2xl bg-[var(--accent)] px-6 py-3 text-white shadow-[0_18px_45px_rgba(30,166,114,0.25)] hover:bg-[var(--accent-hover)] hover:shadow-[0_18px_55px_rgba(30,166,114,0.35)]"
                      >
                        {otpStep
                          ? isVerifying
                            ? "Verifying..."
                            : "Verify login"
                          : isRequesting
                            ? "Sending..."
                            : "Send login code"}
                      </Button>
                    </div>
                  </div>
                </section>
              </form>
            </div>
          </Motion.div>
        </div>
      </div>
    </NexeraSurface>
  );
}
