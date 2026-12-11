import { API_DOC_GROUPS } from "./endpointDocsData";

export const DOC_GROUPS = [
  {
    label: "Getting started",
    items: [
      { slug: "home", to: "/api/home", label: "Home", iconKey: "sparkles", end: true },
    ],
  },
  ...API_DOC_GROUPS,
];

export const DOC_NAV_ITEM_ORDER = DOC_GROUPS.flatMap((group) => group.items.map((item) => item.slug));
