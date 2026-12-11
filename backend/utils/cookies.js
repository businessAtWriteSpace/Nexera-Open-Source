const { COOKIE_NAMES } = require("../config/constants");
const { clearCsrfCookie, setCsrfCookie } = require("./csrf");

const ONE_HOUR_MS = 60 * 60 * 1000;
const SEVEN_DAYS_MS = 7 * 24 * 60 * 60 * 1000;

function buildCookieOptions(maxAge) {
  const isProd = process.env.NODE_ENV === "production";

  return {
    httpOnly: true,
    secure: isProd,
    sameSite: isProd ? "None" : "Lax",
    path: "/",
    maxAge,
  };
}

function setAuthCookies(
  res,
  accessToken,
  refreshToken,
  { accessMaxAge = ONE_HOUR_MS, refreshMaxAge = SEVEN_DAYS_MS } = {}
) {
  res.cookie(COOKIE_NAMES.access, accessToken, buildCookieOptions(accessMaxAge));
  res.cookie(COOKIE_NAMES.refresh, refreshToken, buildCookieOptions(refreshMaxAge));
  setCsrfCookie(res);
}

function clearAuthCookies(res) {
  res.clearCookie(COOKIE_NAMES.access, buildCookieOptions(0));
  res.clearCookie(COOKIE_NAMES.refresh, buildCookieOptions(0));
  clearCsrfCookie(res);
}

module.exports = {
  buildCookieOptions,
  setAuthCookies,
  clearAuthCookies,
  ONE_HOUR_MS,
  SEVEN_DAYS_MS,
};
