import { getRedisConfig } from './_lib/redis.mjs';
import { clearSessionCookie, getPepper, jsonResponse, parseCookie, SESSION_COOKIE_NAME } from './_lib/security.mjs';
import { getSessionFromRequest, getUserByUsername, publicSessionPayload } from './_lib/sessions.mjs';

export async function GET(request) {
  try {
    if (!getPepper() || !getRedisConfig()) {
      return jsonResponse({ authenticated: false, configured: false }, 200);
    }

    const hasCookie = Boolean(parseCookie(request.headers.get('cookie'), SESSION_COOKIE_NAME));
    const current = await getSessionFromRequest(request);
    if (!current) {
      const headers = hasCookie ? { 'Set-Cookie': clearSessionCookie() } : {};
      return jsonResponse({ authenticated: false, configured: true }, 200, headers);
    }

    const user = await getUserByUsername(current.session.username);
    if (!user || user.disabled) {
      return jsonResponse(
        { authenticated: false, configured: true },
        200,
        { 'Set-Cookie': clearSessionCookie() }
      );
    }

    return jsonResponse(
      {
        authenticated: true,
        configured: true,
        session: publicSessionPayload(current.session, user)
      },
      200
    );
  } catch (err) {
    console.error('Session check error:', err instanceof Error ? err.message : 'unknown');
    return jsonResponse({ authenticated: false }, 500);
  }
}
