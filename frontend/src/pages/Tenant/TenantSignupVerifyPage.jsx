import { Link } from "react-router-dom";
import { motion as Motion } from "framer-motion";
import { ArrowLeft, ShieldCheck } from "lucide-react";
import NexeraSurface from "../../components/NexeraSurface";

export default function TenantSignupVerifyPage() {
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
            className="auth-card overflow-hidden rounded-[2rem] border border-[var(--border-subtle)] bg-[var(--bg-glass)] shadow-[var(--shadow-md)] backdrop-blur"
            initial={{ opacity: 0, y: 18 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.3, ease: [0.22, 1, 0.36, 1] }}
          >
            <div className="border-b border-[var(--border-subtle)] bg-[var(--bg-primary)] px-5 py-6 text-center md:px-8 md:py-7">
              <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl border border-[var(--border-accent)] bg-[rgba(30,166,114,0.08)] text-[var(--accent)]">
                <ShieldCheck className="h-6 w-6" />
              </div>
              <h1 className="mt-4 text-2xl font-semibold text-[var(--text-primary)] md:text-3xl">
                Verification happens in the application
              </h1>
              <p className="mx-auto mt-3 max-w-xl text-b2 text-[var(--text-secondary)]">
                Nexera no longer accepts signup OTP codes on this hosted page. Enter the code in the application where the account was created.
              </p>
            </div>
          </Motion.div>
        </div>
      </div>
    </NexeraSurface>
  );
}
