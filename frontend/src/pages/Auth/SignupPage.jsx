import { useEffect, useState } from "react";
import { Link, Navigate, useLocation, useNavigate } from "react-router-dom";
import { motion as Motion } from "framer-motion";
import { ArrowLeft, Eye, EyeOff, RefreshCw, ShieldCheck, Sparkles } from "lucide-react";
import { useAuth } from "../../context/AuthContext";
import NexeraSurface from "../../components/NexeraSurface";
import Button from "../../components/ui/Button";
import { LEGAL_ROUTES } from "../../components/legal/legalRoutes";
import authService from "../../services/authService";
import { getApiErrorMessage } from "../../utils/apiError";

function isStrongPassword(value) {
  return /^(?=.*[a-z])(?=.*[A-Z])(?=.*\d).{8,128}$/.test(value);
}

export default function SignupPage() {
  const navigate = useNavigate();
  const location = useLocation();
  const { signup, user, isAuthenticated, loading, refreshUser } = useAuth();
  const [form, setForm] = useState({
    name: "",
    email: "",
    password: "",
    confirmPassword: "",
  });
  const [submitError, setSubmitError] = useState("");
  const [successMessage, setSuccessMessage] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [verificationStep, setVerificationStep] = useState(false);
  const [verificationCode, setVerificationCode] = useState("");
  const [isVerifying, setIsVerifying] = useState(false);
  const [isResending, setIsResending] = useState(false);
  const [acceptedLegalTerms, setAcceptedLegalTerms] = useState(false);
  const [verificationUrl, setVerificationUrl] = useState("");

  const inputClass =
    "w-full rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-glass)] px-4 py-3 text-[var(--text-primary)] placeholder-[var(--text-muted)] focus:outline-none focus:ring-2 focus:ring-[var(--accent)]/45 focus:border-[var(--accent)]/45 transition";
  const labelClass = "mb-1.5 block text-sm font-medium text-[var(--text-primary)]";
  const cardClass =
    "auth-card overflow-hidden rounded-[2rem] border border-[var(--border-subtle)] bg-[var(--bg-glass)] shadow-[var(--shadow-md)] backdrop-blur";
  const sectionClass =
    "auth-section rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-glass-strong)] p-4 md:p-5";

  function toInternalPath(url) {
    const parsed = new URL(url, window.location.origin);
    return `${parsed.pathname}${parsed.search}${parsed.hash}`;
  }

  function openLegalDocument(type) {
    const path = type === "privacy" ? LEGAL_ROUTES.privacy : LEGAL_ROUTES.terms;
    navigate(path, { state: { backgroundLocation: location } });
  }

  useEffect(() => {
    const params = new URLSearchParams(location.search);
    const email = params.get("email");
    const step = params.get("step");

    if (email) {
      setForm((current) => ({ ...current, email: email.trim().toLowerCase() }));
    }

    if (step === "verify") {
      const nextPath = email
        ? `/signup/verify?email=${encodeURIComponent(email.trim().toLowerCase())}`
        : "/signup/verify";
      navigate(nextPath, { replace: true });
    }
  }, [location.search, navigate]);

  if (!loading && isAuthenticated && user) {
    return <Navigate to={user.role === "admin" ? "/admin" : "/developer"} replace />;
  }

  async function handleSubmit(event) {
    event.preventDefault();
    setSubmitError("");

    if (!form.name || !form.email || !form.password || !form.confirmPassword) {
      setSubmitError("Please fill in all required fields.");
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

    if (!acceptedLegalTerms) {
      setSubmitError("Please accept the Privacy Policy and Terms and Conditions before signing up.");
      return;
    }

    setIsSubmitting(true);
    setSubmitError("");
    setSuccessMessage("");

    try {
      const normalizedName = form.name.trim();
      const response = await signup({
        name: normalizedName,
        email: form.email.trim().toLowerCase(),
        password: form.password,
        confirmPassword: form.confirmPassword,
        role: "developer",
        acceptedLegalTerms: true,
      });

      if (response?.verificationRequired) {
        const nextVerificationUrl = response.verificationUrl || "";
        const fallbackVerificationPath = `/signup/verify?email=${encodeURIComponent(form.email.trim().toLowerCase())}`;
        setVerificationUrl(nextVerificationUrl);
        setVerificationCode("");
        setVerificationStep(true);
        setSuccessMessage("Verification code sent. Enter it to finish creating your account.");
        navigate(nextVerificationUrl ? toInternalPath(nextVerificationUrl) : fallbackVerificationPath, { replace: true });
        return;
      }

      navigate("/developer");
    } catch (error) {
      setSubmitError(getApiErrorMessage(error, "Unable to create your account right now."));
    } finally {
      setIsSubmitting(false);
    }
  }

  async function handleVerify(event) {
    event.preventDefault();
    setSubmitError("");
    setSuccessMessage("");

    if (!form.email || !verificationCode) {
      setSubmitError("Please enter the verification code sent to your email.");
      return;
    }

    setIsVerifying(true);

    try {
      await authService.verifyEmail({
        email: form.email.trim().toLowerCase(),
        code: verificationCode.trim(),
      });
      await refreshUser();
      navigate("/developer");
    } catch (error) {
      setSubmitError(getApiErrorMessage(error, "Unable to verify your email right now."));
    } finally {
      setIsVerifying(false);
    }
  }

  async function handleResendCode() {
    setSubmitError("");
    setSuccessMessage("");

    if (!form.email) {
      setSubmitError("Please enter your email first.");
      return;
    }

    setIsResending(true);

    try {
      const response = await authService.resendVerificationEmail({ email: form.email.trim().toLowerCase() });
      if (response?.verificationUrl) {
        setVerificationUrl(response.verificationUrl);
      }
      setVerificationCode("");
      setSuccessMessage("A new verification code has been sent.");
    } catch (error) {
      setSubmitError(getApiErrorMessage(error, "Unable to resend the verification code right now."));
    } finally {
      setIsResending(false);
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
              {verificationStep ? (
                <>
                  <div className="mx-auto inline-flex items-center gap-2 rounded-full border border-[var(--border-accent)] bg-[rgba(30,166,114,0.08)] px-4 py-2 text-xs font-semibold uppercase tracking-[0.22em] text-[var(--accent)]">
                    <Sparkles className="h-3.5 w-3.5" />
                    Verify signup
                  </div>
                  <h1 className="mt-4 text-2xl font-semibold text-[var(--text-primary)] md:text-3xl">
                    Enter the code from your email
                  </h1>
                  <p className="mt-2 text-b2 text-[var(--text-secondary)]">
                    We sent a verification code to <span className="text-[var(--text-primary)]">{form.email}</span>.
                  </p>
                  {verificationUrl ? (
                    <div className="mt-4 inline-flex flex-wrap items-center justify-center gap-3 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-glass)] px-4 py-3 text-sm text-[var(--text-secondary)]">
                      <span>Need the exact verification page again?</span>
                      <button
                        type="button"
                        onClick={() => navigate(toInternalPath(verificationUrl), { replace: true })}
                        className="text-[var(--accent)] hover:text-[var(--accent-hover)] hover:underline"
                      >
                        Open verification link
                      </button>
                    </div>
                  ) : null}
                </>
              ) : (
                <>
                  <h1 className="text-2xl font-semibold text-[var(--text-primary)] md:text-3xl">Create your account</h1>
                  <p className="mt-2 text-b2 text-[var(--text-secondary)]">
                    Sign up as a Developer and start building with Nexera.
                  </p>
                </>
              )}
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

              {!verificationStep ? (
                <form onSubmit={handleSubmit} className="space-y-6" noValidate>
                <section className={sectionClass}>
                  <div className="mb-4">
                    <h2 className="text-base font-semibold text-[var(--text-primary)] md:text-lg">Developer details</h2>
                    <p className="mt-1 text-c2 text-[var(--text-muted)]">
                      Enter your details to receive a verification code.
                    </p>
                  </div>

                  <div className="grid grid-cols-1 gap-4">
                    <div>
                      <label className={labelClass}>
                        Developer Name <span className="text-red-500">*</span>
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
                    <div className="space-y-3 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-glass-strong)] p-4">
                      <div className="flex items-start gap-3">
                        <input
                          id="accept-legal"
                          type="checkbox"
                          checked={acceptedLegalTerms}
                          onChange={(event) => setAcceptedLegalTerms(event.target.checked)}
                          className="mt-1 h-4 w-4 rounded border-[var(--border-strong)] bg-transparent text-[var(--accent)] focus:ring-[var(--accent)]"
                        />
                        <label htmlFor="accept-legal" className="text-sm leading-6 text-[var(--text-primary)]">
                          I agree to the{" "}
                          <button
                            type="button"
                            onClick={() => openLegalDocument("privacy")}
                            className="inline-flex items-center gap-1 text-[var(--accent)] hover:text-[var(--accent-hover)] hover:underline"
                          >
                            Privacy Policy
                          </button>
                          {" "}and{" "}
                          <button
                            type="button"
                            onClick={() => openLegalDocument("terms")}
                            className="inline-flex items-center gap-1 text-[var(--accent)] hover:text-[var(--accent-hover)] hover:underline"
                          >
                            Terms and Conditions
                          </button>
                          {" "}before creating my account.
                        </label>
                      </div>
                      <p className="pl-7 text-sm leading-6 text-[var(--text-secondary)]">
                        You can review how account data deletion works in the{" "}
                        <Link
                          to={LEGAL_ROUTES.dataDeletion}
                          className="inline-flex items-center gap-1 text-[var(--accent)] hover:text-[var(--accent-hover)] hover:underline"
                        >
                          Data Deletion Policy
                        </Link>
                        .
                      </p>
                    </div>

                    <div className="text-center text-b2 text-[var(--text-primary)]">
                      <p>
                        Already have an account?{" "}
                        <Link
                          to="/login"
                          className="text-[var(--accent)] hover:text-[var(--accent-hover)] hover:underline"
                        >
                          Login here
                        </Link>
                      </p>
                    </div>

                    <div className="mx-auto w-full max-w-sm">
                      <Button
                        type="submit"
                        variant="primary"
                        disabled={isSubmitting || !acceptedLegalTerms}
                        className="w-full rounded-2xl bg-[var(--accent)] py-3 text-white shadow-[0_18px_45px_rgba(30,166,114,0.25)] hover:bg-[var(--accent-hover)] hover:shadow-[0_18px_55px_rgba(30,166,114,0.35)]"
                      >
                        {isSubmitting ? "Sending code..." : "Send verification code"}
                      </Button>
                      <p className="mt-2 text-center text-c2 text-[var(--text-muted)]">
                        We'll finish creating your account after the code is verified.
                      </p>
                    </div>
                  </div>
                </section>
                </form>
              ) : (
                <form onSubmit={handleVerify} className="space-y-6" noValidate>
                  <section className={sectionClass}>
                    <div className="mb-4 flex items-center gap-3">
                      <div className="flex h-11 w-11 items-center justify-center rounded-2xl border border-[var(--border-accent)] bg-[rgba(30,166,114,0.08)] text-[var(--accent)]">
                        <ShieldCheck className="h-5 w-5" />
                      </div>
                      <div>
                        <h2 className="text-base font-semibold text-[var(--text-primary)] md:text-lg">Verify your email</h2>
                        <p className="mt-1 text-c2 text-[var(--text-muted)]">
                          Enter the verification code below to finish creating your account.
                        </p>
                      </div>
                    </div>

                    <div className="grid grid-cols-1 gap-4">
                      <div>
                        <label className={labelClass}>Verification code <span className="text-red-500">*</span></label>
                        <input
                          type="text"
                          inputMode="numeric"
                          autoComplete="one-time-code"
                          value={verificationCode}
                          onChange={(event) => setVerificationCode(event.target.value)}
                          placeholder="Enter the 6-digit code"
                          className={inputClass}
                          required
                        />
                      </div>
                    </div>
                  </section>

                  <section className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-glass)] p-4 md:p-5">
                    <div className="flex flex-col gap-4">
                      <div className="mx-auto grid w-full max-w-sm gap-3 sm:grid-cols-2">
                        <Button
                          type="submit"
                          variant="primary"
                          disabled={isVerifying}
                          className="w-full rounded-2xl bg-[var(--accent)] py-3 text-white shadow-[0_18px_45px_rgba(30,166,114,0.25)] hover:bg-[var(--accent-hover)] hover:shadow-[0_18px_55px_rgba(30,166,114,0.35)]"
                        >
                          {isVerifying ? "Verifying..." : "Verify code"}
                        </Button>
                        <Button
                          type="button"
                          variant="secondary"
                          disabled={isResending}
                          onClick={handleResendCode}
                          className="w-full rounded-2xl border border-[var(--border-strong)] bg-[var(--bg-primary)] py-3 text-[var(--text-primary)] whitespace-nowrap shadow-[inset_0_0_0_1px_rgba(255,255,255,0.02)] hover:border-[var(--accent)] hover:text-[var(--accent)]"
                        >
                          <RefreshCw className="mr-2 h-4 w-4" />
                          {isResending ? "Resending..." : "Resend code"}
                        </Button>
                      </div>

                      <div className="text-center text-b2 text-[var(--text-primary)]">
                        <p>
                          Wrong email?{" "}
                          <button
                            type="button"
                          onClick={() => {
                            setVerificationStep(false);
                            setVerificationCode("");
                            setVerificationUrl("");
                            setSuccessMessage("");
                          }}
                          className="text-[var(--accent)] hover:text-[var(--accent-hover)] hover:underline"
                        >
                            Go back and edit details
                          </button>
                        </p>
                      </div>
                    </div>
                  </section>
                </form>
              )}
            </div>
          </Motion.div>
        </div>
      </div>
    </NexeraSurface>
  );
}
