import { useEffect, useState } from "react";
import { Link, Navigate, useLocation } from "react-router-dom";
import { motion as Motion } from "framer-motion";
import { ArrowLeft, Eye, EyeOff, Mail, RefreshCw, Sparkles } from "lucide-react";
import { useAuth } from "../../context/AuthContext";
import NexeraSurface from "../../components/NexeraSurface";
import Button from "../../components/ui/Button";
import { getApiErrorMessage } from "../../utils/apiError";

export default function LoginPage() {
  const location = useLocation();
  const { developerLogin, requestLoginOtp, verifyLoginOtp, user, isAuthenticated, loading } = useAuth();
  const [credentials, setCredentials] = useState({ email: "", password: "" });
  const [error, setError] = useState("");
  const [successMessage, setSuccessMessage] = useState("");
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [showPassword, setShowPassword] = useState(false);
  const [loginMode, setLoginMode] = useState("password");
  const [otpStep, setOtpStep] = useState(false);
  const [otpCode, setOtpCode] = useState("");
  const [isOtpRequesting, setIsOtpRequesting] = useState(false);
  const [isOtpVerifying, setIsOtpVerifying] = useState(false);

  const inputClass =
    "w-full rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-glass)] px-4 py-3 text-[var(--text-primary)] placeholder-[var(--text-muted)] focus:outline-none focus:ring-2 focus:ring-[var(--accent)]/45 focus:border-[var(--accent)]/45 transition";
  const labelClass = "mb-1.5 block text-sm font-medium text-[var(--text-primary)]";
  const cardClass =
    "auth-card overflow-hidden rounded-[2rem] border border-[var(--border-subtle)] bg-[var(--bg-glass)] shadow-[var(--shadow-md)] backdrop-blur";
  const sectionClass =
    "auth-section rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-glass-strong)] p-4 md:p-5";

  useEffect(() => {
    const params = new URLSearchParams(location.search);
    const email = params.get("email");
    const mode = params.get("mode");

    if (email) {
      setCredentials((current) => ({ ...current, email }));
    }

    if (mode === "otp") {
      setLoginMode("otp");
    }
  }, [location.search]);

  if (!loading && isAuthenticated && user) {
    if (user.role === "admin") {
      return <Navigate to="/admin" replace />;
    }

    if (user.role === "tenant_user") {
      return <Navigate to="/tenant/login" replace />;
    }

    return <Navigate to={user.billingRecoveryOnly ? "/developer/billing" : "/developer"} replace />;
  }

  function resetOtpState() {
    setOtpStep(false);
    setOtpCode("");
    setSuccessMessage("");
    setError("");
  }

  function handleModeSwitch(nextMode) {
    setLoginMode(nextMode);
    resetOtpState();
  }

  async function handleLogin(event) {
    event.preventDefault();
    setError("");
    setSuccessMessage("");

    if (!credentials.email) {
      setError("Please enter your email address.");
      return;
    }

    if (loginMode === "password") {
      if (!credentials.password) {
        setError("Please enter both email and password.");
        return;
      }

      setIsSubmitting(true);
      try {
        await developerLogin(credentials);
      } catch (requestError) {
        if (requestError.response?.data?.verificationRequired) {
          setError("Please verify your email on the signup page before logging in.");
          return;
        }

        setError(getApiErrorMessage(requestError, "Invalid email or password."));
      } finally {
        setIsSubmitting(false);
      }
      return;
    }

    if (!otpStep) {
      setIsOtpRequesting(true);
      try {
        await requestLoginOtp({ role: "developer", email: credentials.email });
        setOtpStep(true);
        setSuccessMessage("A login code has been sent to your email.");
      } catch (requestError) {
        setError(getApiErrorMessage(requestError, "Unable to send a login code right now."));
      } finally {
        setIsOtpRequesting(false);
      }
      return;
    }

    if (!otpCode) {
      setError("Please enter the login code sent to your email.");
      return;
    }

    setIsOtpVerifying(true);
    try {
      await verifyLoginOtp({
        role: "developer",
        email: credentials.email,
        code: otpCode,
      });
    } catch (requestError) {
      setError(getApiErrorMessage(requestError, "Invalid email or login code."));
    } finally {
      setIsOtpVerifying(false);
    }
  }

  async function handleResendOtp() {
    setError("");
    setSuccessMessage("");

    if (!credentials.email) {
      setError("Please enter your email address.");
      return;
    }

    setIsOtpRequesting(true);
    try {
      await requestLoginOtp({ role: "developer", email: credentials.email });
      setOtpStep(true);
      setSuccessMessage("A fresh login code has been sent.");
    } catch (requestError) {
      setError(getApiErrorMessage(requestError, "Unable to resend the login code right now."));
    } finally {
      setIsOtpRequesting(false);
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
                Developer access
              </div>
              <h1 className="mt-4 text-2xl font-semibold text-[var(--text-primary)] md:text-3xl">Welcome back</h1>
              <p className="mt-2 text-b2 text-[var(--text-secondary)]">
                Login with your password or switch to OTP if you prefer a one-time code.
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

              <form onSubmit={handleLogin} className="space-y-6" noValidate>
                <section className={sectionClass}>
                  <div className="mb-4">
                    <h2 className="text-base font-semibold text-[var(--text-primary)] md:text-lg">Login details</h2>
                    <p className="mt-1 text-c2 text-[var(--text-muted)]">
                      {loginMode === "password"
                        ? "Enter your credentials to continue."
                        : "Enter your email and we will send a login code."}
                    </p>
                  </div>

                  <div className="mx-auto mb-5 flex w-full max-w-sm rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-glass)] p-1">
                    <button
                      type="button"
                      onClick={() => handleModeSwitch("password")}
                      className={`flex-1 rounded-xl px-4 py-2.5 text-sm font-semibold transition ${
                        loginMode === "password"
                          ? "bg-[var(--accent)] text-white shadow-[0_12px_24px_rgba(30,166,114,0.25)]"
                          : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                      }`}
                    >
                      Password
                    </button>
                    <button
                      type="button"
                      onClick={() => handleModeSwitch("otp")}
                      className={`flex-1 rounded-xl px-4 py-2.5 text-sm font-semibold transition ${
                        loginMode === "otp"
                          ? "bg-[var(--accent)] text-white shadow-[0_12px_24px_rgba(30,166,114,0.25)]"
                          : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                      }`}
                    >
                      OTP
                    </button>
                  </div>

                  <div className="grid grid-cols-1 gap-4">
                    <div>
                      <label className={labelClass}>
                        Email <span className="text-red-500">*</span>
                      </label>
                      <input
                        type="email"
                        name="email"
                        value={credentials.email}
                        onChange={(event) =>
                          setCredentials((current) => ({ ...current, email: event.target.value }))
                        }
                        placeholder="Enter your email"
                        className={inputClass}
                        required
                      />
                    </div>

                    {loginMode === "password" ? (
                      <div>
                        <label className={labelClass}>
                          Password <span className="text-red-500">*</span>
                        </label>
                        <div className="relative">
                          <input
                            type={showPassword ? "text" : "password"}
                            name="password"
                            value={credentials.password}
                            onChange={(event) =>
                              setCredentials((current) => ({ ...current, password: event.target.value }))
                            }
                            placeholder="Enter your password"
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
                        <div className="mt-2 text-right">
                          <Link
                            to="/forgot-password"
                            className="text-c2 text-[var(--accent)] hover:text-[var(--accent-hover)] hover:underline"
                          >
                            Forgot password?
                          </Link>
                        </div>
                      </div>
                    ) : otpStep ? (
                      <div>
                        <label className={labelClass}>
                          Login code <span className="text-red-500">*</span>
                        </label>
                        <div className="relative">
                          <input
                            type="text"
                            inputMode="numeric"
                            autoComplete="off"
                            name="otpCode"
                            value={otpCode}
                            onChange={(event) => setOtpCode(event.target.value)}
                            placeholder="Enter the 6-digit code"
                            className={inputClass}
                            required
                          />
                        </div>
                      </div>
                    ) : (
                      <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-glass)] px-4 py-4 text-b2 text-[var(--text-secondary)]">
                        <div className="flex items-start gap-3">
                          <Mail className="mt-0.5 h-5 w-5 text-[var(--accent)]" />
                          <p>
                            We&apos;ll send a one-time login code to this email address and keep everything on the same
                            page.
                          </p>
                        </div>
                      </div>
                    )}
                  </div>
                </section>

                <section className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-glass)] p-4 md:p-5">
                  <div className="flex flex-col gap-4">
                    <div className="text-center text-b2 text-[var(--text-primary)]">
                      <p>
                        Don&apos;t have an account?{" "}
                        <Link
                          to="/signup"
                          className="text-[var(--accent)] hover:text-[var(--accent-hover)] hover:underline"
                        >
                          Sign up here!
                        </Link>
                      </p>
                    </div>

                    <div className="mx-auto w-full max-w-sm">
                      <Button
                        type="submit"
                        variant="primary"
                        disabled={isSubmitting || isOtpRequesting || isOtpVerifying}
                        className="w-full rounded-2xl bg-[var(--accent)] py-3 text-white shadow-[0_18px_45px_rgba(30,166,114,0.25)] hover:bg-[var(--accent-hover)] hover:shadow-[0_18px_55px_rgba(30,166,114,0.35)]"
                      >
                        {loginMode === "password"
                          ? isSubmitting
                            ? "Logging in..."
                            : "Login"
                          : otpStep
                            ? isOtpVerifying
                              ? "Verifying..."
                              : "Verify code"
                            : isOtpRequesting
                              ? "Sending code..."
                              : "Send login code"}
                      </Button>

                      {loginMode === "otp" && otpStep ? (
                        <Button
                          type="button"
                          variant="secondary"
                          disabled={isOtpRequesting}
                          onClick={handleResendOtp}
                          className="mt-3 w-full rounded-2xl border border-[var(--border-strong)] bg-[var(--bg-primary)] py-3 text-[var(--text-primary)] whitespace-nowrap shadow-[inset_0_0_0_1px_rgba(255,255,255,0.02)] hover:border-[var(--accent)] hover:text-[var(--accent)]"
                        >
                          <RefreshCw className="mr-2 h-4 w-4" />
                          {isOtpRequesting ? "Resending..." : "Resend code"}
                        </Button>
                      ) : null}

                      <p className="mt-2 text-center text-c2 text-[var(--text-muted)]">
                        Secure access to your account
                      </p>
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
