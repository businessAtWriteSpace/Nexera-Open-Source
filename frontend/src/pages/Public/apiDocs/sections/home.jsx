import { CodePanel, DocsHomeHero, FaqList } from "../components/DocsPanels";

const HOME_CONTENT = {
  kicker: "API Documentation",
  title: "Every Nexera API endpoint, one route at a time.",
  description:
    "The API docs now use one uniform endpoint layout. Each route has its own page with the full URL, request example, success response, failure response, FAQs, and production edge cases.",
  summaryCards: [
    {
      label: "Docs sections",
      value: "Public auth, central validation, local JWT, hybrid mode, developer integration",
    },
    {
      label: "Endpoint coverage",
      value: "Platform health, version, setup guide, auth, OIDC, and integration routes each get their own page",
    },
    {
      label: "Example base URL",
      value: "https://nexera.example",
    },
  ],
  highlights: [
    "Every endpoint page shows the complete configured URL so developers can copy the route without guessing the base host.",
    "Health, version, and the Nexera setup guide are listed as first-class platform docs entries before auth implementation starts.",
    "Role signup, role login, server validation, OIDC/JWKS, and social login endpoints all use the same documentation layout.",
    "Central validation, local JWT verification, and hybrid mode are separate launch-supported integration modes.",
    "Google, Facebook/Meta, and Apple sign up and sign in complete through Nexera after the customer backend receives the provider callback.",
    "Passkeys and authenticator-app 2FA are public tenant-application features; Nexera dashboard login does not use those routes.",
  ],
  faqs: [
    {
      question: "Why is every endpoint separate?",
      answer: "It avoids hiding request rules behind grouped tables. Developers can link directly to one route and see its exact auth, request, response, and edge cases.",
    },
    {
      question: "Which base URL should I use?",
      answer: "Use the base URL configured for the Nexera instance you operate or integrate with. The examples use a placeholder domain.",
    },
    {
      question: "Are social login endpoints in v1?",
      answer: "Yes. The customer backend owns provider start/callback routes and sends the provider code to Nexera's social complete endpoint.",
    },
  ],
};

export default function ApiDocsHomeSection() {
  return (
    <div className="nexera-docs-stack">
      <DocsHomeHero
        kicker={HOME_CONTENT.kicker}
        title={HOME_CONTENT.title}
        description={HOME_CONTENT.description}
        summaryCards={HOME_CONTENT.summaryCards}
      />
      <CodePanel
        title="Documentation conventions"
        value={`Endpoint display:
METHOD https://nexera.example/public/api/v1/...

Central validation:
- Application backend calls Nexera before authorizing protected work.

Local JWT verification:
- Application backend verifies RS256 signature, issuer, audience, expiry, token type, role, session, subject, and jti.

Hybrid mode:
- Routine requests verify locally.
- Sensitive actions call central validation, introspection, or revocation checks.`}
      />
      <div className="nexera-docs-card">
        <p className="text-sm font-semibold text-[var(--text-primary)]">What changed</p>
        <div className="mt-4 grid gap-3">
          {HOME_CONTENT.highlights.map((point) => (
            <div key={point} className="rounded-[1.1rem] border border-[var(--border-subtle)] bg-[var(--bg-primary)]/45 p-4">
              <p className="text-sm leading-7 text-[var(--text-secondary)]">{point}</p>
            </div>
          ))}
        </div>
      </div>
      <FaqList faqs={HOME_CONTENT.faqs} />
    </div>
  );
}
