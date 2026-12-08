import nodemailer from 'nodemailer';

const ADMIN_EMAIL = (process.env.ADMIN_EMAIL || 'exucoder@gmail.com').toLowerCase().trim();

export function getAdminEmail() {
  return ADMIN_EMAIL;
}

export function mailConfigured() {
  return Boolean(process.env.GMAIL_USER && process.env.GMAIL_APP_PASSWORD);
}

export function createTransport() {
  const user = process.env.GMAIL_USER;
  const pass = process.env.GMAIL_APP_PASSWORD;
  if (!user || !pass) {
    throw new Error('MAIL_NOT_CONFIGURED: set GMAIL_USER and GMAIL_APP_PASSWORD in .env');
  }
  return nodemailer.createTransport({
    service: 'gmail',
    auth: { user, pass }
  });
}

export async function sendAdminOtp({ to, code, expiresMinutes = 10 }) {
  const transporter = createTransport();
  const from = process.env.MAIL_FROM || process.env.GMAIL_USER;
  const subject = 'Your Seuxhub admin login code';
  const text = `Your Seuxhub admin login code is: ${code}\n\nThis code expires in ${expiresMinutes} minutes.\nIf you did not request this, you can ignore this email.`;
  const html = `
    <div style="font-family:Arial,sans-serif;line-height:1.6;color:#222;max-width:520px">
      <h2 style="margin:0 0 12px">Seuxhub admin login</h2>
      <p>Use this code to sign in to the admin panel:</p>
      <p style="font-size:32px;font-weight:700;letter-spacing:6px;margin:16px 0;color:#111">${code}</p>
      <p style="color:#555">This code expires in ${expiresMinutes} minutes.</p>
      <p style="color:#777;font-size:12px">If you did not request this, you can ignore this email.</p>
    </div>
  `;
  await transporter.sendMail({ from, to, subject, text, html });
}
