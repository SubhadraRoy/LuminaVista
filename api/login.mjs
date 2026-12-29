import {
  buildSessionCookie,
  createSessionToken,
  getAuthConfig,
  jsonResponse,
  safeEqual
} from './_auth.mjs';

export async function POST(request) {
  try {
    const config = getAuthConfig();
    if (!config) {
      console.error('Auth configuration missing: AUTH_USERNAME, AUTH_PASSWORD, or AUTH_SECRET not set');
      return jsonResponse({ error: 'Authentication service is not configured.' }, 503);
    }

    let body;
    try {
      body = await request.json();
    } catch {
      return jsonResponse({ error: 'Invalid JSON payload.' }, 400);
    }

    const username = typeof body?.username === 'string' ? body.username.trim() : '';
    const password = typeof body?.password === 'string' ? body.password : '';

    if (!username || !password) {
      return jsonResponse({ error: 'Username and password are required.' }, 400);
    }

    const userMatch = safeEqual(username, config.username);
    const passMatch = safeEqual(password, config.password);
    if (!userMatch || !passMatch) {
      return jsonResponse({ error: 'Invalid username or password.' }, 401);
    }

    const token = createSessionToken(config.username, config.secret);
    return jsonResponse(
      { authenticated: true, username: config.username },
      200,
      { 'Set-Cookie': buildSessionCookie(token) }
    );
  } catch (err) {
    console.error('Login error:', err instanceof Error ? err.message : 'unknown');
    return jsonResponse({ error: 'Internal authentication error.' }, 500);
  }
}
