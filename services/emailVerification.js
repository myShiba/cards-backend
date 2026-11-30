const crypto = require('crypto');
const nodemailer = require('nodemailer');

const CODE_TTL_MS = 10 * 60 * 1000;
const MAX_CODE_ATTEMPTS = 5;

function isConfigured() {
  return Boolean(
    process.env.SMTP_HOST &&
    process.env.EMAIL_FROM &&
    Boolean(process.env.SMTP_USER) === Boolean(process.env.SMTP_PASS)
  );
}

function createCode() {
  return String(crypto.randomInt(0, 1000000)).padStart(6, '0');
}

function hashCode(code) {
  return crypto
    .createHmac('sha256', process.env.JWT_SECRET)
    .update(code)
    .digest('hex');
}

function createTransporter() {
  return nodemailer.createTransport({
    host: process.env.SMTP_HOST,
    port: Number(process.env.SMTP_PORT || 587),
    secure: process.env.SMTP_SECURE === 'true',
    auth: process.env.SMTP_USER
      ? { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS }
      : undefined
  });
}

async function sendVerificationEmail(email, code) {
  await createTransporter().sendMail({
    from: process.env.EMAIL_FROM,
    to: email,
    subject: 'Verify your MyShiba account',
    text: `Your MyShiba verification code is ${code}. It expires in 10 minutes.`
  });
}

async function sendPasswordResetEmail(email, code) {
  await createTransporter().sendMail({
    from: process.env.EMAIL_FROM,
    to: email,
    subject: 'Reset your MyShiba password',
    text: `Your MyShiba password reset code is ${code}. It expires in 10 minutes.`
  });
}

module.exports = {
  CODE_TTL_MS,
  MAX_CODE_ATTEMPTS,
  createCode,
  hashCode,
  isConfigured,
  sendVerificationEmail,
  sendPasswordResetEmail
};
