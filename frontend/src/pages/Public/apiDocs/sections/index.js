import { createElement } from "react";
import ApiDocsHomeSection from "./home";
import { API_DOC_ENDPOINT_SLUGS } from "../endpointDocsData";
import EndpointSection from "./endpointSection";

function createEndpointComponent(slug) {
  return function GeneratedEndpointSection() {
    return createElement(EndpointSection, { slug });
  };
}

const ENDPOINT_SECTION_COMPONENTS = Object.fromEntries(
  API_DOC_ENDPOINT_SLUGS.map((slug) => [slug, createEndpointComponent(slug)])
);

export const SECTION_COMPONENTS = {
  home: ApiDocsHomeSection,
  ...ENDPOINT_SECTION_COMPONENTS,
};
