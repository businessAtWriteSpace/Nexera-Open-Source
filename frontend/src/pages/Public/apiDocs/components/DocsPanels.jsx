import { motion as Motion } from "framer-motion";

function normalizeEndpointBase(baseUrl) {
  return (baseUrl || "").replace(/\/+$/, "");
}

function normalizeEndpointPath(path) {
  if (!path) {
    return "";
  }

  return path.startsWith("/") ? path : `/${path}`;
}

export function formatPublicEndpointUrl(method, baseUrl, path) {
  const safeMethod = method ? `${method.toUpperCase()} ` : "";
  const safeBaseUrl = normalizeEndpointBase(baseUrl);
  const safePath = normalizeEndpointPath(path);
  return `${safeMethod}${safeBaseUrl}${safePath}`;
}

export function CodePanel({ title, value }) {
  return (
    <div className="nexera-docs-code-panel min-w-0 max-w-full">
      <p className="min-w-0 break-words text-sm font-semibold text-[var(--text-primary)]">{title}</p>
      <pre className="mt-3 max-w-full overflow-x-auto whitespace-pre-wrap break-words text-[0.82rem] leading-7 text-[var(--text-secondary)]">
        <code className="font-mono">{typeof value === "string" ? value : JSON.stringify(value, null, 2)}</code>
      </pre>
    </div>
  );
}

export function FaqList({ faqs }) {
  if (!faqs?.length) {
    return null;
  }

  return (
    <div className="nexera-docs-card">
      <p className="text-sm font-semibold text-[var(--text-primary)]">FAQs</p>
      <div className="mt-4 space-y-3">
        {faqs.map((faq) => (
          <details
            key={faq.question}
            className="group min-w-0 max-w-full rounded-[1.1rem] border border-[var(--border-subtle)] bg-[var(--bg-primary)]/45 p-4"
          >
            <summary className="min-w-0 cursor-pointer list-none break-words text-sm font-semibold text-[var(--text-primary)]">
              {faq.question}
            </summary>
            <p className="mt-3 min-w-0 break-words text-sm leading-7 text-[var(--text-secondary)]">{faq.answer}</p>
          </details>
        ))}
      </div>
    </div>
  );
}

export function DocsSectionBody({
  kicker,
  title,
  description,
  meta = [],
  endpoint,
  highlights = [],
  details = [],
  requestExample,
  successResponse,
  failureResponse,
  faqs,
}) {
  return (
    <div className="nexera-docs-stack">
      {title ? (
        <div className="nexera-docs-card">
          {kicker ? <p className="section-kicker">{kicker}</p> : null}
          <h1 className="nexera-docs-title">
            {title}
          </h1>
          {description ? <p className="mt-4 min-w-0 max-w-4xl break-words text-sm leading-7 text-[var(--text-secondary)]">{description}</p> : null}
          {meta.length ? (
            <div className="mt-5 grid gap-3 md:grid-cols-3">
              {meta.map((item) => (
                <div key={`${item.label}-${item.value}`} className="min-w-0 rounded-[1.1rem] border border-[var(--border-subtle)] bg-[var(--bg-primary)]/45 p-4">
                  <p className="text-xs font-semibold uppercase tracking-[0.16em] text-[var(--text-muted)]">{item.label}</p>
                  <p className="mt-2 break-words text-sm font-semibold leading-6 text-[var(--text-primary)]">{item.value}</p>
                </div>
              ))}
            </div>
          ) : null}
        </div>
      ) : null}

      <div className="nexera-docs-card">
        <div className="flex items-center justify-between gap-4">
          <div className="min-w-0">
            <p className="text-sm font-semibold text-[var(--text-primary)]">Primary endpoint</p>
            <p className="mt-2 min-w-0 break-words text-sm text-[var(--text-secondary)]">{endpoint.note}</p>
          </div>
        </div>

        <div className="nexera-docs-endpoint-box">
          <div className="min-w-0 text-sm text-[var(--text-secondary)]">
            <span className="block break-all font-mono text-[var(--text-primary)]">
              {formatPublicEndpointUrl(endpoint.method, import.meta.env.VITE_ENDPOINT_URL, endpoint.path)}
            </span>
          </div>
        </div>

        {highlights.length ? (
          <div className="mt-5 space-y-3">
            {highlights.map((point) => (
              <div
                key={point}
                className="nexera-bullet-row rounded-[1.15rem] border border-[var(--border-subtle)] bg-[var(--bg-glass)] p-4"
              >
                <span className="nexera-bullet-dot" />
                <p className="m-0 min-w-0 break-words text-sm leading-7 text-[var(--text-secondary)]">{point}</p>
              </div>
            ))}
          </div>
        ) : null}
      </div>

      {details.length ? (
        <div className="nexera-docs-card">
          <p className="text-sm font-semibold text-[var(--text-primary)]">Edge cases and production notes</p>
          <div className="mt-4 grid gap-3">
            {details.map((point) => (
              <div key={point} className="min-w-0 rounded-[1.1rem] border border-[var(--border-subtle)] bg-[var(--bg-primary)]/45 p-4">
                <p className="min-w-0 break-words text-sm leading-7 text-[var(--text-secondary)]">{point}</p>
              </div>
            ))}
          </div>
        </div>
      ) : null}

      <CodePanel title="Request example" value={requestExample} />
      <CodePanel title="Success response" value={successResponse} />
      <CodePanel title="Failure response" value={failureResponse} />
      <FaqList faqs={faqs} />
    </div>
  );
}

export function DocsHomeHero({ kicker, title, description, summaryCards }) {
  return (
    <Motion.section
      initial={{ opacity: 0, y: 14 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.28, ease: [0.22, 1, 0.36, 1] }}
      className="nexera-docs-home-hero"
    >
      <div className="max-w-3xl">
        <p className="section-kicker">{kicker}</p>
        <h1 className="mt-4 text-[clamp(2.1rem,4vw,3.6rem)] font-semibold leading-[0.95] tracking-[-0.04em] text-[var(--text-primary)]">
          {title}
        </h1>
        <p className="mt-5 max-w-2xl text-base leading-8 text-[var(--text-secondary)]">{description}</p>
      </div>

      <div className="mt-8 grid gap-3 md:grid-cols-3">
        {summaryCards.map((card) => (
          <div
            key={card.label}
            className="hover-lift min-w-0 rounded-[1.25rem] border border-[var(--border-subtle)] bg-[var(--bg-glass)] p-4 sm:p-5"
          >
            <p className="text-xs font-semibold uppercase tracking-[0.2em] text-[var(--text-muted)]">{card.label}</p>
            <p className="mt-3 break-words text-sm font-semibold leading-6 text-[var(--text-primary)]">{card.value}</p>
          </div>
        ))}
      </div>
    </Motion.section>
  );
}
