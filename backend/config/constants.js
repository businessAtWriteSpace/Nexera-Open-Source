const ROLE_VALUES = ["admin", "developer", "tenant_user"];

const COOKIE_NAMES = {
  access: "nexera-access-token",
  refresh: "nexera-refresh-token",
  csrf: "nexera-csrf-token",
};

const CSRF_HEADER_NAME = "X-CSRF-Token";
const PUBLIC_API_PREFIX = "/public/api/v1";
const PUBLIC_REALTIME_SOCKET_PATH = `${PUBLIC_API_PREFIX}/realtime/socket`;

const ACCOUNT_STATUS = {
  active: "active",
  suspended: "suspended",
  disabled: "disabled",
};

module.exports = {
  ROLE_VALUES,
  COOKIE_NAMES,
  CSRF_HEADER_NAME,
  PUBLIC_API_PREFIX,
  PUBLIC_REALTIME_SOCKET_PATH,
  ACCOUNT_STATUS,
};
