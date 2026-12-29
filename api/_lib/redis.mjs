const REDIS_TIMEOUT_MS = 4000;

export function getRedisConfig() {
  const url = process.env.KV_REST_API_URL?.trim()?.replace(/\/+$/, '');
  const token = process.env.KV_REST_API_TOKEN?.trim();
  if (!url || !token) return null;
  return { url, token };
}

export async function redisPipeline(commands) {
  const cfg = getRedisConfig();
  if (!cfg) {
    throw new Error('Redis store is not configured.');
  }
  const response = await fetch(`${cfg.url}/pipeline`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${cfg.token}`,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify(commands),
    signal: AbortSignal.timeout(REDIS_TIMEOUT_MS)
  });

  if (!response.ok) {
    throw new Error(`Redis pipeline failed with status ${response.status}`);
  }

  const results = await response.json();
  if (!Array.isArray(results)) {
    throw new Error('Unexpected Redis pipeline response.');
  }
  return results.map((entry) => {
    if (entry && entry.error) {
      throw new Error(`Redis command error: ${entry.error}`);
    }
    return entry?.result ?? null;
  });
}
