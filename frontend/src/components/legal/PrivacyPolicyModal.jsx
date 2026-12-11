import LegalDocumentModal from "./LegalDocumentModal";

export function PrivacyPolicyContent() {
  return (
    <div className="space-y-5">
      <p>
        Nexera collects the information needed to create accounts, verify identity, run authentication, send
        transactional emails, manage sessions, and support the developer console.
      </p>
      <p>
        We use account details, login activity, and application configuration to operate the service, prevent abuse,
        troubleshoot issues, and keep the platform secure. We do not use email credentials to read mailbox contents.
      </p>
      <p>
        Email credentials supplied to Nexera are used only to send transactional messages such as verification codes,
        password reset messages, and related auth notifications. We do not build inbox access, mailbox reading, or
        personal email inspection into the product.
      </p>
      <p>
        We may store usage events, audit logs, and billing records to support service operation, metering, invoicing,
        fraud prevention, and retention policies. Those records can include tenant, application, role, and session
        identifiers.
      </p>
      <p>
        We do not sell personal data. We may share data with service providers that help us operate Nexera, such as
        email delivery, hosting, database, and payment partners, subject to access controls and contractual limits.
      </p>
      <p>
        Developers are responsible for the data they collect in their own applications. When they use Nexera social
        login, password login, OTP login, or email sending, Nexera processes the data needed to run those flows and
        keep the system secure.
      </p>
      <p>
        If you have questions about privacy, data deletion, or security, contact the Nexera team through the support
        channels provided in the product.
      </p>
      <div className="border-t border-[var(--border-subtle)] pt-5 text-sm text-[var(--text-muted)]">
        <p className="font-medium text-[var(--text-primary)]">Support details</p>
        <p>Use the contact details provided by the operator of this Nexera instance.</p>
      </div>
    </div>
  );
}

export default function PrivacyPolicyModal({ open, onClose }) {
  return (
    <LegalDocumentModal open={open} title="Privacy Policy" onClose={onClose}>
      <PrivacyPolicyContent />
    </LegalDocumentModal>
  );
}
