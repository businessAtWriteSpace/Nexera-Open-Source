const path = require("path");
require("dotenv").config({
  path: path.resolve(__dirname, ".env"),
});
const nodemailer = require("nodemailer");

const host = process.env.EMAIL_HOST || process.env.SMTP_HOST;
const user = process.env.EMAIL_USER || process.env.SMTP_USER;
const pass = process.env.EMAIL_PASS || process.env.SMTP_PASSWORD || process.env.SMTP_PASS;
const port = Number(process.env.EMAIL_PORT || process.env.SMTP_PORT || 587);
const encryption = String(process.env.EMAIL_ENCRYPTION || process.env.SMTP_ENCRYPTION || "").toLowerCase();

const transporter = nodemailer.createTransport({
  host: host || "127.0.0.1",
  port,
  secure: encryption === "ssl" || port === 465,
  requireTLS: encryption === "starttls" && port !== 465,
  ignoreTLS: encryption === "none",
  ...(user && pass ? { auth: { user, pass } } : {}),
});

module.exports = transporter;
