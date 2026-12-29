import { clearSessionCookie, jsonResponse } from './_auth.mjs';

export async function POST() {
  try {
    return jsonResponse(
      { authenticated: false },
      200,
      { 'Set-Cookie': clearSessionCookie() }
    );
  } catch (err) {
    console.error('Logout error:', err instanceof Error ? err.message : 'unknown');
    return jsonResponse({ error: 'Failed to sign out.' }, 500);
  }
}
