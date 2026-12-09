// Transactional email through Resend (https://resend.com), called over plain HTTPS so there is no extra dependency.
// Set RESEND_API_KEY and MAIL_FROM to turn it on. Without them nothing is sent: messages are kept in an in-memory
// outbox (used by tests) and logged to the console locally, and every attempt is recorded in the email_log table.
const { query } = require('./db');

const TEST = process.env.NODE_ENV === 'test';
const outbox = [];

const configured = () => !!(process.env.RESEND_API_KEY && process.env.MAIL_FROM);

// Links in emails. APP_URL wins; Vercel sets VERCEL_PROJECT_PRODUCTION_URL for us. The request host is only trusted locally.
function baseUrl(req) {
  if (process.env.APP_URL) return process.env.APP_URL.replace(/\/+$/, '');
  if (process.env.VERCEL_PROJECT_PRODUCTION_URL) return `https://${process.env.VERCEL_PROJECT_PRODUCTION_URL}`;
  if (process.env.VERCEL_URL) return `https://${process.env.VERCEL_URL}`;
  // Outside production the request's own address is fine. In production, links in emails (password resets,
  // invites) must not be built from the Host header, which a caller controls: a forged Host would send a
  // victim's reset link to an attacker's site. Self-hosted production servers must set APP_URL.
  const prod = process.env.NODE_ENV === 'production' || !!process.env.VERCEL;
  if (prod) throw new Error('APP_URL is not set. Set APP_URL to the site address (for example https://sandbox.example.org) so email links point to it.');
  return req ? `${req.protocol}://${req.get('host')}` : 'http://localhost:3000';
}

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// One simple, email-client-safe layout for every message.
function layout({ heading, paras, button }) {
  const p = paras.map((t) => `<p style="margin:0 0 14px;font-size:15px;line-height:1.55;color:#2a3340">${esc(t)}</p>`).join('');
  const b = button ? `<p style="margin:22px 0"><a href="${esc(button.url)}" style="display:inline-block;background:#f4cf82;color:#10141b;font-weight:700;text-decoration:none;padding:12px 20px;border-radius:10px">${esc(button.label)}</a></p>
    <p style="margin:0 0 14px;font-size:12px;color:#5d6676">Or open this link: <a href="${esc(button.url)}" style="color:#5d6676">${esc(button.url)}</a></p>` : '';
  return `<!doctype html><html><body style="margin:0;background:#f5f2ea;font-family:Arial,Helvetica,sans-serif">
  <div style="max-width:560px;margin:0 auto;padding:28px 20px">
    <div style="font-size:20px;font-weight:800;color:#10141b;margin-bottom:18px">Sand<span style="color:#b07a1e">Box</span></div>
    <div style="background:#fff;border:1px solid #ddd5c5;border-radius:14px;padding:26px 24px">
      <h1 style="margin:0 0 16px;font-size:21px;color:#10141b">${esc(heading)}</h1>${p}${b}
    </div>
    <p style="font-size:12px;color:#8a92a0;margin-top:16px">You get this email because of your SandBox application or account.</p>
  </div></body></html>`;
}
function textOf({ heading, paras, button }) {
  return [heading, '', ...paras.flatMap((t) => [t, '']), button ? `${button.label}: ${button.url}` : ''].join('\n').trim() + '\n';
}

async function record(to, template, status, error) {
  try { await query('INSERT INTO email_log (to_addr, template, status, error) VALUES ($1,$2,$3,$4)', [to, template, status, error || '']); }
  catch { /* logging must never break the request */ }
}

