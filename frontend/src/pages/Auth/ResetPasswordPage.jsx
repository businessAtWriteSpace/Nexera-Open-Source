import { useEffect, useMemo, useState } from "react";
import { Link, useLocation } from "react-router-dom";
import { motion as Motion } from "framer-motion";
import { ArrowLeft, Eye, EyeOff, Lock, Sparkles } from "lucide-react";
import NexeraSurface from "../../components/NexeraSurface";
import Button from "../../components/ui/Button";
import authService from "../../services/authService";
import { getApiErrorMessage } from "../../utils/apiError";

export default function ResetPasswordPage() {
  const location = useLocation();
  const [passwords, setPasswords] = useState({ password: "", confirmPassword: "" });
  const [error, setError] = useState("");
  const [successMessage, setSuccessMessage] = useState("");
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [showPassword, setShowPassword] = useState(false);
  const [showConfirmPassword, setShowConfirmPassword] = useState(false);

  const query = useMemo(() => new URLSearchParams(location.search), [location.search]);
  const token = query.get("token") || "";
  const email = query.get("email") || "";

  const inputClass =
    "w-full rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-glass)] px-4 py-3 text-[var(--text-primary)] placeholder-[var(--text-muted)] focus:outline-none focus:ring-2 focus:ring-[var(--accent)]/45 focus:border-[var(--accent)]/45 transition";
  const labelClass = "mb-1.5 block text-sm font-medium text-[var(--text-primary)]";
  const cardClass =
    "auth-card overflow-hidden rounded-[2rem] border border-[var(--border-subtle)] bg-[var(--bg-glass)] shadow-[var(--shadow-md)] backdrop-blur";
  const sectionClass =
    "auth-section rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-glass-strong)] p-4 md:p-5";

  useEffect(() => {
    if (!token) {
      setError("This reset link is missing a token. Please request a new one.");
    }
  }, [token]);

  async function handleSubmit(event) {
    event.preventDefault();
    setError("");
    setSuccessMessage("");

    if (!token) {
      setError("This reset link is missing a token. Please request a new one.");
      return;
    }

    if (!passwords.password || !passwords.confirmPassword) {
      setError("Please enter and confirm your new password.");
      return;
    }

    if (passwords.password !== passwords.confirmPassword) {
      setError("Passwords do not match.");
      return;
    }

    setIsSubmitting(true);

    try {
      await authService.resetPassword({
        token,
        password: passwords.password,
        confirmPassword: passwords.confirmPassword,
      });
      setSuccessMessage("Your password has been reset successfully. You can now log in again.");
      setPasswords({ password: "", confirmPassword: "" });
    } catch (requestError) {
      setError(getApiErrorMessage(requestError, "Unable to reset your password right now."));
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
              to="/login"
              className="inline-flex items-center justify-center gap-2 rounded-2xl border border-[var(--border-strong)] bg-[var(--bg-glass)] px-5 py-2.5 text-b2 font-medium text-[var(--text-primary)] backdrop-blur transition hover:border-[var(--accent)] hover:text-[var(--accent)]"
            >
              <ArrowLeft className="h-4 w-4" />
              Login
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
                Secure reset
              </div>
              <h1 className="mt-4 text-2xl font-semibold text-[var(--text-primary)] md:text-3xl">
                Set a new password
              </h1>
              <p className="mt-2 text-b2 text-[var(--text-secondary)]">
                {email ? (
                  <>
                    Resetting the password for <span className="text-[var(--text-primary)]">{email}</span>.
                  </>
                ) : (
                  "Choose a new password for your account."
                )}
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
                  <div className="mb-4 flex items-center gap-3">
                    <div className="flex h-11 w-11 items-center justify-center rounded-2xl border border-[var(--border-accent)] bg-[rgba(30,166,114,0.08)] text-[var(--accent)]">
                      <Lock className="h-5 w-5" />
                    </div>
                    <div>
                      <h2 className="text-base font-semibold text-[var(--text-primary)] md:text-lg">New password</h2>
                      <p className="mt-1 text-c2 text-[var(--text-muted)]">
                        Use a strong password with upper, lower, and a number.
                      </p>
                    </div>
                  </div>

                  <div className="grid grid-cols-1 gap-4">
                    <div>
                      <label className={labelClass}>
                        New password <span className="text-red-500">*</span>
                      </label>
                      <div className="relative">
                        <input
                          type={showPassword ? "text" : "password"}
                          name="password"
                          value={passwords.password}
                          onChange={(event) =>
                            setPasswords((current) => ({ ...current, password: event.target.value }))
                          }
                          placeholder="Enter a new password"
                          className={`${inputClass} pr-12`}
                          required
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
                          type={showConfirmPassword ? "text" : "password"}
                          name="confirmPassword"
                          value={passwords.confirmPassword}
                          onChange={(event) =>
                            setPasswords((current) => ({ ...current, confirmPassword: event.target.value }))
                          }
                          placeholder="Confirm the new password"
                          className={`${inputClass} pr-12`}
                          required
                        />
                        <button
                          type="button"
                          onClick={() => setShowConfirmPassword((value) => !value)}
                          className="absolute inset-y-0 right-0 flex items-center px-4 text-[var(--text-muted)]"
                          tabIndex={-1}
                        >
                          {showConfirmPassword ? <EyeOff size={20} /> : <Eye size={20} />}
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
                        {isSubmitting ? "Resetting..." : "Reset password"}
                      </Button>
                      <p className="mt-2 text-center text-c2 text-[var(--text-muted)]">
                        After saving, you can log back in with the new password.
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
