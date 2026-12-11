const HOSTED_AUTH_PARAMS = [
  { key: "auth_mode", aliases: ["authMode"] },
  { key: "state", aliases: [] },
  { key: "nonce", aliases: [] },
  { key: "code_challenge", aliases: ["codeChallenge"] },
  { key: "code_challenge_method", aliases: ["codeChallengeMethod"] },
  { key: "redirect_uri", aliases: ["redirectUri"] },
  { key: "client_id", aliases: ["clientId"] },
  { key: "public_role_id", aliases: ["publicRoleId", "role_id", "roleId", "roleCode"] },
  { key: "scope", aliases: [] },
  { key: "response_type", aliases: ["responseType"] },
];

function readFirstParam(searchParams, key, aliases = []) {
  for (const candidate of [key, ...aliases]) {
    const value = searchParams.get(candidate);
    if (value) {
      return value;
    }
  }

  return null;
}

export function readHostedAuthParams(searchParams) {
  return Object.fromEntries(
    HOSTED_AUTH_PARAMS
      .map(({ key, aliases }) => [key, readFirstParam(searchParams, key, aliases)])
      .filter(([, value]) => Boolean(value))
  );
}

export function hostedAuthParamsToPayload(params = {}) {
  return {
    ...params,
    authMode: params.auth_mode || undefined,
    codeChallenge: params.code_challenge || undefined,
    codeChallengeMethod: params.code_challenge_method || undefined,
    redirectUri: params.redirect_uri || undefined,
    clientId: params.client_id || undefined,
    publicRoleId: params.public_role_id || undefined,
    roleId: params.role_id || undefined,
    responseType: params.response_type || undefined,
  };
}

export function appendHostedAuthParams(url, params = {}) {
  const target = new URL(url, window.location.origin);

  Object.entries(params).forEach(([key, value]) => {
    if (value) {
      target.searchParams.set(key, value);
    }
  });

  return `${target.pathname}${target.search}${target.hash}`;
}
