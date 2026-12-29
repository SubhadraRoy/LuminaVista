import { getRedisConfig } from './_lib/redis.mjs';
import {
  buildSessionCookie,
  burnDummyScrypt,
  describeUserAgent,
  getClientIp,
  getPepper,
  isSameOriginRequest,
  jsonResponse,
  maskIp,
  normalizeUsername,
  USERNAME_PATTERN,
  verifyPassword
} from './_lib/security.mjs';
import {
  appendAuditEvent,
  checkLoginRateLimit,
  clearLoginFailures,
  createSession,
  getSessionFromRequest,
  getUserByUsername,
  publicSessionPayload,
  recordLoginFailure,
  revokeSessionByTokenHash
} from './_lib/sessions.mjs';

export async function POST(request) {
  try {
    const pepper = getPepper();
    if (!pepper || !getRedisConfig()) {
      console.error('Auth v2 misconfigured: AUTH_PEPPER or Redis credentials missing');
      return jsonResponse({ error: 'Authentication service is not configured.' }, 503);
    }

    if (!isSameOriginRequest(request)) {
      return jsonResponse({ error: 'Cross-origin request denied.' }, 403);
    }

    let body;
    try {
      body = await request.json();
    } catch {
      return jsonResponse({ error: 'Invalid JSON payload.' }, 400);
    }

    const username = normalizeUsername(body?.username);
    const password = typeof body?.password === 'string' ? body.password : '';
    if (!username || !password) {
      return jsonResponse({ error: 'Username and password are required.' }, 400);
    }

    const ip = getClientIp(request);
    const maskedIp = maskIp(ip);
    const device = describeUserAgent(request.headers.get('user-agent'));

    const limit = await checkLoginRateLimit(username, ip, pepper);
    if (!limit.allowed) {
      const userForAudit = USERNAME_PATTERN.test(username) ? await getUserByUsername(username) : null;
      if (userForAudit) {
        await appendAuditEvent(userForAudit.userId, { type: 'login_rate_limited', maskedIp, device });
      }
      return jsonResponse(
        { error: `Too many failed attempts. Try again in ${Math.ceil(limit.retryAfter / 60)} minute(s).` },
        429,
        { 'Retry-After': String(limit.retryAfter) }
      );
    }

    if (!USERNAME_PATTERN.test(username) || password.length > 256) {
      await burnDummyScrypt(password, pepper);
      await recordLoginFailure(username, limit.ipHash);
      return jsonResponse({ error: 'Invalid username or password.' }, 401);
    }

    const user = await getUserByUsername(username);
    if (!user || user.disabled) {
      await burnDummyScrypt(password, pepper);
      await recordLoginFailure(username, limit.ipHash);
      return jsonResponse({ error: 'Invalid username or password.' }, 401);
    }

    const valid = await verifyPassword(password, user.passwordHash, pepper);
    if (!valid) {
      await recordLoginFailure(username, limit.ipHash);
      await appendAuditEvent(user.userId, { type: 'login_failed', maskedIp, device });
      return jsonResponse({ error: 'Invalid username or password.' }, 401);
    }

    // Prevent session fixation: revoke any prior session cookie before minting a new one
    const previous = await getSessionFromRequest(request);
    if (previous) {
      await revokeSessionByTokenHash(previous.tokenHash, previous.session);
    }

    await clearLoginFailures(username, limit.ipHash);
    const { rawToken, session } = await createSession({
      user,
      ip,
      userAgent: request.headers.get('user-agent')
    });

    return jsonResponse(
      { authenticated: true, session: publicSessionPayload(session, user) },
      200,
      { 'Set-Cookie': buildSessionCookie(rawToken) }
    );
  } catch (err) {
    console.error('Login handler error:', err instanceof Error ? err.message : 'unknown');
    return jsonResponse({ error: 'Authentication service temporarily unavailable.' }, 500);
  }
}
