import {
  SESSION_COOKIE_NAME,
  getAuthConfig,
  jsonResponse,
  parseCookie,
  verifySessionToken
} from './_auth.mjs';

export async function GET(request) {
  try {
    const config = getAuthConfig();
    if (!config) {
      return jsonResponse({ authenticated: false, configured: false }, 200);
    }
    const token = parseCookie(request.headers.get('cookie'), SESSION_COOKIE_NAME);
    const session = verifySessionToken(token, config.secret);
    if (!session) {
      return jsonResponse({ authenticated: false, configured: true }, 200);
    }
    return jsonResponse({ authenticated: true, configured: true, username: session.sub }, 200);
  } catch (err) {
    console.error('Session check error:', err instanceof Error ? err.message : 'unknown');
    return jsonResponse({ authenticated: false }, 500);
  }
}
