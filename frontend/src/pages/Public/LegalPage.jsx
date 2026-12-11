import { Link } from "react-router-dom";
import { ArrowLeft } from "lucide-react";
import NexeraSurface from "../../components/NexeraSurface";
import DataDeletionInstructions from "../../components/legal/DataDeletionInstructions";
import { PrivacyPolicyContent } from "../../components/legal/PrivacyPolicyModal";
import { TermsAndConditionsContent } from "../../components/legal/TermsAndConditionsModal";

const LEGAL_DOCUMENTS = {
  privacy: {
    eyebrow: "Legal",
    title: "Privacy Policy",
    summary: "How Nexera collects, uses, shares, and protects account and authentication data.",
    content: <PrivacyPolicyContent />,
  },
  terms: {
    eyebrow: "Terms of Service",
    title: "Terms and Conditions",
    summary: "The service terms that apply when creating and using a Nexera account.",
    content: <TermsAndConditionsContent />,
  },
  dataDeletion: {
    eyebrow: "User Data",
    title: "Data Deletion Instructions",
    summary: "How Nexera users can request deletion of account and authentication data.",
    content: <DataDeletionInstructions />,
  },
};

export default function LegalPage({ type }) {
  const document = LEGAL_DOCUMENTS[type] || LEGAL_DOCUMENTS.privacy;

  return (
    <NexeraSurface forceGrid>
      <main className="mx-auto flex min-h-screen w-full max-w-5xl flex-col px-4 py-6 sm:px-6 lg:px-8">
        <div className="mb-6 flex items-center justify-between gap-4">
          <Link
            to="/"
            className="inline-flex items-center justify-center gap-2 rounded-2xl border border-[var(--border-strong)] bg-[var(--bg-glass)] px-5 py-2.5 text-sm font-medium text-[var(--text-primary)] backdrop-blur transition hover:border-[var(--accent)] hover:text-[var(--accent)]"
          >
            <ArrowLeft className="h-4 w-4" />
            Website
          </Link>
          <Link
            to="/login"
            className="inline-flex items-center justify-center rounded-2xl bg-[var(--accent)] px-5 py-2.5 text-sm font-semibold text-white transition hover:bg-[var(--accent-hover)]"
          >
            Login
          </Link>
        </div>

        <article className="mb-8 overflow-hidden rounded-[2rem] border border-[var(--border-subtle)] bg-[var(--bg-glass)] shadow-[var(--shadow-md)] backdrop-blur">
          <header className="border-b border-[var(--border-subtle)] bg-[var(--bg-primary)] px-5 py-6 sm:px-8">
            <p className="text-xs font-semibold uppercase tracking-[0.2em] text-[var(--accent)]">{document.eyebrow}</p>
            <h1 className="mt-3 text-2xl font-semibold text-[var(--text-primary)] sm:text-3xl">{document.title}</h1>
            <p className="mt-3 max-w-3xl text-sm leading-6 text-[var(--text-secondary)] sm:text-base">
              {document.summary}
            </p>
          </header>
          <div className="px-5 py-6 text-sm leading-7 text-[var(--text-secondary)] sm:px-8 sm:py-8">
            {document.content}
          </div>
        </article>
      </main>
    </NexeraSurface>
  );
}
