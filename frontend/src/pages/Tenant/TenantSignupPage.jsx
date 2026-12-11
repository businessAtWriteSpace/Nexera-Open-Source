import { useEffect, useMemo, useState } from "react";
import { Link, Navigate, useLocation } from "react-router-dom";
import { motion as Motion } from "framer-motion";
import { ArrowLeft, Eye, EyeOff, Mail, Sparkles } from "lucide-react";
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

function isStrongPassword(value) {
  return /^(?=.*[a-z])(?=.*[A-Z])(?=.*\d).{8,128}$/.test(value);
}

export default function TenantSignupPage() {
  const location = useLocation();
  const { user, isAuthenticated, loading } = useAuth();
  const [form, setForm] = useState({
    name: "",
    email: "",
    password: "",
    confirmPassword: "",
  });
  const [tenantContext, setTenantContext] = useState({
    clientId: "",
    roleId: "",
    returnTo: "/",
  });
  const [hostedAuthParams, setHostedAuthParams] = useState({});
  const [submitError, setSubmitError] = useState("");
  const [successMessage, setSuccessMessage] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);

  const inputClass =
    "w-full rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-glass)] px-4 py-3 text-[var(--text-primary)] placeholder-[var(--text-muted)] focus:outline-none focus:ring-2 focus:ring-[var(--accent)]/45 focus:border-[var(--accent)]/45 transition";
  const labelClass = "mb-1.5 block text-sm font-medium text-[var(--text-primary)]";
  const cardClass =
    "auth-card overflow-hidden rounded-[2rem] border border-[var(--border-subtle)] bg-[var(--bg-glass)] shadow-[var(--shadow-md)] backdrop-blur";
  const sectionClass =
    "auth-section rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-glass-strong)] p-4 md:p-5";

  const summaryItems = useMemo(
    () => [
      { label: "Client ID", value: tenantContext.clientId || "Not provided" },
      { label: "Public role ID", value: tenantContext.roleId || "Not provided" },
    ],
    [tenantContext]
  );

  useEffect(() => {
    const params = new URLSearchParams(location.search);

    setForm((current) => ({
      ...current,
      name: params.get("name") || current.name,
      email: params.get("email") || current.email,
    }));

    setTenantContext({
      clientId: params.get("client_id") || params.get("clientId") || "",
      roleId:
        params.get("public_role_id") ||
        params.get("publicRoleId") ||
        params.get("role_id") ||
        params.get("roleId") ||
        params.get("roleCode") ||
        "",
      returnTo: readSafeReturnTo(params.get("returnTo")),
    });
    setHostedAuthParams(readHostedAuthParams(params));
  }, [location.search]);

  if (!loading && isAuthenticated && user?.role && user.role !== "tenant_user") {
    return <Navigate to={user.role === "admin" ? "/admin" : "/developer"} replace />;
  }

  async function handleSubmit(event) {
    event.preventDefault();
    setSubmitError("");
    setSuccessMessage("");

    if (!tenantContext.clientId || !tenantContext.roleId) {
      setSubmitError("This hosted signup link is missing client or public role details.");
      return;
    }

    if (!form.name || !form.email || !form.password || !form.confirmPassword) {
      setSubmitError("Please fill in your name, email, password, and confirm password.");
      return;
    }

    if (!isStrongPassword(form.password)) {
      setSubmitError("Password must be 8-128 characters and include upper, lower, and number.");
      return;
    }

    if (form.password !== form.confirmPassword) {
      setSubmitError("Passwords do not match.");
      return;
    }

    setIsSubmitting(true);

    try {
      const response = await authService.tenantSignup({
        clientId: tenantContext.clientId,
        publicRoleId: tenantContext.roleId,
        name: form.name.trim(),
        email: form.email.trim(),
        password: form.password,
        confirmPassword: form.confirmPassword,
        returnTo: tenantContext.returnTo,
        platform: "web",
        ...hostedAuthParamsToPayload(hostedAuthParams),
      });

      if (response?.verificationRequired) {
        setSuccessMessage("Verification code sent. Enter it inside the application where signup started.");
        return;
      }

      window.location.assign(tenantContext.returnTo);
    } catch (requestError) {
      setSubmitError(getApiErrorMessage(requestError, "Unable to create your account right now."));
    } finally {
      setIsSubmitting(false);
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
                Hosted signup
              </div>
              <h1 className="mt-4 text-2xl font-semibold text-[var(--text-primary)] md:text-3xl">
                Create your account
              </h1>
              <p className="mt-2 text-b2 text-[var(--text-secondary)]">
                Sign up for this application with the hosted flow and we&apos;ll handle the activation check for you.
              </p>
            </div>

            <div className="px-5 py-5 md:px-8 md:py-8">
              {submitError ? (
                <div className="mb-6 rounded-2xl border border-red-500/30 bg-red-500/10 px-4 py-3 text-b2 text-red-200">
                  {submitError}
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
                    <h2 className="text-base font-semibold text-[var(--text-primary)] md:text-lg">Application context</h2>
                    <p className="mt-1 text-c2 text-[var(--text-muted)]">
                      This link identifies the client and public role for your signup.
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
                      <h2 className="text-base font-semibold text-[var(--text-primary)] md:text-lg">Your details</h2>
                      <p className="mt-1 text-c2 text-[var(--text-muted)]">
                        Enter the name, email, and password for the account.
                      </p>
                    </div>
                  </div>

                  <div className="grid grid-cols-1 gap-4">
                    <div>
                      <label className={labelClass}>
                        Name <span className="text-red-500">*</span>
                      </label>
                      <input
                        type="text"
                        name="name"
                        value={form.name}
                        onChange={(event) => setForm((current) => ({ ...current, name: event.target.value }))}
                        placeholder="Enter your name"
                        className={inputClass}
                        required
                      />
                    </div>

                    <div>
                      <label className={labelClass}>
                        Email <span className="text-red-500">*</span>
                      </label>
                      <input
                        type="email"
                        name="email"
                        value={form.email}
                        onChange={(event) => setForm((current) => ({ ...current, email: event.target.value }))}
                        placeholder="Enter your email"
                        className={inputClass}
                        required
                      />
                    </div>

                    <div>
                      <label className={labelClass}>
                        Password <span className="text-red-500">*</span>
                      </label>
                      <div className="relative">
                        <input
                          type={showPassword ? "text" : "password"}
                          name="password"
                          value={form.password}
                          onChange={(event) => setForm((current) => ({ ...current, password: event.target.value }))}
                          placeholder="Use 8+ characters with upper, lower, and a number"
                          required
                          className={`${inputClass} pr-12`}
                        />
                        <button
                          type="button"
                          onClick={() => setShowPassword((value) => !value)}
                          className="absolute inset-y-0 right-0 flex items-center px-4 text-[var(--text-muted)]"
                          tabIndex={-1}
                        >
                          {showPassword ? <EyeOff size={20} /> : <Eye size={20} />}
                        </button>
                      </div>
                    </div>

                    <div>
                      <label className={labelClass}>
                        Confirm password <span className="text-red-500">*</span>
                      </label>
                      <div className="relative">
                        <input
                          type={showPassword ? "text" : "password"}
                          name="confirmPassword"
                          value={form.confirmPassword}
                          onChange={(event) => setForm((current) => ({ ...current, confirmPassword: event.target.value }))}
                          placeholder="Re-enter your password"
                          required
                          className={`${inputClass} pr-12`}
                        />
                        <button
                          type="button"
                          onClick={() => setShowPassword((value) => !value)}
                          className="absolute inset-y-0 right-0 flex items-center px-4 text-[var(--text-muted)]"
                          tabIndex={-1}
                        >
                          {showPassword ? <EyeOff size={20} /> : <Eye size={20} />}
                        </button>
                      </div>
                    </div>
                  </div>
                </section>

                <section className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-glass)] p-4 md:p-5">
                  <div className="flex flex-col gap-4">
                    <div className="mx-auto w-full max-w-sm">
                      <Button
                        type="submit"
                        variant="primary"
                        disabled={isSubmitting}
                        className="w-full rounded-2xl bg-[var(--accent)] py-3 text-white shadow-[0_18px_45px_rgba(30,166,114,0.25)] hover:bg-[var(--accent-hover)] hover:shadow-[0_18px_55px_rgba(30,166,114,0.35)]"
                      >
                        {isSubmitting ? "Creating account..." : "Create account"}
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
