import { DocsSectionBody, formatPublicEndpointUrl } from "../components/DocsPanels";
import { API_DOC_ENDPOINT_MAP } from "../endpointDocsData";

function withFullEndpoint(value, endpoint) {
  if (typeof value !== "string") {
    return value;
  }

  return value.replaceAll("{{endpoint}}", endpoint);
}

export default function EndpointSection({ slug }) {
  const content = API_DOC_ENDPOINT_MAP[slug] || API_DOC_ENDPOINT_MAP.signup;
  const fullEndpoint = formatPublicEndpointUrl(
    content.endpoint.method,
    import.meta.env.VITE_ENDPOINT_URL,
    content.endpoint.path
  );

  return (
    <DocsSectionBody
      kicker={content.kicker}
      title={content.title}
      description={content.description}
      meta={content.meta}
      endpoint={content.endpoint}
      highlights={content.highlights}
      details={content.details}
      requestExample={withFullEndpoint(content.requestExample, fullEndpoint)}
      successResponse={content.successResponse}
      failureResponse={content.failureResponse}
      faqs={content.faqs}
    />
  );
}
