const assert = require("node:assert/strict");
const test = require("node:test");
const nodemailer = require("nodemailer");
const { createKeynivoAccountMail } = require("../modules/keynivo/accountMail");

const env = {
  SMTP_HOST: "mail.example.invalid",
  SMTP_USER: "keynivo@example.invalid",
  SMTP_PASS: "fixture-only",
  KEYNIVO_AUTH_FROM: "accounts@example.invalid",
};

test("an account mail service requires an operator-configured SMTP host", () => {
  const mail = createKeynivoAccountMail({ ...env, SMTP_HOST: "" }, () => {
    assert.fail("A missing hostname must not select an external relay");
  });
  assert.equal(mail, null);
});

test("account codes are delivered as branded HTML with equivalent plain text", async () => {
  const stream = nodemailer.createTransport({ streamTransport: true, buffer: true });
  const messages = [];
  const mail = createKeynivoAccountMail(env, () => ({
    sendMail(message) {
      messages.push(message);
      return stream.sendMail(message);
    },
  }));
  const recipient = "recipient@example.invalid";
  const cases = [
    { send: mail.sendVerification, code: "012345", label: "Verification code", subject: "Verify your Keynivo email address" },
    { send: mail.sendDeletionCode, code: "065432", label: "Deletion code", subject: "Confirm Keynivo account deletion" },
    { send: mail.sendEmailChange, code: "012346", label: "Verification code", subject: "Verify your new Keynivo email address" },
    { send: mail.sendPasswordReset, code: "065433", label: "Password reset code", subject: "Reset your Keynivo password" },
  ];

  for (const { send, code, label, subject } of cases) {
    const delivered = await send(recipient, code, 10);
    const message = messages.at(-1);
    assert.deepEqual(message.from, { name: "Keynivo", address: env.KEYNIVO_AUTH_FROM });
    assert.equal(message.to, recipient);
    assert.equal(message.subject, subject);
    assert.equal(message.disableFileAccess, true);
    assert.equal(message.disableUrlAccess, true);
    assert.ok(message.text.includes(`${label}: ${code}`));
    assert.match(message.html, /<table role="presentation"/);
    assert.match(message.html, />KEYNIVO</);
    assert.ok(message.html.includes(`>${label}<`));
    assert.ok(message.html.includes(`>${code}</p>`));
    assert.ok(!message.html.split("<h1")[0].includes(code), "The code stays out of the preview text");
    for (const body of [message.text, message.html]) {
      assert.match(body, /expires in 10 minutes/);
      assert.match(body, /ignore this email/);
    }
    const mime = delivered.message.toString();
    assert.match(mime, /Content-Type: multipart\/alternative/i);
    assert.match(mime, /Content-Type: text\/plain/i);
    assert.match(mime, /Content-Type: text\/html/i);
  }
  assert.match(messages[1].text, /permanently delete your account/);
  assert.match(messages[1].html, /permanently delete your account/);
});

test("invalid code values are rejected before creating an email", () => {
  const mail = createKeynivoAccountMail(env, () => ({
    sendMail: () => assert.fail("An invalid code must never reach the mail transport"),
  }));
  assert.throws(() => mail.sendVerification("recipient@example.invalid", "<img>", 10), /six-digit code/);
  assert.throws(() => mail.sendDeletionCode("recipient@example.invalid", "012345\n", 10), /six-digit code/);
  assert.throws(() => mail.sendVerification("recipient@example.invalid", "012345", 0), /positive code lifetime/);
});
