import { Link } from "react-router-dom";

export default function DataDeletionInstructions() {
  return (
    <div className="space-y-5">
      <p>
        Nexera users can request deletion of their Nexera account data through the product or through support if they
        cannot access the account.
      </p>
      <div className="space-y-3">
        <p className="font-medium text-[var(--text-primary)]">If you can sign in</p>
        <ol className="list-decimal space-y-2 pl-5">
          <li>
            Open the <Link to="/login" className="text-[var(--accent)] hover:underline">Nexera login page</Link> and
            sign in with the account you want deleted.
          </li>
          <li>Go to Profile Settings from the developer console.</li>
          <li>Choose the delete account action and follow the confirmation steps shown in the product.</li>
        </ol>
      </div>
      <div className="space-y-3">
        <p className="font-medium text-[var(--text-primary)]">If you cannot sign in</p>
        <p>
          Contact the operator of this Nexera instance to request deletion. Write from the email address connected to
          your account and include the subject “Data deletion request”.
        </p>
      </div>
      <p>
        After verification, Nexera deletes or anonymizes account profile data, social login links, active sessions,
        auth tokens, and related application access records where legally and operationally permitted. Some billing,
        audit, abuse-prevention, or legal records may be retained only for the period required by law or platform
        security needs.
      </p>
      <p>
        If your account belongs to an application or website that uses Nexera for authentication, contact that
        application owner as well. The Nexera operator can assist with platform-held authentication records.
      </p>
      <div className="border-t border-[var(--border-subtle)] pt-5 text-sm text-[var(--text-muted)]">
        <p className="font-medium text-[var(--text-primary)]">Support details</p>
        <p>Use the contact details provided by the operator of this Nexera instance.</p>
      </div>
    </div>
  );
}