async function send(to, template, content) {
  const subject = content.subject;
  const msg = { to, template, subject, text: textOf(content), html: layout(content) };
  if (!configured()) {
    outbox.push(msg);
    if (outbox.length > 200) outbox.shift();
    if (!TEST && !process.env.VERCEL) console.log(`\n[mail not configured] to ${to}: ${subject}\n${msg.text}`);
    await record(to, template, 'skipped', 'RESEND_API_KEY or MAIL_FROM not set');
    return { sent: false, reason: 'not_configured' };
  }
  try {
    const res = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { Authorization: `Bearer ${process.env.RESEND_API_KEY}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ from: process.env.MAIL_FROM, to: [to], subject, html: msg.html, text: msg.text, ...(process.env.MAIL_REPLY_TO ? { reply_to: process.env.MAIL_REPLY_TO } : {}) }),
      signal: AbortSignal.timeout(5000),
    });
    if (!res.ok) {
      const err = (await res.text().catch(() => '')).slice(0, 300) || `HTTP ${res.status}`;
      console.error('Email failed:', template, err);
      await record(to, template, 'failed', err);
      return { sent: false, reason: 'failed' };
    }
    await record(to, template, 'sent');
    return { sent: true };
  } catch (e) {
    console.error('Email failed:', template, e.message);
    await record(to, template, 'failed', e.message);
    return { sent: false, reason: 'failed' };
  }
}

// ---------- templates ----------
const templates = {
  applicationReceived: ({ firstName, ref, portalUrl }) => ({
    subject: `We got your SandBox application (${ref})`,
    heading: `Thanks for applying, ${firstName}!`,
    paras: [
      `Your application is in. Your reference number is ${ref}. Keep it: you need it to set up your portal account if you didn't make a password when you applied.`,
      'The SandBox team reviews every application. We will email you when your status changes, and you can follow it any time in the student portal.',
    ],
    button: { label: 'Open the student portal', url: portalUrl },
  }),
  statusChanged: ({ firstName, ref, status, pathName, portalUrl }) => {
    const copy = {
      shortlisted: { subject: 'You made the SandBox shortlist', heading: `Good news, ${firstName}: you're shortlisted`, paras: [`Your application ${ref} moved to the shortlist. The team may reach out for a short chat before final decisions.`] },
      accepted: { subject: 'Welcome to SandBox!', heading: `You're in, ${firstName}!`, paras: [`Your application ${ref} was accepted.`, pathName ? `You've been placed in the ${pathName} path. Your modules and workspace are ready in the portal.` : 'The team will assign your path soon. Your workspace opens in the portal as soon as it is set.'] },
      rejected: { subject: 'An update on your SandBox application', heading: `Thank you for applying, ${firstName}`, paras: [`We weren't able to offer you a spot this time for application ${ref}.`, 'Intakes open again in future terms, and we would love to see you apply again.'] },
      pending: { subject: 'Your SandBox application is back in review', heading: `Hi ${firstName}`, paras: [`Your application ${ref} is back in the review queue. We'll email you when it moves.`] },
    }[status];
    return { ...copy, button: { label: 'See it in the portal', url: portalUrl } };
  },
  passwordReset: ({ url, admin }) => ({
    subject: admin ? 'Reset your SandBox admin password' : 'Reset your SandBox portal password',
    heading: 'Reset your password',
    paras: ['Someone asked to reset the password for this email. If it was you, use the button below. The link works once and expires in 30 minutes.', "If you didn't ask for this, you can ignore this email."],
    button: { label: 'Choose a new password', url },
  }),
  noAccountYet: ({ firstName, refs, url }) => ({
    subject: 'Set up your SandBox portal account',
    heading: `Hi ${firstName}, you don't have a password yet`,
    paras: [`You applied without making a portal password. Use "Set up my account" in the portal with your email and reference number: ${refs.join(', ')}.`],
    button: { label: 'Set up my account', url },
  }),
  adminInvite: ({ role, inviter, url }) => ({
    subject: "You've been added to the SandBox admin team",
    heading: 'Welcome to the SandBox team',
    paras: [`${inviter} added you to SandBox as ${role === 'mentor' ? 'a mentor' : 'an ' + role}. Choose a password to sign in. The link expires in 7 days.`],
    button: { label: 'Set my password', url },
  }),
};

function sendTemplate(to, name, data) {
  return send(to, name, templates[name](data));
}

module.exports = { send: sendTemplate, configured, baseUrl, outbox };
