import { createHash, createHmac, randomBytes, scrypt as scryptCb, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';

const scrypt = promisify(scryptCb);

export const SESSION_COOKIE_NAME = '__Host-lv_session';
export const IDLE_TTL_SECONDS = 60 * 60 * 24;       // 24h sliding idle timeout
export const ABS_TTL_SECONDS = 60 * 60 * 24 * 7;    // 7d hard absolute lifetime
export const USERNAME_PATTERN = /^[a-z0-9][a-z0-9._-]{1,31}$/;

const SCRYPT_PARAMS = { N: 16384, r: 8, p: 1, keylen: 32 };
const DUMMY_SALT = '00112233445566778899aabbccddeeff';
const DUMMY_HASH = '0'.repeat(64);

export function getPepper() {
  const pepper = process.env.AUTH_PEPPER?.trim();
  if (!pepper || pepper.length < 32) return null;
  return pepper;
}

export function sha256Hex(value) {
  return createHash('sha256').update(String(value), 'utf8').digest('hex');
}

export function hmacHex(secret, value) {
  return createHmac('sha256', secret).update(String(value), 'utf8').digest('hex');
}

export function generateOpaqueToken() {
  return randomBytes(32).toString('base64url'); // 256 bits entropy
}

export function generateSessionId() {
  return `ses_${randomBytes(8).toString('hex')}`;
}

export function generateUserId() {
  return `usr_${randomBytes(8).toString('hex')}`;
}

export function safeEqualStr(a, b) {
  const digestA = createHash('sha256').update(String(a), 'utf8').digest();
  const digestB = createHash('sha256').update(String(b), 'utf8').digest();
  return timingSafeEqual(digestA, digestB);
}

export async function hashPassword(password, pepper) {
  const salt = randomBytes(16).toString('hex');
  const peppered = createHmac('sha256', pepper).update(password, 'utf8').digest();
  const derived = await scrypt(peppered, salt, SCRYPT_PARAMS.keylen, {
    N: SCRYPT_PARAMS.N,
    r: SCRYPT_PARAMS.r,
    p: SCRYPT_PARAMS.p
  });
  return `scrypt$${SCRYPT_PARAMS.N}$${SCRYPT_PARAMS.r}$${SCRYPT_PARAMS.p}$${salt}$${derived.toString('hex')}`;
}

export async function verifyPassword(password, storedHash, pepper) {
  const parts = typeof storedHash === 'string' ? storedHash.split('$') : [];
  if (parts.length !== 6 || parts[0] !== 'scrypt') {
    const pepperedDummy = createHmac('sha256', pepper).update(password, 'utf8').digest();
    await scrypt(pepperedDummy, DUMMY_SALT, 32, { N: 16384, r: 8, p: 1 });
    return false;
  }

  const [, nStr, rStr, pStr, salt, expectedHex] = parts;
  const N = Number(nStr);
  const r = Number(rStr);
  const p = Number(pStr);
  if (!Number.isInteger(N) || !Number.isInteger(r) || !Number.isInteger(p) || !salt || !expectedHex) {
    return false;
  }

  const expectedBuf = Buffer.from(expectedHex, 'hex');
  const peppered = createHmac('sha256', pepper).update(password, 'utf8').digest();
  const derived = await scrypt(peppered, salt, expectedBuf.length, { N, r, p });
  return expectedBuf.length === derived.length && timingSafeEqual(expectedBuf, derived);
}

export async function burnDummyScrypt(password, pepper) {
  const peppered = createHmac('sha256', pepper).update(String(password || ''), 'utf8').digest();
  const derived = await scrypt(peppered, DUMMY_SALT, 32, { N: 16384, r: 8, p: 1 });
  const expected = Buffer.from(DUMMY_HASH, 'hex');
  timingSafeEqual(expected, derived);
}

export function normalizeUsername(raw) {
  if (typeof raw !== 'string') return '';
  return raw.trim().toLowerCase();
}

export function parseCookie(cookieHeader, name) {
  if (!cookieHeader) return null;
  for (const part of cookieHeader.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const key = part.slice(0, idx).trim();
    if (key === name) {
      try {
        return decodeURIComponent(part.slice(idx + 1).trim());
      } catch {
        return null;
      }
    }
  }
  return null;
}

export function buildSessionCookie(rawToken, maxAge = ABS_TTL_SECONDS) {
  return `${SESSION_COOKIE_NAME}=${encodeURIComponent(rawToken)}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${maxAge}`;
}

export function clearSessionCookie() {
  return `${SESSION_COOKIE_NAME}=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0`;
}

export function isSameOriginRequest(request) {
  const secFetchSite = request.headers.get('sec-fetch-site');
  if (secFetchSite && secFetchSite === 'cross-site') {
    return false;
  }

  const origin = request.headers.get('origin');
  if (!origin) {
    // Allow non-browser clients (e.g., curl / API checks) without Origin unless Sec-Fetch-Site says cross-site
    return true;
  }

  try {
    const originUrl = new URL(origin);
    const reqUrl = new URL(request.url);
    const forwardedHost = request.headers.get('x-forwarded-host')?.split(',')[0]?.trim();
    const expectedHost = forwardedHost || request.headers.get('host') || reqUrl.host;
    return originUrl.host === expectedHost && (originUrl.protocol === 'https:' || originUrl.hostname === 'localhost');
  } catch {
    return false;
  }
}

export function getClientIp(request) {
  const forwarded = request.headers.get('x-forwarded-for');
  if (forwarded) {
    const first = forwarded.split(',')[0].trim();
    if (first) return first;
  }
  return request.headers.get('x-real-ip')?.trim() || '0.0.0.0';
}

export function maskIp(ip) {
  if (!ip) return 'unknown';
  if (ip.includes('.')) {
    const parts = ip.split('.');
    if (parts.length === 4) return `${parts[0]}.${parts[1]}.${parts[2]}.*`;
  }
  if (ip.includes(':')) {
    const parts = ip.split(':').filter(Boolean);
    return `${parts.slice(0, 3).join(':')}:*`;
  }
  return 'unknown';
}

export function describeUserAgent(uaHeader) {
  const ua = String(uaHeader || '');
  if (!ua) return 'Unknown client';

  let browser = 'Browser';
  if (/Edg\//i.test(ua)) browser = 'Edge';
  else if (/OPR\/|Opera/i.test(ua)) browser = 'Opera';
  else if (/Chrome\//i.test(ua) && !/Chromium/i.test(ua)) browser = 'Chrome';
  else if (/Firefox\//i.test(ua)) browser = 'Firefox';
  else if (/Safari\//i.test(ua) && !/Chrome\//i.test(ua)) browser = 'Safari';
  else if (/curl/i.test(ua)) browser = 'curl';
  else if (/node|undici/i.test(ua)) browser = 'API Client';

  let os = '';
  if (/iPhone|iPad|iPod/i.test(ua)) os = 'iOS';
  else if (/Android/i.test(ua)) os = 'Android';
  else if (/Windows NT/i.test(ua)) os = 'Windows';
  else if (/Mac OS X|Macintosh/i.test(ua)) os = 'macOS';
  else if (/Linux/i.test(ua)) os = 'Linux';

  return os ? `${browser} on ${os}` : browser;
}

export function jsonResponse(body, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'private, no-store',
      'Pragma': 'no-cache',
      'X-Content-Type-Options': 'nosniff',
      'X-Frame-Options': 'DENY',
      ...extraHeaders
    }
  });
}

export function isWeakPassword(password) {
  if (typeof password !== 'string') return true;
  if (password.length < 10) return true;
  if (/^\d+$/.test(password)) return true;
  return false;
}
