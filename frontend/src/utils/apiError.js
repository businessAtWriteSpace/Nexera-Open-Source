export function getApiErrorMessage(error, fallback = "Request failed.") {
  const data = error?.response?.data;

  if (!data) {
    return error?.message || fallback;
  }

  if (typeof data === "string") {
    return data;
  }

  const detailMessages = Array.isArray(data.details)
    ? data.details
        .map((detail) => detail?.msg || detail?.message)
        .filter(Boolean)
    : [];

  if (detailMessages.length) {
    return detailMessages.join(" ");
  }

  const errorMessages = Array.isArray(data.errors)
    ? data.errors
        .map((detail) => detail?.msg || detail?.message || detail)
        .filter(Boolean)
    : [];

  if (errorMessages.length) {
    return errorMessages.join(" ");
  }

  return data.error || data.message || fallback;
}
