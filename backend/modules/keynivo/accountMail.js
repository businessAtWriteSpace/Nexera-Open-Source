const verification = {
  subject: "Verify your Keynivo email address",
  title: "Verify your email",
  preview: "Finish setting up your Keynivo account by verifying your email address.",
  instructions: "Enter this six-digit code in Keynivo to finish creating your account.",
  codeLabel: "Verification code",
  ignore: "If you didn’t start creating a Keynivo account, you can ignore this email.",
};

const deletion = {
  subject: "Confirm Keynivo account deletion",
  title: "Confirm account deletion",
  preview: "A one-time code was requested to confirm deletion of your Keynivo account.",
  instructions: "Enter this six-digit code on the Keynivo screen where you requested it, only if you want to permanently delete your account.",
  codeLabel: "Deletion code",
  ignore: "If you didn’t request account deletion, you can ignore this email.",
};

const emailChange = {
  subject: "Verify your new Keynivo email address",
  title: "Verify your new email",
  preview: "Confirm the new email address for your Keynivo account.",
  instructions: "Enter this six-digit code in Keynivo to change your sign-in email to this address.",
  codeLabel: "Verification code",
  ignore: "If you didn’t request this email change, you can ignore this email.",
};

const passwordReset = {
  subject: "Reset your Keynivo password",
  title: "Reset your password",
  preview: "A one-time code was requested to reset your Keynivo password.",
  instructions: "Enter this six-digit code in Keynivo to set a new password for your account.",
  codeLabel: "Password reset code",
  ignore: "If you didn’t request a password reset, you can ignore this email.",
};

function renderCodeEmail({ subject, title, preview, instructions, codeLabel, ignore }, code, lifetimeMinutes) {
  if (typeof code !== "string" || code.length !== 6 || !/^[0-9]{6}$/.test(code)) {
    throw new TypeError("A Keynivo email requires a six-digit code.");
  }
  if (!Number.isSafeInteger(lifetimeMinutes) || lifetimeMinutes <= 0) {
    throw new TypeError("A Keynivo email requires a positive code lifetime in minutes.");
  }

  const expiry = `This code expires in ${lifetimeMinutes} ${lifetimeMinutes === 1 ? "minute" : "minutes"}.`;
  const text = [title, instructions, `${codeLabel}: ${code}`, expiry, `Keep this code private. ${ignore}`, "Keynivo"].join("\n\n");
  // The copy is fixed above. Only the validated digits and lifetime vary by request.
  const html = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="color-scheme" content="light">
  <meta name="supported-color-schemes" content="light">
  <title>${subject}</title>
  <style>
    table, td { mso-table-lspace: 0pt; mso-table-rspace: 0pt; }
    @media only screen and (max-width: 480px) {
      .email-gutter { padding: 24px 12px !important; }
      .email-body { padding: 24px 20px !important; }
    }
  </style>
</head>
<body style="margin:0;padding:0;background-color:#F4F6F8;color:#17191C;font-family:Arial,Helvetica,sans-serif;">
  <div style="display:none;max-height:0;max-width:0;overflow:hidden;opacity:0;font-size:1px;line-height:1px;mso-hide:all;">${preview}</div>
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="#F4F6F8" style="width:100%;background-color:#F4F6F8;">
    <tr><td class="email-gutter" align="center" style="padding:36px 16px;">
      <!--[if mso]><table role="presentation" width="560" cellpadding="0" cellspacing="0" border="0"><tr><td><![endif]-->
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="width:100%;max-width:560px;">
        <tr><td align="center" style="padding:0 0 20px;color:#087451;font-family:'Arial Narrow',Arial,Helvetica,sans-serif;font-size:24px;line-height:30px;font-weight:700;letter-spacing:4px;">KEYNIVO</td></tr>
        <tr><td class="email-body" bgcolor="#FFFFFF" style="padding:32px 28px;background-color:#FFFFFF;border:1px solid #D6DCE2;border-radius:20px;">
          <h1 style="margin:0 0 12px;color:#17191C;font-size:28px;line-height:35px;letter-spacing:-0.5px;">${title}</h1>
          <p style="margin:0 0 24px;color:#4E5864;font-size:16px;line-height:24px;">${instructions}</p>
          <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="width:100%;">
            <tr><td align="center" bgcolor="#0B251C" style="padding:20px 12px;background-color:#0B251C;border-radius:12px;">
              <p style="margin:0 0 8px;color:#BEE5D5;font-size:13px;line-height:18px;font-weight:700;">${codeLabel}</p>
              <p dir="ltr" style="margin:0 0 8px;color:#FFFFFF;font-family:'Courier New',Courier,monospace;font-size:40px;line-height:48px;font-weight:700;letter-spacing:5px;white-space:nowrap;">${code}</p>
              <p style="margin:0;color:#BEE5D5;font-size:13px;line-height:19px;">${expiry}</p>
            </td></tr>
          </table>
          <p style="margin:24px 0 0;padding-top:16px;border-top:1px solid #D6DCE2;color:#4E5864;font-size:14px;line-height:21px;">Keep this code private. ${ignore}</p>
        </td></tr>
      </table>
      <!--[if mso]></td></tr></table><![endif]-->
    </td></tr>
  </table>
</body>
</html>`;

  return { subject, text, html };
}

function createKeynivoAccountMail(env, createMailTransport) {
  const host = (env.KEYNIVO_SMTP_HOST || env.SMTP_HOST || env.EMAIL_HOST || "").trim();
  const port = Number(env.KEYNIVO_SMTP_PORT || env.SMTP_PORT || env.EMAIL_PORT || 587);
  const user = (env.SMTP_USER || env.EMAIL_USER || "").trim();
  const pass = env.SMTP_PASS || env.SMTP_PASSWORD || env.EMAIL_PASS;
  const from = (env.KEYNIVO_AUTH_FROM || user).trim();
  const servername = (env.KEYNIVO_SMTP_SERVER_NAME || "").trim();
  const heloName = (env.KEYNIVO_SMTP_HELO_NAME || "").trim();
  if (!host || !Number.isInteger(port) || port < 1 || port > 65535 || !user || !pass || !from) return null;

  const transporter = createMailTransport({
    host,
    port,
    secure: port === 465,
    requireTLS: port !== 465,
    ...(servername ? { tls: { servername } } : {}),
    ...(heloName ? { name: heloName } : {}),
    auth: { user, pass },
    connectionTimeout: 5000,
    greetingTimeout: 5000,
    socketTimeout: 10000,
  });
  const send = (email, copy, code, lifetimeMinutes) => transporter.sendMail({
    from: { name: "Keynivo", address: from },
    to: email,
    ...renderCodeEmail(copy, code, lifetimeMinutes),
    disableFileAccess: true,
    disableUrlAccess: true,
  });
  return {
    sendVerification: (email, code, lifetimeMinutes) => send(email, verification, code, lifetimeMinutes),
    sendDeletionCode: (email, code, lifetimeMinutes) => send(email, deletion, code, lifetimeMinutes),
    sendEmailChange: (email, code, lifetimeMinutes) => send(email, emailChange, code, lifetimeMinutes),
    sendPasswordReset: (email, code, lifetimeMinutes) => send(email, passwordReset, code, lifetimeMinutes),
  };
}

module.exports = { createKeynivoAccountMail };
