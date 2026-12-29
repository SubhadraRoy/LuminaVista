import { readFile } from 'node:fs/promises';
import { clearSessionCookie, getPepper } from './_lib/security.mjs';
import { getSessionFromRequest, getUserByUsername } from './_lib/sessions.mjs';

const dashboardUrl = new URL('./_private/dashboard.html', import.meta.url);

function redirectToLogin(clearCookie = false) {
  const headers = {
    Location: '/login?next=/dashboard',
    'Cache-Control': 'private, no-store',
    'X-Robots-Tag': 'noindex, nofollow'
  };
  if (clearCookie) {
    headers['Set-Cookie'] = clearSessionCookie();
  }
  return new Response(null, { status: 302, headers });
}

export async function GET(request) {
  try {
    if (!getPepper()) {
      return redirectToLogin(false);
    }
    const current = await getSessionFromRequest(request);
    if (!current) {
      return redirectToLogin(Boolean(request.headers.get('cookie')));
    }
    const user = await getUserByUsername(current.session.username);
    if (!user || user.disabled) {
      return redirectToLogin(true);
    }

    const html = await readFile(dashboardUrl, 'utf8');
    return new Response(html, {
      status: 200,
      headers: {
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'private, no-store',
        'Pragma': 'no-cache',
        'X-Robots-Tag': 'noindex, nofollow',
        'X-Content-Type-Options': 'nosniff',
        'X-Frame-Options': 'SAMEORIGIN'
      }
    });
  } catch (err) {
    console.error('Protected dashboard error:', err instanceof Error ? err.message : 'unknown');
    return redirectToLogin(false);
  }
}
