import { useEffect, useRef, useState } from "react";
import { Link, Navigate, useLocation } from "react-router-dom";
import { motion as Motion } from "framer-motion";
import { ArrowLeft, RefreshCw, ShieldCheck, Sparkles } from "lucide-react";
import { useAuth } from "../../context/AuthContext";
import NexeraSurface from "../../components/NexeraSurface";
import Button from "../../components/ui/Button";
import authService from "../../services/authService";
import { getApiErrorMessage } from "../../utils/apiError";

export default function SignupVerifyPage() {
  const location = useLocation();
  const { user, isAuthenticated, loading, verifySignupEmail } = useAuth();
  const verifyInFlightRef = useRef(false);
  const [email, setEmail] = useState("");
  const [verificationCode, setVerificationCode] = useState("");
  const [submitError, setSubmitError] = useState("");
  const [successMessage, setSuccessMessage] = useState("");
  const [isVerifying, setIsVerifying] = useState(false);
  const [isResending, setIsResending] = useState(false);

  const inputClass =
    "w-full rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-glass)] px-4 py-3 text-[var(--text-primary)] placeholder-[var(--text-muted)] focus:outline-none focus:ring-2 focus:ring-[var(--accent)]/45 focus:border-[var(--accent)]/45 transition";
  const labelClass = "mb-1.5 block text-sm font-medium text-[var(--text-primary)]";
  const cardClass =
    "auth-card overflow-hidden rounded-[2rem] border border-[var(--border-subtle)] bg-[var(--bg-glass)] shadow-[var(--shadow-md)] backdrop-blur";
  const sectionClass =
    "auth-section rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-glass-strong)] p-4 md:p-5";

  useEffect(() => {
    const params = new URLSearchParams(location.search);
    const queryEmail = params.get("email");

    if (queryEmail) {
      setEmail(queryEmail.trim().toLowerCase());
    }
  }, [location.search]);

  if (!loading && isAuthenticated && user) {
    return <Navigate to={user.role === "admin" ? "/admin" : "/developer"} replace />;
  }

  async function handleVerify(event) {
    event.preventDefault();
    if (verifyInFlightRef.current) {
      return;
    }

    setSubmitError("");
    setSuccessMessage("");

    if (!email) {
      setSubmitError("Please open the verification link from your email or return to signup.");
      return;
    }

    if (!verificationCode) {
      setSubmitError("Please enter the verification code sent to your email.");
      return;
    }

    setIsVerifying(true);
    verifyInFlightRef.current = true;

    try {
      await verifySignupEmail({
        email: email.trim().toLowerCase(),
        code: verificationCode.trim(),
      });
    } catch (error) {
      setSubmitError(getApiErrorMessage(error, "Unable to verify your email right now."));
      verifyInFlightRef.current = false;
      setIsVerifying(false);
      return;
    } finally {
      if (!verifyInFlightRef.current) {
        setIsVerifying(false);
      }
    }
  }

  async function handleResendCode() {
    setSubmitError("");
    setSuccessMessage("");

    if (!email) {
      setSubmitError("Please open the verification link from your email or start signup again.");
      return;
    }

    setIsResending(true);

    try {
      await authService.resendVerificationEmail({ email: email.trim().toLowerCase() });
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
              to="/signup"
              className="inline-flex items-center justify-center gap-2 rounded-2xl border border-[var(--border-strong)] bg-[var(--bg-glass)] px-5 py-2.5 text-b2 font-medium text-[var(--text-primary)] backdrop-blur transition hover:border-[var(--accent)] hover:text-[var(--accent)]"
            >
              <ArrowLeft className="h-4 w-4" />
              Back to signup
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
                Verify signup
              </div>
              <h1 className="mt-4 text-2xl font-semibold text-[var(--text-primary)] md:text-3xl">
                Enter the code from your email
              </h1>
              <p className="mt-2 text-b2 text-[var(--text-secondary)]">
                We sent a verification code to <span className="text-[var(--text-primary)]">{email || "your email"}</span>.
              </p>
              <div className="mx-auto mt-5 max-w-xl rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-glass)] px-4 py-3 text-left">
                <span className="block text-xs font-semibold uppercase tracking-[0.18em] text-[var(--text-muted)]">
                  Developer email
                </span>
                <span className="mt-1 block break-all text-b1 font-semibold text-[var(--text-primary)]">
                  {email || "Email missing from verification link"}
                </span>
              </div>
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

              <form onSubmit={handleVerify} className="space-y-6" noValidate>
                <section className={sectionClass}>
                  <div className="mb-4 flex items-center gap-3">
                    <div className="flex h-11 w-11 items-center justify-center rounded-2xl border border-[var(--border-accent)] bg-[rgba(30,166,114,0.08)] text-[var(--accent)]">
                      <ShieldCheck className="h-5 w-5" />
                    </div>
                    <div>
                      <h2 className="text-base font-semibold text-[var(--text-primary)] md:text-lg">Verify your email</h2>
                      <p className="mt-1 text-c2 text-[var(--text-muted)]">
                        Enter the one-time code to finish creating your developer account.
                      </p>
                    </div>
                  </div>

                  <div className="grid grid-cols-1 gap-4">
                    <div>
                      <label className={labelClass}>
                        Verification code <span className="text-red-500">*</span>
                      </label>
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
                  <div className="mx-auto grid w-full max-w-sm gap-3 sm:grid-cols-2">
                    <Button
                      type="submit"
                      variant="primary"
                      disabled={isVerifying || !email}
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
                </section>
              </form>
            </div>
          </Motion.div>
        </div>
      </div>
    </NexeraSurface>
  );
}
