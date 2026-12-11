import LegalDocumentModal from "./LegalDocumentModal";

export function TermsAndConditionsContent() {
  return (
    <div className="space-y-5">
      <p>
        By creating a Nexera account, you agree to use the service in accordance with applicable laws, these terms,
        and the product policies presented in the app.
      </p>
      <p>
        You are responsible for the accuracy of the information you provide, the security of your credentials, and
        the activity that occurs under your account.
      </p>
      <p>
        You may use Nexera to build and operate authentication flows for your own applications, provided you do not
        misuse the service, attempt unauthorized access, or interfere with service operation.
      </p>
      <p>
        Nexera may suspend or restrict service where needed to protect the platform, enforce billing rules, stop
        abuse, or comply with legal obligations.
      </p>
      <p>
        You are responsible for ensuring that your own end users receive the privacy notices, terms, and consent
        prompts required by your application and jurisdiction.
      </p>
      <p>
        You agree that transactional email features are for sending auth-related messages only and are not intended
        for mailbox reading or inbox access.
      </p>
      <p>
        Nexera may update these terms as the product evolves. Continued use of the service after an update means you
        accept the updated terms.
      </p>
      <div className="border-t border-[var(--border-subtle)] pt-5 text-sm text-[var(--text-muted)]">
        <p className="font-medium text-[var(--text-primary)]">Support details</p>
        <p>Use the contact details provided by the operator of this Nexera instance.</p>
      </div>
    </div>
  );
}

export default function TermsAndConditionsModal({ open, onClose }) {
  return (
    <LegalDocumentModal open={open} title="Terms and Conditions" onClose={onClose}>
      <TermsAndConditionsContent />
    </LegalDocumentModal>
  );
}
