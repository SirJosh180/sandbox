// HTTP hardening shared by the Express app (local and Docker) and vercel.json (Vercel's CDN serves
// the HTML there, so the same headers are listed in vercel.json too; test/security.test.js keeps them in sync).

// Pages only load scripts from this site. Inline style attributes are still allowed because the UI
// sets colours and sizes inline; inline <script> and on*="" handlers are not.
const CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
  "font-src 'self' https://fonts.gstatic.com",
  "img-src 'self' data: blob: https://i.ytimg.com https://*.public.blob.vercel-storage.com",
  "media-src 'self' blob: https://*.public.blob.vercel-storage.com",
  "frame-src https://www.youtube-nocookie.com https://player.vimeo.com",
  "connect-src 'self' https://vercel.com https://*.blob.vercel-storage.com",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join('; ');

const HEADERS = {
  'Content-Security-Policy': CSP,
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'same-origin',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), payment=(), usb=(), interest-cohort=()',
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Resource-Policy': 'same-origin',
};
const HSTS = 'max-age=31536000; includeSubDomains';

function headers({ prod }) {
  return (req, res, next) => {
    res.set(HEADERS);
    if (prod) res.set('Strict-Transport-Security', HSTS);
    // API answers hold personal data: never keep them in a shared or browser cache
    if (req.path.startsWith('/api/')) res.set('Cache-Control', 'no-store');
    next();
  };
}

// Defence in depth on top of SameSite=Strict cookies: a request that changes something must come
// from this site. Browsers send Origin on every cross-site POST/PUT/PATCH/DELETE, so a request
// whose Origin names another site is refused. Requests with no Origin (curl, server-to-server) are
// allowed, because they carry no browser cookies an attacker could ride on.
const SAFE = new Set(['GET', 'HEAD', 'OPTIONS']);
function sameOrigin(req, res, next) {
  if (SAFE.has(req.method)) return next();
  const origin = req.get('origin');
  if (!origin) return next();
  let host;
  try { host = new URL(origin).host; } catch { host = null; }
  const allowed = new Set([req.get('host'), req.get('x-forwarded-host')].filter(Boolean));
  if (process.env.APP_URL) { try { allowed.add(new URL(process.env.APP_URL).host); } catch { /* ignore */ } }
  if (process.env.VERCEL_PROJECT_PRODUCTION_URL) allowed.add(process.env.VERCEL_PROJECT_PRODUCTION_URL);
  if (process.env.VERCEL_URL) allowed.add(process.env.VERCEL_URL);
  if (host && allowed.has(host)) return next();
  return res.status(403).json({ error: 'This request came from another website, so it was blocked.' });
}

module.exports = { CSP, HEADERS, HSTS, headers, sameOrigin };

// Email addresses: no spaces, double quotes, angle brackets or other characters that have no place in a
// real address (an apostrophe stays allowed, as in o'neil@school.edu).
const EMAIL_RE = /^[^\s@<>()[\]\\,;:"`]+@[^\s@<>()[\]\\,;:"'`]+\.[a-z]{2,}$/i;
module.exports.EMAIL_RE = EMAIL_RE;
